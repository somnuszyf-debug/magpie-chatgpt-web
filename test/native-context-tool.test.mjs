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
  'new Nv({name:t==="safe"?"codex-safe":"codex-native",version:yt},t==="safe"?{instructions:Bv}:void 0)',
  'inputSchema:{...Qr(t),wire_name:de.string().min(1).max(1000)',
  'async captureSubmissionBaseline(e,t,n=[],r){if(r!==void 0&&(!/^turn_[A-Za-z0-9_-]{32}$/.test(r)||!t?.includes(r)))throw Error("ChatGPT submission identity does not match its prepared prompt");',
  'async userMessageMatchesSubmission(e,t,n,r){return await this.withExpandedUserMessage(e,async(o)=>{if(r!==void 0)return',
  '"Copy turn_token exactly from the current request: turn_ followed by 32 case-sensitive characters. Do not guess or reuse an earlier token."',
  '.describe("Opaque capability for this request. Copy the complete turn_token from the current request unchanged, including case, hyphens and underscores. Never infer it from another turn or from an error.")',
];

function synthetic() {
  return `/* pinned cli */\n${anchors.join('\n')}\n`;
}

test('context tool patch rewrites the prepare path and broker surface', () => {
  const out = patchNativeContextTool(synthetic());
  assert.match(out, /magpieStashTurnContext\(n,be\)/);
  assert.match(out, /codex\.control\.context_open/);
  assert.match(out, /codex\.control\.context_read/);
  assert.match(out, /"submit_compaction_handoff","context_open","context_read"\]\.includes\(e\.method\)/);
  assert.match(out, /if\(e\.method==="context_open"\)return magpieOpenTurnContext\(this\)/);
  assert.match(out, /if\(e\.method==="context_read"\)return magpieReadTurnContext/);
  assert.match(out, /return\{text:mt\|\|"Continue the current Codex task\."/);
  assert.equal(out.split('"<codex_context_json>",be,"</codex_context_json>"').length - 1, 1,
    'the original composer return stays as the fallback');
  assert.equal(out.split('...qe].join(').length - 1, 1, 'only the inline fallback keeps the long footer');
  assert.match(out, /magpieNativeInstructions\(\)/);
  assert.match(out, /turn_token:\$v\.optional\(\)/);
  assert.match(out, /call codex_tool_call with wire_name \\"codex\.control\.context_open\\"/);
  assert.match(out, /turn_0{32}/);
  assert.match(out, /Only codex\.control\.context_open accepts the placeholder/);
  assert.match(out, /When calling codex\.control\.context_open before you have a token, pass turn_0{32}/);
  assert.match(out, /Before answering any task message, call this tool with wire_name/);
  assert.match(out, /!magpieContextToolEnabled\(\)&&!t\?\.includes\(r\)/);
  assert.match(out, /if\(r!==void 0&&!magpieContextToolEnabled\(\)\)return/);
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

test('plain turns send the user text verbatim and context_open finds the newest live turn', () => {
  const out = patchNativeContextTool(synthetic());
  const helpers = out.slice(out.indexOf('var __magpieTurnContexts'));
  const api = new Function('process', `${helpers}\nreturn {plain:magpiePlainText,stash:magpieStashTurnContext,open:magpieOpenTurnContext,instructions:magpieNativeInstructions};`)({ env: {} });
  assert.equal(api.plain([{ role: 'assistant', content: 'x' }, { role: 'user', content: 'hello' }]), 'hello');
  assert.equal(api.plain([{ role: 'user', content: [{ type: 'input_text', text: 'a' }, { type: 'input_text', text: 'b' }] }]), 'a\nb');
  assert.equal(api.plain([{ role: 'user', origin: 'codex_skill', content: 'skill' }, { role: 'user', content: 'task' }]), 'task');
  assert.equal(api.plain([{ role: 'assistant', content: 'only' }]), '');
  const channels = new Map([['turn_old', { completionCommitted: true }], ['turn_new', { completionCommitted: false }]]);
  api.stash('turn_old', 'old');
  api.stash('turn_new', 'new');
  assert.deepEqual(api.open({ channels }), { turn_token: 'turn_new', total: 3, offset: 0 });
  assert.throws(() => api.open({ channels: new Map() }), /not available/);
  assert.match(api.instructions(), /codex\.control\.context_open/);
  assert.match(api.instructions(), /system > developer > user/);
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
