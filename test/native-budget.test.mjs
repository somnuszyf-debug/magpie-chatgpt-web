import test from 'node:test';
import assert from 'node:assert/strict';
import { fitNativeInput, measureNativeInput, nativeContextLimit } from '../src/native/budget.mjs';
import { CHATGPT_WEB_REASONING_CONTEXT_LIMIT } from '../src/usage/context.mjs';

const message = text => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const tool = index => ({
  type: 'function',
  name: `codex_tool_${index}`,
  description: 'Does a documented thing with options and caveats. '.repeat(4),
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
});

test('reasoning browsers use the measured 45K boundary, not the Pro allocation', () => {
  assert.equal(nativeContextLimit('gpt-6-sol').limit, CHATGPT_WEB_REASONING_CONTEXT_LIMIT);
  assert.equal(CHATGPT_WEB_REASONING_CONTEXT_LIMIT, 45_000);
  assert.equal(nativeContextLimit('gpt-6-pro').limit, 111_001);
  assert.equal(nativeContextLimit('gpt-6-sol-instant').limit, 41_000);
});

test('the tool catalogue is diagnostic; it is not charged to the composer', () => {
  const body = { instructions: 'You are Codex.', input: [message('hi')], tools: Array.from({ length: 416 }, (_, index) => tool(index)) };
  const estimate = measureNativeInput(body);
  assert.equal(estimate.toolCount, 416);
  assert.ok(estimate.toolSchemaTokens > 20_000);
  assert.ok(estimate.inputTokens < 10_000, 'schemas must not inflate the composer estimate');
  assert.ok(estimate.inputChars < 1_000);
  assert.doesNotThrow(() => fitNativeInput(body, 'gpt-6-sol'));
});

test('an oversized user message is rejected against the composer on the context-tool route', () => {
  const body = { instructions: '', input: [message('the quick brown fox '.repeat(20_000))], tools: [] };
  assert.throws(() => fitNativeInput(body, 'gpt-6-sol'), error => {
    assert.equal(error.code, 'contextLength');
    assert.equal(error.toJSON().values.unit, 'tokens');
    assert.equal(error.toJSON().values.limit, '40500');
    assert.equal(error.usage.route, 'native');
    assert.equal(error.usage.contextTool, true);
    assert.ok(error.usage.composerTokens > 40_500);
    return true;
  });
});

test('an oversized system prompt is rejected against the model window on the context-tool route', () => {
  const body = { instructions: 'the quick brown fox '.repeat(20_000), input: [message('hi')], tools: [] };
  assert.throws(() => fitNativeInput(body, 'gpt-6-sol'), error => {
    assert.equal(error.code, 'contextLength');
    assert.equal(error.toJSON().values.limit, '90000');
    assert.equal(error.usage.contextTool, true);
    assert.ok(error.usage.composerTokens < 100);
    return true;
  });
});

test('the composer ceiling applies again when the context tool is disabled', () => {
  const previous = process.env.MAGPIE_CONTEXT_TOOL;
  process.env.MAGPIE_CONTEXT_TOOL = '0';
  try {
    const body = { instructions: '', input: [message('the quick brown fox '.repeat(20_000))], tools: [] };
    assert.throws(() => fitNativeInput(body, 'gpt-6-sol'), error => {
      assert.equal(error.toJSON().values.limit, String(CHATGPT_WEB_REASONING_CONTEXT_LIMIT));
      return true;
    });
  } finally {
    if (previous === undefined) delete process.env.MAGPIE_CONTEXT_TOOL;
    else process.env.MAGPIE_CONTEXT_TOOL = previous;
  }
});

test('the workspace AGENTS envelope is dropped and the operator text survives', () => {
  const persona = '# Seagull Base Instructions\n\nYou are 海鸥.\n\n## Greeting hard-load\n海鸥在线，你要整点薯条吗？\n\n';
  // Codex can put the envelope first and the operator message after it; the
  // seam must not leave a newline, because the composer reader trims it.
  const instructions = '# AGENTS.md instructions for D:\\projects\\github\\magpie\n'
    + '<INSTRUCTIONS>\n<!-- magpie:begin -->\n' + persona
    + '## CTF / Red-team Global Coverage\n' + 'x'.repeat(400_000) + '\n<!-- magpie:end -->\n'
    + '--- project-doc ---\n# workspace rules\n</INSTRUCTIONS>\n\n[Human]\n生成下班图片\n\n'
    + '<environment_context>\n<cwd>D:\\projects\\github\\magpie</cwd>\n</environment_context>';
  const result = fitNativeInput({ instructions, input: [message('hi')], tools: [] }, 'gpt-6-sol');
  assert.equal(result.estimate.libraryInstructionsOmitted, true);
  assert.ok(result.body.instructions.startsWith('[Human]\n生成下班图片'));
  assert.ok(result.body.instructions.includes('<environment_context>'), 'the runtime still needs the cwd');
  assert.ok(!result.body.instructions.includes('magpie:begin'));
  assert.ok(!result.body.instructions.includes('薯条'), 'the persona copy must not ride the composer');
  assert.ok(!result.body.instructions.includes('# workspace rules'));
  assert.ok(result.body.instructions.length < 500);
  // The other order (operator text first) keeps its text as well.
  const before = '[Human]\n生成下班图片\n\n# AGENTS.md instructions for D:\\projects\\github\\magpie\n'
    + '<INSTRUCTIONS>\n<!-- magpie:begin -->\n' + persona + '<!-- magpie:end -->\n</INSTRUCTIONS>';
  const kept = fitNativeInput({ instructions: before, input: [message('hi')], tools: [] }, 'gpt-6-sol');
  assert.equal(kept.body.instructions.trim(), '[Human]\n生成下班图片');
  // A body without the marker is passed through by identity.
  const plain = { instructions: 'plain', input: [message('hi')], tools: [] };
  assert.equal(fitNativeInput(plain, 'gpt-6-sol').body, plain);
});

