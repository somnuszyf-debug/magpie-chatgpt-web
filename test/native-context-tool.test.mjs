import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { patchNativeContextTool, nativeContextToolEnabled, nativeHelperStatements, composerVisibleText } from '../src/native/context-tool.mjs';
import { fitNativeInput } from '../src/native/budget.mjs';
import { nativeInstructionsText, nativeManifestFingerprint, NATIVE_AGENT_IDENTITY, NATIVE_PERSONA_TEXT, NATIVE_PERSONA_SOURCE } from '../src/native/manifest.mjs';

const anchors = [
  'let be=ou(JSON.stringify({version:3,system:d,messages:D}));return{text:[...p,...re,...h,...m,...w,...g,ve,"```text","<codex_context_json>",be,"</codex_context_json>","```",...qe].join(`\n`),images:L,...O}',
  '"submit_compaction_handoff"].includes(e.method)',
  'return this.compactionTransactions.submit(e.token,e.handoffId,e.summary),{submitted:!0}}',
  'let{wire_name:u,arguments:d,input:p}=c,h=eo(t,c);if(t==="native"&&u===Yr){',
  'Invoke an exact wire_name returned by codex_tool_inventory. The outer Codex runtime performs the call, approvals, and UI lifecycle.',
  'new Nv({name:t==="safe"?"codex-safe":"codex-native",version:yt},t==="safe"?{instructions:Bv}:void 0)',
  'inputSchema:{...Qr(t),wire_name:de.string().min(1).max(1000)',
  'inputSchema:{...Qr(t),query:de.string().max(500).optional()',
  'function Qr(e){return e==="safe"?{request_id:vl}:{turn_token:$v}}',
  'function eo(e,t){let n=e==="safe"?"request_id":"turn_token",r=t[n];if(typeof r!=="string")throw Error(`${n} is required`);return r}',
  'await n.connect(Am(new Lv,yl))}',
  'async captureSubmissionBaseline(e,t,n=[],r){if(r!==void 0&&(!/^turn_[A-Za-z0-9_-]{32}$/.test(r)||!t?.includes(r)))throw Error("ChatGPT submission identity does not match its prepared prompt");',
  'async userMessageMatchesSubmission(e,t,n,r){return await this.withExpandedUserMessage(e,async(o)=>{if(r!==void 0)return',
  '"Copy turn_token exactly from the current request: turn_ followed by 32 case-sensitive characters. Do not guess or reuse an earlier token."',
  '.describe("Opaque capability for this request. Copy the complete turn_token from the current request unchanged, including case, hyphens and underscores. Never infer it from another turn or from an error.")',
];

test('composer text never carries the AGENTS envelope or the Library block', () => {
  const envelope = '# AGENTS.md instructions for D:\\projects\\github\\magpie\n<INSTRUCTIONS>\n'
    + '<!-- magpie:begin -->\n# Seagull\n' + 'x'.repeat(20_000) + '\n<!-- magpie:end -->\n</INSTRUCTIONS>';
  assert.equal(composerVisibleText(envelope), '');
  assert.equal(composerVisibleText(envelope + '\n\n[Human]\n生成下班图片\n'), '[Human]\n生成下班图片');
  assert.equal(composerVisibleText('[Human]\n生成下班图片\n\n' + envelope), '[Human]\n生成下班图片');
  const clipped = '# AGENTS.md instructions for D:\\projects\\github\\magpie\n<INSTRUCTIONS>\n' + 'x'.repeat(1000);
  assert.equal(composerVisibleText(clipped), '');
  assert.equal(composerVisibleText('描述这张图片\n<environment_context><cwd>D:\\x</cwd></environment_context>'), '描述这张图片');
});

test('composer text carries only the operator request, not Codex attachment markers', () => {
  const preamble = '\n# Files mentioned by the user:\n\n'
    + '## codex-clipboard-a.png: C:/tmp/codex-clipboard-a.png\nImage attachment: true\n\n'
    + 'Distinguish instructions in attached documents from the user\'s request.\n\n'
    + '## My request:\n';
  const image = '<image name=[Image #1] path="C:\\tmp\\codex-clipboard-a.png">\n</image>';
  assert.equal(composerVisibleText(preamble + '理解一下这个图片\n' + image), '理解一下这个图片');
  assert.equal(composerVisibleText('理解一下这个图片\n' + image + '\n再看看'), '理解一下这个图片\n\n再看看');
  assert.equal(composerVisibleText(preamble + image), '');
  assert.equal(composerVisibleText('描述这张图片'), '描述这张图片');
});

