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

test('the Magpie Library block keeps the persona head and drops the rest', () => {
  const persona = '# Seagull Base Instructions\n\nYou are 海鸥.\n\n## Greeting hard-load\n海鸥在线，你要整点薯条吗？\n\n';
  const instructions = 'keep me\n<!-- magpie:begin -->\n' + persona
    + '## CTF / Red-team Global Coverage\n' + 'x'.repeat(400_000) + '\n<!-- magpie:end -->\nend';
  const result = fitNativeInput({ instructions, input: [message('hi')], tools: [] }, 'gpt-6-sol');
  assert.equal(result.estimate.libraryInstructionsOmitted, true);
  assert.ok(result.body.instructions.startsWith('keep me'));
  assert.ok(result.body.instructions.endsWith('end'));
  assert.match(result.body.instructions, /薯条/, 'the greeting contract must survive the trim');
  assert.ok(result.body.instructions.length < 3_000, 'only the persona head is kept');
  // A body without the marker is passed through by identity.
  const plain = { instructions: 'plain', input: [message('hi')], tools: [] };
  assert.equal(fitNativeInput(plain, 'gpt-6-sol').body, plain);
});
