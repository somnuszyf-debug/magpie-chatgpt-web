// Incremental native submissions.
//
// The native route embeds the whole Codex history in one composer message
// (`{version:3, system, messages}`), so a long thread keeps re-sending everything it
// already sent. A retained ChatGPT conversation already owns that history, so only
// the items added since the last completed turn need to travel.
//
// This is OFF by default: dropping history is only safe while the daemon still holds
// the same retained page. `MAGPIE_NATIVE_DELTA=1` turns it on. When the plan sees a
// divergent prefix (compaction, a new chat, a lost page) it falls back to the full
// payload and clears its own state, so drift degrades instead of corrupting context.
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { turnIdentity } from './transcript.mjs';

const VERSION = 2;
const MAX_ITEMS = 100_000;

const digest = value => createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

// Items from Codex usually carry a stable `id`. Fall back to a content digest so a
// re-sent item still compares equal when the id is absent.
function itemKey(item) {
  if (typeof item?.id === 'string' && item.id) return `id:${item.id}`;
  return `sha:${digest(canonical(item))}`;
}

export function itemKeys(items) {
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return null;
  return items.map(itemKey);
}

// Returns how many leading items the page already has, or null when the saved prefix
// no longer matches this request (so the caller must send everything).
export function alignedPrefix(saved, keys) {
  if (!Array.isArray(saved) || !Array.isArray(keys)) return null;
  if (saved.length > keys.length) return null;
  for (let index = 0; index < saved.length; index += 1) {
    if (saved[index] !== keys[index]) return null;
  }
  return saved.length;
}

export function planDelta({ items, saved, instructionsHash, generation, instance }) {
  const keys = itemKeys(items);
  if (!keys) return { keys: null, start: 0, complete: false };
  if (!saved || saved.v !== VERSION || saved.instructionsHash !== instructionsHash
    || (generation !== undefined && saved.generation !== generation)
    // A page instance is the only proof that the history it accepted earlier is
    // still in front of the model. URL changes, idle retirement, a closed page
    // and LRU eviction all produce a different instance; a missing one never
    // licenses a partial payload.
    || typeof instance !== 'string' || saved.instance !== instance) {
    return { keys, start: 0, complete: false };
  }
  const prefix = alignedPrefix(saved.sent, keys);
  if (prefix === null) return { keys, start: 0, complete: false };
  // Nothing new: re-send the trailing item so the page always receives a message.
  if (prefix >= keys.length) return { keys, start: Math.max(0, keys.length - 1), complete: prefix >= keys.length };
  return { keys, start: prefix, complete: true };
}

function statePath(home, threadId) {
  return join(home, 'delta-v1', `${threadId}.json`);
}

async function readState(home, threadId) {
  try {
    const saved = JSON.parse(await readFile(statePath(home, threadId), 'utf8'));
    return saved && saved.v === VERSION && Array.isArray(saved.sent) ? saved : null;
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function deltaEnabled(env = process.env) {
  return /^(?:1|true|on|yes)$/i.test(String(env.MAGPIE_NATIVE_DELTA ?? ''));
}

// Two switches because a Magpie restart cuts every live turn (this gateway also
// serves the agent itself): the environment variable is for a planned restart,
// and `<home>/delta-v1/enabled` can be created or removed while the plugin host
// keeps running, since the account home is read on every turn.
export async function nativeDeltaSwitch(home, env = process.env) {
  if (deltaEnabled(env)) return 'env';
  if (typeof home !== 'string' || !home) return null;
  try {
    await access(join(home, 'delta-v1', 'enabled'));
    return 'file';
  } catch { return null; }
}

// One plan per turn. `tap` must wrap the upstream SSE response: the new prefix is
// committed only after the page reports a completed turn, so a failed or retried
// turn re-sends exactly what it sent before.
// `generation` identifies the daemon that owns the retained page (its loopback port is
// allocated per start). A restart means the page, and the history it held, is gone, so
// state written by an older generation must not license a delta submission.
export async function createNativeDelta({ home, body, log = () => {}, enabled, generation, conversation } = {}) {
  const off = { body, applied: false, saved: 0, sent: 0, commit() {}, tap: response => response };
  if (typeof home !== 'string' || !home) return off;
  const active = enabled === undefined ? await nativeDeltaSwitch(home) : enabled;
  if (!active) return off;
  const identity = turnIdentity(body);
  if (!identity || !Array.isArray(body?.input) || !body.input.length) return off;
  const instructionsHash = digest(typeof body.instructions === 'string' ? body.instructions : '');
  let saved;
  try { saved = await readState(home, identity.threadId); } catch (error) { log('native_delta_state_failed', error); return off; }
  const inspect = async () => {
    if (typeof conversation !== 'function') return null;
    try { return await conversation(identity.threadId); }
    catch (error) { log('native_delta_page_query_failed', error); return null; }
  };
  // The turn's final SSE frame can arrive just before the daemon releases its
  // page lease, and an active entry is deliberately not inspectable. Retry
  // briefly instead of recording a null instance that would disable delta for
  // every later turn of this thread.
  const settle = async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const info = await inspect();
      if (info?.instance) return info;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  };
  // A first turn needs no proof: it must send everything anyway. Later turns ask
  // the owning daemon which retained page (if any) this thread still has.
  const page = saved ? await inspect() : null;
  const plan = planDelta({ items: body.input, saved, instructionsHash, generation, instance: page?.instance });
  if (!plan.keys) return off;
  const body2 = { ...body, input: body.input.slice(plan.start) };
  let committed = false;
  const commit = async () => {
    if (committed) return;
    committed = true;
    try {
      // Refresh after the turn: a page can be replaced while the turn runs, and
      // the next delta must describe the page that actually kept this history.
      const current = await settle();
      const record = { v: VERSION, threadId: identity.threadId, at: new Date().toISOString(),
        instructionsHash, generation, instance: current?.instance ?? page?.instance ?? null,
        urlHash: current?.urlHash ?? page?.urlHash ?? null, sent: plan.keys };
      await mkdir(join(home, 'delta-v1'), { recursive: true, mode: 0o700 });
      await writeFile(statePath(home, identity.threadId), JSON.stringify(record), { mode: 0o600 });
    } catch (error) { log('native_delta_commit_failed', error); }
  };
  const tap = response => {
    try {
      if (!response?.ok || !response.body) return response;
      const decoder = new TextDecoder();
      let buffer = '';
      const scan = frame => {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data || data === '[DONE]') return;
        let event;
        try { event = JSON.parse(data); } catch { return; }
        if (event?.type === 'response.completed') void commit();
      };
      const transform = new TransformStream({
        transform(chunk, controller) {
          controller.enqueue(chunk);
          buffer += decoder.decode(chunk, { stream: true });
          let match;
          while ((match = /\r?\n\r?\n/.exec(buffer))) {
            scan(buffer.slice(0, match.index));
            buffer = buffer.slice(match.index + match[0].length);
          }
        },
      });
      return new Response(response.body.pipeThrough(transform), {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    } catch (error) {
      log('native_delta_tap_failed', error);
      return response;
    }
  };
  // The page now holds exactly this key list once the turn completes, whether the
  // payload was trimmed or sent whole.
  return { body: body2, applied: plan.start > 0, saved: plan.start, sent: plan.keys.length, commit, tap };
}