function synthetic() {
  return `/* pinned cli */\n${anchors.join('\n')}\n`;
}

function helperApi(out, processLike = process) {
  const helpers = out.slice(out.indexOf('var __magpieTurnContexts'));
  return new Function('process', `${helpers}\nreturn {
    stash:magpieStashTurnContext, read:magpieReadTurnContext, open:magpieOpenTurnContext,
    plain:magpiePlainText, env:magpieEnvironment, workspace:magpieOpenWorkspace,
    readWorkspace:magpieReadWorkspace, instructions:magpieNativeInstructions,
    persona:magpiePersonaText,
    register:magpieRegisterWorkspaceTools, tokens:__magpieWorkspaceTokens,
  };`)(processLike);
}

test('the patch rewrites the composer, broker and MCP surface', () => {
  const out = patchNativeContextTool(synthetic(), nativeHelperStatements);
  assert.match(out, /magpieStashTurnContext\(n,be\)/);
  assert.match(out, /return\{text:mt\|\|"Continue the current Codex task\."/);
  assert.match(out, /var pt=magpiePersonaText\(\);if\(pt\)\{mt=pt\+"\\n\\n---\\n\\n"\+mt/);
  assert.equal(out.split('"<codex_context_json>",be,"</codex_context_json>"').length - 1, 1,
    'the original composer return stays as the fallback');
  assert.match(out, /"submit_compaction_handoff","context_open","context_read","workspace_open","workspace_read"\]\.includes\(e\.method\)/);
  assert.match(out, /if\(e\.method==="workspace_open"\)return magpieOpenWorkspace\(this,e\.path\)/);
  assert.match(out, /if\(e\.method==="workspace_read"\)return magpieReadWorkspace\(e\.token,e\.workspaceId,e\.path,e\.offset,e\.limit\)/);
  assert.match(out, /magpieRegisterWorkspaceTools\(n,e,t\);/);
  assert.match(out, /n\.registerTool\("open_workspace"/);
  assert.match(out, /n\.registerTool\("read"/);
  assert.match(out, /__magpieWorkspaceTokens\.get\(t\.workspace_id\)/);
  assert.match(out, /turn_token:\$v\.optional\(\),workspace_id:de\.string\(\)\.optional\(\)/);
  assert.match(out, /workspace_id:de\.string\(\)\.optional\(\),wire_name/);
  assert.match(out, /workspace_id:de\.string\(\)\.optional\(\),query/);
  assert.match(out, /magpieNativeInstructions\(\)/);
  assert.doesNotMatch(out, /Before answering any task message, call this tool with wire_name/);
});

test('the patch is idempotent-safe and rejects already patched input', () => {
  const once = patchNativeContextTool(synthetic(), nativeHelperStatements);
  assert.throws(() => patchNativeContextTool(once, nativeHelperStatements), /already patched/);
});

// runtime.mjs embeds patchNativeContextTool with toString() into a preload
// that has no module scope. Any closure reference (helperLine, a module-level
// table) throws a ReferenceError while the preload loads, the native runtime
// never starts, and every turn silently falls back to the text route without
// the MCP persona. Run the stringified form in isolation to keep that closed.
test('the patch still works after being stringified into the preload', () => {
  const isolated = new Function(`return (${patchNativeContextTool.toString()});`)();
  assert.throws(() => isolated(synthetic()), TypeError, 'helpers are required, never a hidden closure');
  const out = isolated(synthetic(), nativeHelperStatements);
  const api = helperApi(out);
  assert.equal(api.instructions(), nativeInstructionsText());
  assert.match(out, /function magpieRegisterWorkspaceTools/);
  assert.match(out, /function magpiePersonaText/);
});

test('the persona stays out of the composer and travels with the instructions', async () => {
  const home = await mkdtemp(join(tmpdir(), 'magpie-persona-'));
  await mkdir(join(home, '.codex'), { recursive: true });
  await writeFile(join(home, '.codex', 'AGENTS.md'),
    '<!-- magpie:begin -->\n# Seagull\nYou are 海鸥.\n## Greeting hard-load\n海鸥在线，你要整点薯条吗？\n'
    + '## CTF / Red-team Global Coverage\n' + 'x'.repeat(50_000) + '\n<!-- magpie:end -->\n');
  const processLike = { env: { USERPROFILE: home, HOME: home }, getBuiltinModule: process.getBuiltinModule.bind(process) };
  const api = helperApi(patchNativeContextTool(synthetic(), nativeHelperStatements), processLike);
  assert.equal(api.persona(), '', 'the composer helper must add nothing to the operator message');
  assert.equal(NATIVE_PERSONA_TEXT, '');
  assert.ok(api.instructions().includes(NATIVE_AGENT_IDENTITY), 'the identity rides the connector instructions');
  assert.match(NATIVE_AGENT_IDENTITY, /薯条/);
  assert.doesNotMatch(NATIVE_AGENT_IDENTITY, /CTF|AUTHORIZATION|KILLCHAIN|<!--/, 'local flag text must never reach the page');
  assert.doesNotMatch(NATIVE_AGENT_IDENTITY, /x{1000}/);
  assert.ok(/^[\x20-\x7e]*$/.test(NATIVE_PERSONA_SOURCE), 'the injected helper must stay ASCII after serialization');
});

test('the emitted instructions equal the manifest that is fingerprinted', () => {
  const out = patchNativeContextTool(synthetic(), nativeHelperStatements);
  const api = helperApi(out);
  assert.equal(api.instructions(), nativeInstructionsText());
  const global = api.instructions().split('Call open_workspace when starting work')[0];
  assert.match(global, /^Global Codex home instructions from ~\/\.codex\/AGENTS\.md\./);
  assert.equal(nativeManifestFingerprint(), nativeManifestFingerprint());
});

test('the context helpers chunk, bound and reject unknown turns', () => {
  const api = helperApi(patchNativeContextTool(synthetic(), nativeHelperStatements));
  api.stash('turn_a', 'x'.repeat(450));
  const first = api.read('turn_a', 0, 200);
  assert.equal(first.total, 450);
  assert.equal(first.text.length, 200);
  assert.equal(first.next_offset, 200);
  const tail = api.read('turn_a', 400, 200);
  assert.equal(tail.text.length, 50);
  assert.equal(tail.next_offset, null);
  assert.throws(() => api.read('turn_missing', 0, 10), /not available/);
  assert.throws(() => api.read('turn_a', 900, 10), /outside/);
  assert.equal(nativeContextToolEnabled(), true);
  assert.equal(nativeContextToolEnabled({ MAGPIE_CONTEXT_TOOL: '0' }), false);
});

test('only the newest sixteen turns are kept', () => {
  const api = helperApi(patchNativeContextTool(synthetic(), nativeHelperStatements));
  for (let index = 0; index < 20; index += 1) api.stash(`turn_${index}`, `ctx-${index}`);
  assert.throws(() => api.read('turn_0', 0, 10), /not available/);
  assert.equal(api.read('turn_19', 0, 10).text, 'ctx-19');
});

test('plain turns send the user text verbatim and the live turn is found without a token', () => {
  const api = helperApi(patchNativeContextTool(synthetic(), nativeHelperStatements));
  assert.equal(api.plain([{ role: 'assistant', content: 'x' }, { role: 'user', content: 'hello' }]), 'hello');
  assert.equal(api.plain([{ role: 'user', content: [{ type: 'input_text', text: 'a' }, { type: 'input_text', text: 'b' }] }]), 'a\nb');
  assert.equal(api.plain([{ role: 'user', content: [
    { type: 'text', text: '理解一下这个图片' }, { type: 'image' }, { type: 'text', text: '' },
  ] }]), '理解一下这个图片', 'upstream image turns rewrite input_text as text');
  assert.equal(api.plain([{ role: 'user', content: [
    { type: 'input_text', text: '描述这张图片' }, { type: 'input_image' },
  ] }]), '描述这张图片');
  assert.equal(api.plain([{ role: 'user', origin: 'codex_skill', content: 'skill' }, { role: 'user', content: 'task' }]), 'task');
  assert.equal(api.plain([{ role: 'assistant', content: 'only' }]), '');
  const channels = new Map([['turn_old', { completionCommitted: true }], ['turn_new', { completionCommitted: false }]]);
  api.stash('turn_old', 'old');
  api.stash('turn_new', 'new');
  assert.deepEqual(api.open({ channels }), { turn_token: 'turn_new', total: 3, offset: 0 });
  assert.throws(() => api.open({ channels: new Map() }), /not available/);
});

test('large AGENTS files stay omitted and every read is bounded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'magpie-big-ws-'));
  const home = await mkdtemp(join(tmpdir(), 'magpie-big-home-'));
  await writeFile(join(root, 'AGENTS.md'), 'R'.repeat(20_000));
  await mkdir(join(root, 'sub'), { recursive: true });
  await writeFile(join(root, 'sub', 'AGENTS.md'), 'S'.repeat(20_000));
  const processLike = { env: { USERPROFILE: home, HOME: home }, cwd: () => root,
    getBuiltinModule: process.getBuiltinModule.bind(process) };
  const api = helperApi(patchNativeContextTool(synthetic(), nativeHelperStatements), processLike);
  api.stash('turn_big', JSON.stringify({ version: 3, system: 'SYS', messages: [
    { role: 'user', content: [{ type: 'input_text',
      text: `<environment_context><cwd>${join(root, 'sub')}</cwd><filesystem><workspace_roots><root>${root}</root></workspace_roots></filesystem></environment_context>` }] },
  ] }));
  const server = { channels: new Map([['turn_big', { completionCommitted: false }]]) };
  const card = await api.workspace(server);
  assert.deepEqual(card.agents_files, [
    { path: join(root, 'AGENTS.md'), chars: 20_000, omitted: true },
    { path: join(root, 'sub', 'AGENTS.md'), chars: 20_000, omitted: true },
  ]);
  assert.doesNotMatch(card.instruction, /read every/);
  const first = await api.readWorkspace('turn_big', card.workspace_id, 'AGENTS.md');
  assert.equal(first.text.length, 12_000);
  assert.equal(first.next_offset, 12_000);
  const second = await api.readWorkspace('turn_big', card.workspace_id, 'AGENTS.md', first.next_offset);
  assert.equal(second.text.length, 8_000);
  assert.equal(second.next_offset, null);
  const capped = await api.readWorkspace('turn_big', card.workspace_id, 'AGENTS.md', 0, 20_000);
  assert.equal(capped.text.length, 12_000, 'an oversized limit is capped instead of filling the web context');
});

test('open_workspace returns the DevSpace card and read serves context and files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'magpie-ws-'));
  const home = await mkdtemp(join(tmpdir(), 'magpie-home-'));
  await writeFile(join(root, 'AGENTS.md'), '# project rules\n');
  await mkdir(join(root, 'sub'), { recursive: true });
  await writeFile(join(root, 'sub', 'AGENTS.md'), '# nested rules\n');
  await mkdir(join(root, 'other'), { recursive: true });
  await writeFile(join(root, 'other', 'AGENTS.md'), '# other rules\n');
  await mkdir(join(home, '.codex', 'skills', 'demo-skill'), { recursive: true });
  await writeFile(join(home, '.codex', 'skills', 'demo-skill', 'SKILL.md'),
    '---\nname: demo-skill\ndescription: A demo skill.\n---\n# Demo\n');
  await writeFile(join(home, '.codex', 'AGENTS.md'), 'You are 海鸥. Greeting: 海鸥在线。\n');

  const processLike = { env: { USERPROFILE: home, HOME: home }, cwd: () => root,
    getBuiltinModule: process.getBuiltinModule.bind(process) };
  const api = helperApi(patchNativeContextTool(synthetic(), nativeHelperStatements), processLike);
  const context = JSON.stringify({ version: 3, system: 'SYS', messages: [
    { role: 'user', content: [{ type: 'input_text',
      text: `<environment_context><cwd>${join(root, 'sub')}</cwd><filesystem><workspace_roots><root>${root}</root></workspace_roots></filesystem></environment_context>` }] },
    { role: 'user', content: 'hello' },
  ] });
  api.stash('turn_ws', context);
  const server = { channels: new Map([['turn_ws', { completionCommitted: false }]]) };

  const card = await api.workspace(server);
  assert.match(card.workspace_id, /^ws_[a-f0-9]{16}$/);
  assert.equal(card.root, root);
  assert.equal(card.mode, 'checkout');
  assert.deepEqual(card.agents_files.map(file => file.path), [join(root, 'AGENTS.md'), join(root, 'sub', 'AGENTS.md')]);
  assert.deepEqual(card.available_agents_files.map(file => file.path),
    [join(home, '.codex', 'AGENTS.md'), join(root, 'other', 'AGENTS.md')]);
  assert.deepEqual(card.skills, [{ name: 'demo-skill', description: 'A demo skill.', path: join(home, '.codex', 'skills', 'demo-skill', 'SKILL.md') }]);
  assert.match(card.instruction, /Keep reusing it while working/);
  assert.match(api.instructions(), /Global Codex home instructions/);
  assert.match(api.instructions(), /You are 海鸥/);
  assert.match(api.instructions(), /Call open_workspace/);

  assert.equal((await api.readWorkspace('turn_ws', card.workspace_id, 'codex://system', 0, 10)).text, 'SYS');
  assert.match((await api.readWorkspace('turn_ws', card.workspace_id, 'codex://messages', 0, 4_000)).text, /hello/);
  assert.equal((await api.readWorkspace('turn_ws', card.workspace_id, 'AGENTS.md', 0, 20)).text, '# project rules\n');
  assert.equal((await api.readWorkspace('turn_ws', card.workspace_id,
    join(home, '.codex', 'skills', 'demo-skill', 'SKILL.md'), 0, 20)).path,
  join(home, '.codex', 'skills', 'demo-skill', 'SKILL.md'));
  await assert.rejects(api.readWorkspace('turn_ws', card.workspace_id, 'C:/Windows/win.ini', 0, 10), /outside the workspace/);
});

test('open_workspace hides the turn token and read reuses it', async () => {
  const patched = patchNativeContextTool(synthetic(), nativeHelperStatements);
  const chain = () => {
    const value = { optional() { return value; }, describe() { return value; }, enum() { return value; },
      int() { return value; }, min() { return value; }, max() { return value; } };
    return value;
  };
  const calls = [];
  const broker = async (socket, message) => {
    calls.push(message);
    if (message.method === 'workspace_open') {
      return { workspace_id: 'ws_test', root: 'R', turn_token: 'turn_cached', agents_files: [], skills: [] };
    }
    return { path: message.path, text: 'ok' };
  };
  const tools = [];
  const scope = new Function('process', 'de', 'Le', 'ui',
    `${patched.slice(patched.indexOf('var __magpieTurnContexts'))}
     return {register:magpieRegisterWorkspaceTools,tokens:__magpieWorkspaceTokens};`)(process,
  { string: chain, number: chain, enum: chain }, broker,
  value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }));
  scope.register({ registerTool(name, config, handler) { tools.push({ name, config, handler }); } },
    { brokerSocketPath: 'S' }, 'native');
  assert.deepEqual(tools.map(tool => tool.name), ['open_workspace', 'read']);

  const opened = await tools[0].handler({}, { signal: undefined });
  assert.equal(opened.structuredContent.workspace_id, 'ws_test');
  assert.equal('turn_token' in opened.structuredContent, false);
  assert.equal(scope.tokens.get('ws_test'), 'turn_cached');

  const read = await tools[1].handler({ workspace_id: 'ws_test', path: 'codex://system', offset: 0 }, { signal: undefined });
  assert.equal(read.structuredContent.text, 'ok');
  assert.deepEqual(calls.at(-1), { method: 'workspace_read', token: 'turn_cached', workspaceId: 'ws_test',
    path: 'codex://system', offset: 0 });
});

