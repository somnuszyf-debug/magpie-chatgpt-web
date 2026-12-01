// Append-only transcript of every native turn.
//
// The searchable history store keeps one compact record per unique text, which
// lets the model retrieve old facts but rewrites the whole file on every append.
// This module is the complementary, lossless copy: one encrypted line per record,
// append-only, never rewritten, never evicted. It is the local authority for the
// conversation when the ChatGPT page loses or compacts its own copy.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
// The Magpie plugin host is not guaranteed to expose Buffer as a global.
import { Buffer } from 'node:buffer';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const VERSION = 'magpie-native-transcript:1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TURN_KEY = 'x-codex-turn-metadata';
const MAX_RECORD_CHARS = 8 * 1024 * 1024;

const bytes = value => Buffer.from(value, 'utf8');
// The account home is written into the AAD, so it must normalize the same way for the
// writer and every reader: `C:/x` and `C:\x` are one account, not two. Before this,
// reading with forward slashes failed authentication on a Windows archive.
const accountOf = home => {
  let normalized = home;
  try { normalized = resolve(home); } catch { /* keep the given form */ }
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

async function ensureDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
}

async function keyFor(home) {
  const root = join(home, 'transcript-v1');
  await ensureDirectory(root);
  const path = join(root, 'transcript.key');
  try {
    const existing = await readFile(path);
    if (existing.length === 32) return existing;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const created = randomBytes(32);
  let handle;
  try {
    handle = await open(path, 'wx', 0o600);
    await handle.writeFile(created);
    await handle.sync();
    return created;
  } catch (error) {
    if (error?.code === 'EEXIST') {
      const existing = await readFile(path);
      if (existing.length === 32) return existing;
    }
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function seal(key, home, threadId, record) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(bytes(JSON.stringify([VERSION, accountOf(home), threadId])));
  const plain = bytes(JSON.stringify(record));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function openLine(key, home, threadId, line) {
  const sealed = Buffer.from(line, 'base64');
  if (sealed.length < 29) throw new Error('Native transcript line is too short');
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
  decipher.setAAD(bytes(JSON.stringify([VERSION, accountOf(home), threadId])));
  decipher.setAuthTag(sealed.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

export function turnIdentity(body) {
  let metadata = body?.client_metadata?.[TURN_KEY];
  if (typeof metadata === 'string') {
    try { metadata = JSON.parse(metadata); } catch { return null; }
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const threadId = metadata.thread_id;
  if (typeof threadId !== 'string' || !UUID.test(threadId)) return null;
  return {
    threadId: threadId.toLowerCase(),
    turnId: typeof metadata.turn_id === 'string' ? metadata.turn_id : null,
  };
}

export async function appendTranscript(home, threadId, record) {
  if (typeof home !== 'string' || !home) throw new TypeError('Transcript requires an account home');
  if (typeof threadId !== 'string' || !UUID.test(threadId)) throw new TypeError('Transcript requires a canonical thread id');
  const text = JSON.stringify(record);
  if (text.length > MAX_RECORD_CHARS) throw new Error('Transcript record exceeds its size limit');
  const root = join(home, 'transcript-v1');
  await ensureDirectory(root);
  const key = await keyFor(home);
  const line = seal(key, home, threadId.toLowerCase(), record) + '\n';
  const handle = await open(join(root, `${threadId.toLowerCase()}.jsonl.enc`), 'a', 0o600);
  try {
    await handle.writeFile(line);
  } finally {
    await handle.close();
  }
}

export async function readTranscript(home, threadId) {
  const key = await keyFor(home);
  const text = await readFile(join(home, 'transcript-v1', `${threadId.toLowerCase()}.jsonl.enc`), 'utf8');
  return text.split('\n').filter(Boolean).map(line => openLine(key, home, threadId.toLowerCase(), line));
}

export async function listTranscriptThreads(home) {
  let names;
  try { names = await readdir(join(home, 'transcript-v1')); }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
  const threads = [];
  for (const name of names) {
    const match = /^([0-9a-f-]{36})\.jsonl\.enc$/i.exec(name);
    if (!match || !UUID.test(match[1])) continue;
    threads.push(match[1].toLowerCase());
  }
  return threads.sort();
}

function textOf(value) {
  if (typeof value === 'string') return value;
  // Response content parts are objects: { type: 'output_text', text }.
  if (value && typeof value === 'object' && typeof value.text === 'string') return value.text;
  if (Array.isArray(value)) return value.filter(part => typeof part?.text === 'string').map(part => part.text).join('\n');
  return undefined;
}

export function responseRecords(response) {
  const records = [];
  for (const item of Array.isArray(response?.output) ? response.output : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'message') {
      for (const part of Array.isArray(item.content) ? item.content : []) {
        const text = textOf(part);
        if (text) records.push({ type: 'message', role: 'assistant', text });
      }
    } else if (item.type === 'function_call') {
      records.push({ type: item.type, role: 'assistant', text: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}) });
    } else if (item.type === 'custom_tool_call') {
      records.push({ type: item.type, role: 'assistant', text: typeof item.input === 'string' ? item.input : JSON.stringify(item.input ?? {}) });
    } else if (item.type === 'reasoning') {
      const text = textOf(item.summary);
      if (text) records.push({ type: 'reasoning', role: 'assistant', text });
    }
  }
  return records;
}

// One recorder per native turn. Every failure is swallowed: the transcript must
// never turn a working turn into an error, and a missing line is recoverable.
export function createTurnRecorder({ home, body, historyRecords, log = () => {} }) {
  if (typeof home !== 'string' || !home) return null;
  const identity = turnIdentity(body);
  if (!identity) return null;
  const at = new Date().toISOString();
  let done = false;
  return {
    ...identity,
    recordRequest() {
      try {
        const items = historyRecords(body?.input, { includeContext: true });
        void appendTranscript(home, identity.threadId, {
          v: 1, at, kind: 'request', threadId: identity.threadId, turnId: identity.turnId,
          items, instructionsBytes: typeof body?.instructions === 'string' ? body.instructions.length : 0,
          toolCount: Array.isArray(body?.tools) ? body.tools.length : 0,
        }).catch(error => log('native_transcript_request_failed', error));
      } catch (error) { log('native_transcript_request_failed', error); }
    },
    tapResponse(response) {
      try {
        if (!response?.ok || !response.body
          || !(response.headers.get('content-type') ?? '').includes('text/event-stream')) return response;
        const decoder = new TextDecoder();
        let buffer = '', finished = false;
        const finish = final => {
          if (finished) return;
          finished = true; done = true;
          try {
            const records = responseRecords(final);
            if (!records.length) return;
            void appendTranscript(home, identity.threadId, {
              v: 1, at: new Date().toISOString(), kind: 'response', threadId: identity.threadId,
              turnId: identity.turnId, status: final?.status ?? 'completed', items: records,
            }).catch(error => log('native_transcript_response_failed', error));
          } catch (error) { log('native_transcript_response_failed', error); }
        };
        const scan = frame => {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).replace(/^ /, '')).join('\n');
          if (!data || data === '[DONE]') return;
          let event;
          try { event = JSON.parse(data); } catch { return; }
          if (['response.completed', 'response.incomplete', 'response.failed'].includes(event?.type)) finish(event.response);
        };
        const transform = new TransformStream({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            buffer += decoder.decode(chunk, { stream: true });
            let match;
            while ((match = /\r?\n\r?\n/.exec(buffer))) {
              const frame = buffer.slice(0, match.index);
              buffer = buffer.slice(match.index + match[0].length);
              scan(frame);
            }
          },
          flush() {
            buffer += decoder.decode();
            if (buffer.trim()) scan(buffer);
            finish(undefined);
          },
        });
        return new Response(response.body.pipeThrough(transform), {
          status: response.status, statusText: response.statusText, headers: response.headers,
        });
      } catch (error) {
        log('native_transcript_tap_failed', error);
        return response;
      }
    },
  };
}
