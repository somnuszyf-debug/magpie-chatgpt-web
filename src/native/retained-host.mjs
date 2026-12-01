import { NativeRetainedPages } from './retained-pages.mjs';
import { createHash } from 'node:crypto';

const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MANAGED_RETENTION_IDLE_MS = 24 * 60 * 60 * 1000;
// Local daemon index. It is process-local on purpose: a restarted daemon has no
// pages, so it must not answer with an instance the side-car could trust.
const owners = new Map();
const conversations = new Map();
const urlHash = url => typeof url === 'string' && url
  ? createHash('sha256').update(url).digest('hex').slice(0, 16) : null;

// Registered by the patched conversation-key function on every parsed turn.
globalThis.__magpieConversationKey = (key, threadId, compaction) => {
  if (typeof key !== 'string' || !HASH.test(key)) return;
  if (typeof threadId !== 'string' || !UUID.test(threadId)) return;
  conversations.set(key, { threadId: threadId.toLowerCase(), compaction: compaction === true, at: Date.now() });
  // Long-lived daemons see every thread this account ever used; the mapping only
  // serves the current side-car query, so bound it instead of growing forever.
  while (conversations.size > 4096) conversations.delete(conversations.keys().next().value);
};

// The side-car asks by Codex thread id; the newest ordinary (non-compaction)
// conversation wins. A missing or unusable page answers retained:false so the
// caller re-sends the whole history instead of assuming a lost page still has it.
globalThis.__magpieConversationInfo = threadId => {
  if (typeof threadId !== 'string' || !UUID.test(threadId)) return { retained: false };
  const id = threadId.toLowerCase();
  const candidates = [];
  for (const [key, value] of conversations) {
    if (value.threadId !== id || value.compaction) continue;
    candidates.push({ key, at: value.at });
  }
  if (!candidates.length) return { retained: false };
  candidates.sort((a, b) => b.at - a.at);
  // The same thread can be registered under more than one key (the pre-turn
  // model descriptor and the retained page's config namespace). Only the key
  // that actually owns a live page is proof; skip page-less lookups instead of
  // letting the newest one silently disable delta.
  for (const candidate of candidates) {
    const page = owners.get(candidate.key)?.info?.(candidate.key) ?? null;
    if (page) {
      return { retained: true, conversationKey: candidate.key, instance: page.instance,
        urlHash: urlHash(page.url), idleAt: page.idleAt };
    }
  }
  return { retained: false, conversationKey: candidates[0].key };
};

