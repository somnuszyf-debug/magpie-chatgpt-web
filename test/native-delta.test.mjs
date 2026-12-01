import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir as makeDir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alignedPrefix, createNativeDelta, itemKeys, nativeDeltaSwitch, planDelta } from '../src/native/delta.mjs';

const message = (id, text) => ({ id, type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const page = instance => async () => ({ instance, urlHash: 'page-hash' });
const sse = event => new Response(
  new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    controller.close();
  } }),
  { status: 200, headers: { 'content-type': 'text/event-stream' } });

test('item keys prefer a stable id and fall back to content', () => {
  assert.deepEqual(itemKeys([{ id: 'a' }, { type: 'message', content: 'x' }]).map(key => key.slice(0, 3)), ['id:', 'sha']);
  assert.equal(itemKeys([{ id: 'a' }])[0], 'id:a');
  assert.equal(itemKeys('nope'), null);
});

test('a matching prefix yields only the new tail', () => {
  const keys = ['id:1', 'id:2', 'id:3'];
  assert.equal(alignedPrefix(['id:1', 'id:2'], keys), 2);
  assert.equal(alignedPrefix(['id:2'], keys), null, 'divergent prefix must force a full send');
  assert.equal(alignedPrefix(['id:1', 'id:2', 'id:3', 'id:4'], keys), null);
  assert.equal(alignedPrefix(undefined, keys), null);
});

test('planning falls back to a full send on a changed system prompt or version', () => {
  const items = [message('1', 'a'), message('2', 'b')];
  const keys = itemKeys(items);
  assert.deepEqual(planDelta({ items, saved: null, instructionsHash: 'h' }).start, 0);
  const saved = { v: 2, instructionsHash: 'h', instance: 'page-1', sent: keys };
  assert.equal(planDelta({ items, saved, instructionsHash: 'h', instance: 'page-1' }).start, 1);
  assert.equal(planDelta({ items, saved: { ...saved, v: 1 }, instructionsHash: 'h', instance: 'page-1' }).start, 0);
  assert.equal(planDelta({ items, saved: { ...saved, instructionsHash: 'other' }, instructionsHash: 'h', instance: 'page-1' }).start, 0);
  assert.equal(planDelta({ items, saved, instructionsHash: 'h', instance: undefined }).start, 0);
  assert.equal(planDelta({ items, saved, instructionsHash: 'h', instance: 'page-2' }).start, 0);
});

test('delta is off unless asked for, and off without an account home', async () => {
  const body = { input: [message('1', 'a')] };
  assert.equal((await createNativeDelta({ home: 'x', body, enabled: false })).applied, false);
  assert.equal((await createNativeDelta({ home: '', body, enabled: true })).applied, false);
});

test('the enabled marker turns delta on without restarting Magpie', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-delta-flag-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await nativeDeltaSwitch(home, {}), null);
  await makeDir(join(home, 'delta-v1'), { recursive: true });
  await writeFile(join(home, 'delta-v1', 'enabled'), '');
  assert.equal(await nativeDeltaSwitch(home, {}), 'file');
  assert.equal(await nativeDeltaSwitch(home, { MAGPIE_NATIVE_DELTA: '1' }), 'env');
  const threadId = randomUUID();
  const body = { instructions: 's', input: [message('1', 'a')],
    client_metadata: { 'x-codex-turn-metadata': { thread_id: threadId } } };
  const plan = await createNativeDelta({ home, body, conversation: page('page-1') });
  assert.equal(plan.applied, false, 'first turn sends everything but still records the prefix');
  await plan.commit();
  const second = await createNativeDelta({ home, conversation: page('page-1'),
    body: { ...body, input: [message('1', 'a'), message('2', 'b')] } });
  assert.deepEqual(second.body.input.map(item => item.id), ['2']);
});

