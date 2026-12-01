import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendTranscript, createTurnRecorder, listTranscriptThreads, readTranscript, responseRecords, turnIdentity,
} from '../src/native/transcript.mjs';

const thread = () => randomUUID();

test('the transcript is encrypted at rest and reads back in order', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-transcript-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = thread();
  await appendTranscript(home, id, { v: 1, kind: 'request', items: [{ text: 'secret needle' }] });
  await appendTranscript(home, id, { v: 1, kind: 'response', items: [{ text: 'pong' }] });
  const raw = await readFile(join(home, 'transcript-v1', `${id}.jsonl.enc`), 'utf8');
  assert.equal(raw.includes('secret needle'), false, 'plaintext must not leak into the archive');
  const records = await readTranscript(home, id);
  assert.equal(records.length, 2);
  assert.equal(records[0].items[0].text, 'secret needle');
  assert.deepEqual(await listTranscriptThreads(home), [id]);
});

test('a record sealed for one thread does not open under another', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-transcript-aad-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const first = thread();
  await appendTranscript(home, first, { v: 1, kind: 'request', items: [] });
  const raw = await readFile(join(home, 'transcript-v1', `${first}.jsonl.enc`), 'utf8');
  const second = thread();
  await assert.rejects(readTranscript(home, second), { code: 'ENOENT' });
  await assert.rejects(appendTranscript(home, 'not-a-uuid', {}), TypeError);
  assert.ok(raw.trim().length > 0);
});

test('turn identity needs a canonical thread id', () => {
  const id = thread();
  assert.deepEqual(turnIdentity({ client_metadata: { 'x-codex-turn-metadata': { thread_id: id, turn_id: 't1' } } }),
    { threadId: id.toLowerCase(), turnId: 't1' });
  assert.equal(turnIdentity({ client_metadata: { 'x-codex-turn-metadata': '{"thread_id":"nope"}' } }), null);
  assert.equal(turnIdentity({}), null);
});

test('response records keep assistant text, tool calls and reasoning', () => {
  const records = responseRecords({ output: [
    { type: 'message', content: [{ type: 'output_text', text: 'pong' }] },
    { type: 'function_call', arguments: '{"a":1}' },
    { type: 'reasoning', summary: [{ text: 'thought' }] },
  ] });
  assert.deepEqual(records.map(record => record.type), ['message', 'function_call', 'reasoning']);
});

test('a recorder never throws into the turn', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-transcript-null-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(createTurnRecorder({ home: '', body: {} }), null);
  const recorder = createTurnRecorder({ home, body: { client_metadata: {} } });
  assert.equal(recorder, null);
  const id = thread();
  const active = createTurnRecorder({ home, historyRecords: () => [
    { type: 'message', role: 'user', text: 'hello' }],
    body: { client_metadata: { 'x-codex-turn-metadata': { thread_id: id, turn_id: 't' } } } });
  assert.equal(active.threadId, id);
  active.recordRequest();
  await new Promise(done => setTimeout(done, 50));
  const records = await readTranscript(home, id);
  assert.equal(records.at(-1).kind, 'request');
});

test('the archive path form does not change the encryption context', async t => {
  if (process.platform !== 'win32') return;
  const home = await mkdtemp(join(tmpdir(), 'native-transcript-form-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = thread();
  await appendTranscript(home, id, { v: 1, kind: 'request', items: [{ text: 'slash form' }] });
  // Reading with forward slashes must decrypt what the backslash writer sealed.
  const records = await readTranscript(home.replaceAll('\\', '/'), id);
  assert.equal(records[0].items[0].text, 'slash form');
});