// A managed browser is not a Launcher. This adapter owns only pages it creates
// in its existing browser context, and reuses the pinned worker's normal
// selection, connector attachment, submission and completion checks.
export function installNativeManagedRetention(Worker, { unavailable, accepted, enabled = () => process.env.MAGPIE_NATIVE_RETAINED_COMPACTION === '1' }) {
  const registries = new WeakMap();
  const closing = new WeakSet();
  const closeRuns = new WeakMap();
  const original = Worker.prototype.runExclusive;
  const originalClose = Worker.prototype.close;
  if (Worker.prototype.supportsNativeManagedRetention) throw new Error('Managed retention already installed');
  const registry = worker => {
    let value = registries.get(worker);
    // A Codex thread can pause for hours and still expect the same Web
    // conversation. The 8-page cap (LRU) is the real resource bound; the
    // registry default's five-minute idle window would replace the page — and
    // with a temporary chat, its history — far too easily.
    if (!value) { value = new NativeRetainedPages({ unavailable, idleMs: MANAGED_RETENTION_IDLE_MS }); registries.set(worker, value); }
    return value;
  };
  Worker.prototype.supportsNativeManagedRetention = function () {
    return this.config.browserHost === 'managed-chrome' && enabled();
  };
  Worker.prototype.releaseNativeRetainedConversation = function (key) {
    return registries.get(this)?.release(key) ?? Promise.resolve();
  };
  Worker.prototype.runExclusive = async function (turn) {
    if (!this.supportsNativeManagedRetention() || !turn.conversationKey) return original.call(this, turn);
    if (closing.has(this)) throw new Error('Managed retained browser is closing');
    const store = registry(this);
    const lease = await store.acquire({ key: turn.conversationKey, identity: { appName: this.config.appName },
      requireRetained: turn.requireRetainedConversation === true,
      canResume: typeof turn.prepareResume === 'function', signal: turn.abortSignal });
    owners.set(turn.conversationKey, store);
    turn = { ...turn, abortSignal: turn.abortSignal ? AbortSignal.any([turn.abortSignal, lease.signal]) : lease.signal };
    let completed = false;
    try {
      console.info('[chatgpt-web] retained_page ' + JSON.stringify({ traceId: turn.traceId,
        phase: 'acquired', reused: lease.reused, instance: lease.instance,
        compaction: turn.compaction === true }));
      await turn.onPreparedSelected?.(lease.reused);
      // Lazy acquisition runs after the original compiler and limits checks.
      // A maintenance-page callback prevents the worker from closing the page;
      // this lease remains responsible through final physical cleanup.
      const page = signal => lease.page(() => this.pageForNewTurn(), signal);
      const answer = await this.runBrowserTurn(turn, undefined, page, lease.reused, false);
      completed = true;
      return answer;
    } catch (error) {
      completed = accepted(error);
      throw error;
    } finally {
      const settlement = await lease.finish({ completed, retain: turn.retainConversation === true,
        connectorBound: turn.nativeConnector === true || turn.capabilities.localToolsEnabled === true });
      if (settlement?.retained === true) owners.set(turn.conversationKey, store);
      else if (owners.get(turn.conversationKey) === store) owners.delete(turn.conversationKey);
      console.info('[chatgpt-web] retained_page ' + JSON.stringify({ traceId: turn.traceId,
        phase: 'released', reused: lease.reused, retained: settlement?.retained === true,
        compaction: turn.compaction === true }));
    }
  };
  Worker.prototype.close = function () {
    if (closeRuns.has(this)) return closeRuns.get(this);
    closing.add(this);
    // The reference close waits physical active runs before disconnecting. The
    // registry independently waits those leases, then closes only owned pages.
    const run = (async () => {
      const errors = [];
      try { await registries.get(this)?.close(); } catch (error) { errors.push(error); }
      // A failed Page.close must not prevent the reference disconnecting its
      // browser transport. Keep the registry tombstones until a retry succeeds.
      try { await originalClose.call(this); } catch (error) { errors.push(error); }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, 'Managed retained browser cleanup failed');
      registries.delete(this);
      closing.delete(this);
    })();
    closeRuns.set(this, run);
    void run.finally(() => closeRuns.delete(this)).catch(() => {});
    return run;
  };
}

// Self-contained for the checksum-verified preload. No descriptor fabrication,
// tool/environment bypass, changed token budget or new summary acceptance path.
export function patchNativeManagedRetention(source) {
  const edits = [
    ['Xu(Re(e.chatgptWeb.browserHostDescriptorPath)):void 0;if(u){',
      'Xu(Re(e.chatgptWeb.browserHostDescriptorPath)):void 0;const magpieManagedRetention=!u&&n.supportsNativeManagedRetention?.()===true;if(u){'],
    ['&&(b.localTools||f.modelId===Ie&&c)&&h?Di(y.parsed,p):void 0',
      '&&(b.localTools||f.modelId===Ie&&c)&&(h||magpieManagedRetention)?Di(y.parsed,p):void 0'],
    ['X=P&&h?async()=>{await gp(h,P)}:void 0',
      'X=P&&(h||magpieManagedRetention)?async()=>{if(magpieManagedRetention)await n.releaseNativeRetainedConversation(P);else await gp(h,P)}:void 0'],
    ['let oe=(f.modelId!==Ie||c)&&l.localToolsEnabled&&!(e.chatgptWeb?.browserHost==="managed-chrome"&&e.chatgptWeb?.browserInteractionMode==="automatic");',
      'let oe=(f.modelId!==Ie||c)&&l.localToolsEnabled&&(!(e.chatgptWeb?.browserHost==="managed-chrome"&&e.chatgptWeb?.browserInteractionMode==="automatic")||magpieManagedRetention);'],
    ['if(oe&&(!h||!_&&!i)){', 'if(oe&&(!(h||magpieManagedRetention)||!_&&!i)){'],
    ['if(n)return n;if(!t){let V=await this.pageForNewTurn();',
      'if(n)return typeof n==="function"?await n(E):n;if(!t){let V=await this.pageForNewTurn();'],
    ['Rk().catch((e)=>{process.stderr.write(',
      'installNativeManagedRetention(Cs,{unavailable:ml,accepted:e=>e instanceof Dn});Rk().catch((e)=>{process.stderr.write('],
  ];
  for (const [before] of edits) if (source.split(before).length !== 2) throw new Error('Native managed retention anchor mismatch');
  for (const [before, after] of edits) source = source.replace(before, () => after);
  return source;
}
