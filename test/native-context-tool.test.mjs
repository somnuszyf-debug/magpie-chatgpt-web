import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchNativeContextTool, nativeContextToolEnabled } from '../src/native/context-tool.mjs';
import { fitNativeInput } from '../src/native/budget.mjs';

const anchors = [
  'let be=ou(JSON.stringify({version:3,system:d,messages:D}));return{text:[...p,...re,...h,...m,...w,...g,ve,"```text","<codex_context_json>",be,"</codex_context_json>","```",...qe].join(`\n`),images:L,...O}',
  '"submit_compaction_handoff"].includes(e.method)',
  'return this.compactionTransactions.submit(e.token,e.handoffId,e.summary),{submitted:!0}}',
  'let{wire_name:u,arguments:d,input:p}=c,h=eo(t,c);if(t==="native"&&u===Yr){',
  'Invoke an exact wire_name returned by codex_tool_inventory. The outer Codex runtime performs the call, approvals, and UI lifecycle.',
];

function synthetic() {
  return `/* pinned cli */\n${anchors.join('\n')}\n`;
}

test('context tool patch rewrites the prepare path and broker surface', () => {
  const out = patchNativeContextTool(synthetic());
  assert.match(out, /magpieStashTurnContext\(n,be\)/);
  assert.match(out, /codex\.control\.context_read/);
  assert.match(out, /"submit_compaction_handoff","context_read"\]\.includes\(e\.method\)/);
  assert.match(out, /if\(e\.method==="context_read"\)return magpieReadTurnContext/);
  assert.ok(out.includes("This turn's task context is not in this message"));
  assert.equal(out.split('"<codex_context_json>",be,"</codex_context_json>"').length - 1, 1,
    'the original composer return stays as the fallback');
  assert.match(out, /JSON\.stringify\(\{turn_token:n\}\)/);
  assert.equal(out.split('...qe].join(').length - 1, 1, 'only the inline fallback keeps the long footer');
});

test('context tool patch is idempotent-safe and rejects already patched input', () => {
  const once = patchNativeContextTool(synthetic());
  assert.throws(() => patchNativeContextTool(once), /already patched/);
});

test('context tool helpers chunk, bound and reject unknown turns', () => {
  const out = patchNativeContextTool(synthetic());
  const helpers = out.slice(out.indexOf('var __magpieTurnContexts'));
  const api = new Function('process', `${helpers}\nreturn {stash:magpieStashTurnContext,read:magpieReadTurnContext,enabled:magpieContextToolEnabled};`)({ env: {} });
  api.stash('turn_a', 'x'.repeat(450));
  const first = api.read('turn_a', 0, 200);
  assert.equal(first.total, 450);
  assert.equal(first.offset, 0);
  assert.equal(first.text.length, 200);
  assert.equal(first.next_offset, 200);
  const last = api.read('turn_a', first.next_offset, 200);
  assert.equal(last.text.length, 200);
  assert.equal(last.next_offset, 400);
  const tail = api.read('turn_a', last.next_offset, 200);
  assert.equal(tail.text.length, 50);
  assert.equal(tail.next_offset, null);
  assert.throws(() => api.read('turn_missing', 0, 10), /not available/);
  assert.throws(() => api.read('turn_a', 900, 10), /outside/);
  assert.equal(api.enabled(), true);
  assert.equal(new Function('process', `${helpers}\nreturn magpieContextToolEnabled();`)({ env: { MAGPIE_CONTEXT_TOOL: '0' } }), false);
});

test('context tool keeps only the newest sixteen turns', () => {
  const out = patchNativeContextTool(synthetic());
  const helpers = out.slice(out.indexOf('var __magpieTurnContexts'));
  const api = new Function('process', `${helpers}\nreturn {stash:magpieStashTurnContext,read:magpieReadTurnContext};`)({ env: {} });
  for (let index = 0; index < 20; index += 1) api.stash(`turn_${index}`, `ctx-${index}`);
  assert.throws(() => api.read('turn_0', 0, 10), /not available/);
  assert.equal(api.read('turn_19', 0, 10).text, 'ctx-19');
});

test('budget uses the model window when the context tool carries the prompt', () => {
  const instructions = 'a'.repeat(400_000);
  const body = { model: 'gpt-6', instructions, input: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] };
  const previous = process.env.MAGPIE_CONTEXT_TOOL;
  try {
    delete process.env.MAGPIE_CONTEXT_TOOL;
    assert.equal(nativeContextToolEnabled(), true);
    assert.doesNotThrow(() => fitNativeInput(body, 'gpt-6'));
    process.env.MAGPIE_CONTEXT_TOOL = '0';
    assert.equal(nativeContextToolEnabled(), false);
    assert.throws(() => fitNativeInput(body, 'gpt-6'), /45000-tokens/);
  } finally {
    if (previous === undefined) delete process.env.MAGPIE_CONTEXT_TOOL;
    else process.env.MAGPIE_CONTEXT_TOOL = previous;
  }
});

test('pinned CLI keeps all context tool anchors', { skip: !process.env.NATIVE_REFERENCE_CLI }, async () => {
  const entry = resolve(process.env.NATIVE_REFERENCE_CLI);
  await stat(entry);
  const source = await readFile(entry, 'utf8');
  const out = patchNativeContextTool(source);
  assert.ok(out.length > source.length);
  assert.match(out, /magpieReadTurnContext/);
});