test('a second turn sends only the new items, committed after the page completes', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-delta-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const threadId = randomUUID();
  const body = items => ({
    instructions: 'system',
    input: items,
    client_metadata: { 'x-codex-turn-metadata': { thread_id: threadId, turn_id: randomUUID() } },
  });
  const first = await createNativeDelta({ home, body: body([message('1', 'a')]), enabled: true,
    conversation: page('page-1') });
  assert.equal(first.applied, false, 'the first turn of a thread always sends everything');
  assert.equal(first.body.input.length, 1);
  await first.commit();

  const second = await createNativeDelta({
    home, body: body([message('1', 'a'), message('2', 'b'), message('3', 'c')]), enabled: true,
    conversation: page('page-1') });
  assert.equal(second.applied, true);
  assert.deepEqual(second.body.input.map(item => item.id), ['2', '3']);

  // Nothing commits until the page reports a completed turn, so a retry re-sends
  // exactly the same tail.
  const third = await createNativeDelta({
    home, body: body([message('1', 'a'), message('2', 'b'), message('3', 'c'), message('4', 'd')]), enabled: true,
    conversation: page('page-1') });
  assert.deepEqual(third.body.input.map(item => item.id), ['2', '3', '4']);

  const tapped = second.tap(sse({ type: 'response.completed', response: { status: 'completed' } }));
  await tapped.text();
  await new Promise(done => setTimeout(done, 50));
  const fourth = await createNativeDelta({
    home, body: body([message('1', 'a'), message('2', 'b'), message('3', 'c'), message('4', 'd')]), enabled: true,
    conversation: page('page-1') });
  assert.equal(fourth.applied, true, 'same items: only the trailing one is re-sent');
  assert.deepEqual(fourth.body.input.map(item => item.id), ['4']);
});

test('a divergent history after a lost page re-sends everything', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-delta-reset-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const threadId = randomUUID();
  const body = items => ({
    instructions: 'system', input: items,
    client_metadata: { 'x-codex-turn-metadata': { thread_id: threadId } },
  });
  const first = await createNativeDelta({ home, body: body([message('1', 'a')]), enabled: true,
    conversation: page('page-1') });
  await first.commit();
  const compacted = await createNativeDelta({ home, body: body([message('summary', 's'), message('2', 'b')]), enabled: true,
    conversation: page('page-1') });
  assert.equal(compacted.applied, false);
  assert.equal(compacted.body.input.length, 2);
});

test('a restarted daemon forces a full send even when the history still matches', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-delta-gen-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const threadId = randomUUID();
  const body = items => ({ instructions: 's', input: items,
    client_metadata: { 'x-codex-turn-metadata': { thread_id: threadId } } });
  const first = await createNativeDelta({ home, body: body([message('1', 'a')]), enabled: true, generation: '5001',
    conversation: page('page-1') });
  await first.commit();
  const sameDaemon = await createNativeDelta({ home, enabled: true, generation: '5001',
    conversation: page('page-1'), body: body([message('1', 'a'), message('2', 'b')]) });
  assert.deepEqual(sameDaemon.body.input.map(item => item.id), ['2']);
  const restarted = await createNativeDelta({ home, enabled: true, generation: '5002',
    conversation: page('page-1'), body: body([message('1', 'a'), message('2', 'b')]) });
  assert.equal(restarted.applied, false, 'a new page must receive the whole history again');
  assert.equal(restarted.body.input.length, 2);
});

test('a replaced or unprovable page forces the full history', async t => {
  const home = await mkdtemp(join(tmpdir(), 'native-delta-page-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const threadId = randomUUID();
  const body = items => ({ instructions: 's', input: items,
    client_metadata: { 'x-codex-turn-metadata': { thread_id: threadId } } });
  const first = await createNativeDelta({ home, body: body([message('1', 'a')]), enabled: true,
    conversation: page('page-1') });
  await first.commit();

  const replaced = await createNativeDelta({ home, enabled: true, conversation: page('page-2'),
    body: body([message('1', 'a'), message('2', 'b')]) });
  assert.equal(replaced.applied, false, 'a new page instance must receive everything');
  assert.equal(replaced.body.input.length, 2);

  const missing = await createNativeDelta({ home, enabled: true, conversation: async () => null,
    body: body([message('1', 'a'), message('2', 'b')]) });
  assert.equal(missing.applied, false, 'no proven page must receive everything');
  assert.equal(missing.body.input.length, 2);
});