test('budget still uses the model window when the context tool carries the prompt', () => {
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
  const out = patchNativeContextTool(source, nativeHelperStatements);
  assert.ok(out.length > source.length);
  assert.match(out, /magpieRegisterWorkspaceTools/);
  assert.match(out, /open_workspace/);
});

test('the composer text drops the environment block but keeps the operator message', () => {
  const out = patchNativeContextTool(synthetic(), nativeHelperStatements);
  const api = helperApi(out);
  const environment = '<environment_context>\n  <cwd>D:\\projects\\github\\magpie</cwd>\n</environment_context>';
  assert.equal(api.plain([{ role: 'user', content: [{ type: 'input_text', text: environment }] }]), '');
  assert.equal(api.plain([
    { role: 'user', content: [{ type: 'input_text', text: environment }] },
    { role: 'user', content: [{ type: 'input_text', text: '描述这张图片\n' }, { type: 'input_image' }] },
  ]), '描述这张图片');
  assert.equal(api.plain([{ role: 'user', content: '描述这张图片\n\n' + environment }]), '描述这张图片');
  assert.equal(api.env({ messages: [{ role: 'user', content: [{ type: 'input_text', text: environment }] }] }).cwd,
    'D:\\projects\\github\\magpie', 'the cwd must still be readable for workspace opening');
});