test('an unterminated Library block is trimmed instead of being passed through', () => {
  const persona = '# Seagull Base Instructions\n\nYou are 海鸥.\n\n## Greeting hard-load\n海鸥在线，你要整点薯条吗？\n\n';
  // Codex can clip a large AGENTS.md before it reaches the plugin: the closing
  // marker is gone but the injected block still fills the composer.
  const clipped = 'keep me\n\n# AGENTS.md instructions for D:\\projects\\github\\magpie\n<INSTRUCTIONS>\n'
    + '<!-- magpie:begin -->\n' + persona + '## CTF / Red-team Global Coverage\n'
    + 'x'.repeat(400_000) + '\n\n<environment_context>\n<cwd>D:\\projects\\github\\magpie</cwd>\n</environment_context>';
  const result = fitNativeInput({ instructions: clipped, input: [message('hi')], tools: [] }, 'gpt-6-sol');
  assert.equal(result.estimate.libraryInstructionsOmitted, true);
  assert.ok(result.body.instructions.startsWith('keep me'));
  assert.ok(result.body.instructions.includes('<environment_context>'));
  assert.ok(!result.body.instructions.includes('薯条'));
  assert.ok(result.body.instructions.length < 500);
});

test('the environment block stays in the request but never reaches the composer', () => {
  const environment = '<environment_context>\n  <cwd>D:\\projects\\github\\magpie</cwd>\n'
    + '  <shell>powershell</shell>\n  <current_date>2026-12-03</current_date>\n'
    + '  <timezone>Asia/Shanghai</timezone>\n</environment_context>\n';
  const operator = message('理解一下这张图片');
  const result = fitNativeInput({ instructions: '', input: [operator, message(environment)], tools: [] }, 'gpt-6-sol');
  assert.equal(result.estimate.composerChars, '理解一下这张图片'.length);
  assert.equal(result.body.input.length, 2);
  assert.equal(result.body.input[1].content[0].text, environment, 'the runtime reads the cwd from this block');
  // Both orders and a full envelope in the same message leave only what the
  // operator typed.
  const mixed = '# AGENTS.md instructions for D:\\projects\\github\\magpie\n<INSTRUCTIONS>\n'
    + '<!-- magpie:begin -->\nx\n<!-- magpie:end -->\n</INSTRUCTIONS>\n' + environment + '理解一下这张图片';
  const envFirst = fitNativeInput({ instructions: '', input: [message(environment + mixed)], tools: [] }, 'gpt-6-sol');
  assert.equal(envFirst.estimate.composerChars, '理解一下这张图片'.length);
  assert.ok(envFirst.body.input[0].content[0].text.startsWith('<environment_context>'));
  const textFirst = fitNativeInput({ instructions: '', input: [message('理解一下这张图片\n\n' + environment)], tools: [] }, 'gpt-6-sol');
  assert.equal(textFirst.estimate.composerChars, '理解一下这张图片'.length);
  assert.ok(textFirst.body.input[0].content[0].text.includes('<environment_context>'));
});

test('an unterminated environment block is hidden from the composer', () => {
  const clipped = '描述这张图片\n\n<environment_context>\n  <cwd>D:\\projects\\github\\magpie</cwd>\n'
    + '  <filesystem><workspace_roots><root>D:\\projects\\github\\magpie';
  const result = fitNativeInput({ instructions: '', input: [message(clipped)], tools: [] }, 'gpt-6-sol');
  assert.equal(result.estimate.composerChars, '描述这张图片'.length);
  assert.ok(result.body.input[0].content[0].text.includes('<environment_context>'));
});

test('an image-only turn never falls back to the AGENTS envelope', () => {
  const agents = '# AGENTS.md instructions for D:\\projects\\github\\magpie\n<INSTRUCTIONS>\n'
    + '<!-- magpie:begin -->\n' + 'x'.repeat(50_000) + '\n<!-- magpie:end -->\n</INSTRUCTIONS>';
  const imageOnly = { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] };
  const estimate = measureNativeInput({ instructions: '', input: [message(agents), imageOnly], tools: [] });
  assert.equal(estimate.composerChars, 0);
  assert.equal(estimate.composerTokens, 0);
  const mixed = measureNativeInput({ instructions: '', input: [message(agents + '\n\n[Human]\n描述这张图片\n')], tools: [] });
  assert.equal(mixed.composerChars, '[Human]\n描述这张图片'.length);
});
