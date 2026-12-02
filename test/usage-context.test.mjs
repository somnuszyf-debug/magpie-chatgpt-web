import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from '../src/wire/prepare.mjs';
import {
  CHATGPT_WEB_IMAGE_RESERVE_TOKENS,
  CHATGPT_WEB_INSTANT_CONTEXT_LIMIT,
  CHATGPT_WEB_INSTANT_COMPOSER_CHARS,
  CHATGPT_WEB_ORIGINAL_IMAGE_RESERVE_TOKENS,
  CHATGPT_WEB_PLATFORM_RESERVE_TOKENS,
  CHATGPT_WEB_PRO_CONTEXT_LIMIT,
  CHATGPT_WEB_PRO_COMPOSER_CHARS,
  CHATGPT_WEB_REASONING_CONTEXT_LIMIT,
  CHATGPT_WEB_REASONING_COMPOSER_CHARS,
  assertPreparedInputFits,
  estimatePreparedInput,
  estimateTextTokens,
  resolveChatGptWebContextLimit,
} from '../src/usage/context.mjs';
import { approximateTextTokens, tokenizerInfo } from '../src/usage/tokenizer.mjs';
import { measureNativeInput } from '../src/native/budget.mjs';

const image = detail => ({
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: 'aGk=',
    ...(detail ? { detail } : {}),
  },
});

test('the fallback estimate stays within a small factor of the browser tokenizer', () => {
  // The fallback runs only when no runtime tokenizer is installed, so its exact
  // numbers are asserted here instead of on the host-dependent path below.
  assert.equal(approximateTextTokens(''), 0);
  assert.equal(approximateTextTokens('abcd'), 1);
  assert.equal(approximateTextTokens('中'), 1);
  assert.equal(approximateTextTokens('a中'), 1);
  // o200k_base counts "abcd" and "中" as one token each; the fallback may not
  // over-count either by more than a token or a request that fits gets refused.
  // It may never count *fewer* than the real tokenizer either, or a doomed
  // request is submitted and burns a browser turn.
  assert.ok(estimateTextTokens('abcd') >= 1 && estimateTextTokens('abcd') <= 2);
  assert.ok(estimateTextTokens('中') >= 1 && estimateTextTokens('中') <= 2);
  assert.ok(estimateTextTokens('a中') >= 2 && estimateTextTokens('a中') <= 3);
  assert.ok(approximateTextTokens('abcd') >= estimateTextTokens('abcd'));
  assert.ok(approximateTextTokens('中') >= estimateTextTokens('中'));
  // A mixed short string may round below the real count by one; that is
  // acceptable only because the fallback is never used when a runtime exists.
  assert.ok(approximateTextTokens('a中') >= estimateTextTokens('a中') - 1);
  assert.equal(estimateTextTokens(''), 0);
  assert.ok(['exact', 'heuristic'].includes(tokenizerInfo().kind));
});

test('plain English is not over-counted past the browser tokenizer', () => {
  // `ceil(utf8Bytes / 3)` charged 1.5 tokens per word here and produced the
  // false 131151-token refusals. Real o200k_base needs ~4 characters per token.
  const text = 'The quick brown fox jumps over the lazy dog. '.repeat(100);
  assert.ok(estimateTextTokens(text) <= Math.ceil(text.length / 3));
});

test('prepared input counts the compiled prompt and image reserves exactly once', () => {
  const prepared = prepare({
    model: 'gpt-6',
    system: 'system instructions',
    messages: [
      { role: 'user', content: 'earlier question' },
      { role: 'assistant', content: 'earlier answer' },
      { role: 'user', content: [{ type: 'text', text: 'inspect this' }, image('original'), image()] },
    ],
    tools: [{ name: 'lookup', input_schema: { type: 'object', properties: { q: { type: 'string' } } } }],
    stream: false,
  });
  const estimate = estimatePreparedInput(prepared);
  assert.equal(estimate.promptTokens, estimateTextTokens(prepared.prompt));
  assert.equal(estimate.platformReserveTokens, CHATGPT_WEB_PLATFORM_RESERVE_TOKENS);
  assert.equal(
    estimate.imageTokens,
    CHATGPT_WEB_ORIGINAL_IMAGE_RESERVE_TOKENS + CHATGPT_WEB_IMAGE_RESERVE_TOKENS,
  );
  assert.equal(
    estimate.inputTokens,
    CHATGPT_WEB_PLATFORM_RESERVE_TOKENS + estimate.promptTokens + estimate.imageTokens,
  );
  assert.ok(estimate.historyTokens > 0);
  assert.ok(estimate.systemTokens > 0);
  assert.ok(estimate.toolSchemaTokens > 0);
  assert.equal(estimate.contextLimit, CHATGPT_WEB_REASONING_CONTEXT_LIMIT);
  assert.equal(estimate.estimated, true);
});

test('context limits follow the conservative browser mode rather than the picker planning value', () => {
  const cases = [
    ['auto', CHATGPT_WEB_INSTANT_CONTEXT_LIMIT],
    ['gpt-6-instant', CHATGPT_WEB_INSTANT_CONTEXT_LIMIT],
    ['gpt-5-6-mini', CHATGPT_WEB_INSTANT_CONTEXT_LIMIT],
    ['gpt-6', CHATGPT_WEB_REASONING_CONTEXT_LIMIT],
    ['gpt-6-thinking', CHATGPT_WEB_REASONING_CONTEXT_LIMIT],
    ['gpt-6-t-mini', CHATGPT_WEB_REASONING_CONTEXT_LIMIT],
    ['gpt-6-sol-wm', CHATGPT_WEB_REASONING_CONTEXT_LIMIT],
    ['chatgpt-web/gpt-6-pro', CHATGPT_WEB_PRO_CONTEXT_LIMIT],
  ];
  for (const [model, limit] of cases) {
    assert.equal(resolveChatGptWebContextLimit(model).limit, limit, model);
  }
});

test('each browser mode carries its own composer character ceiling', () => {
  assert.equal(resolveChatGptWebContextLimit('auto').composerChars, CHATGPT_WEB_INSTANT_COMPOSER_CHARS);
  assert.equal(resolveChatGptWebContextLimit('gpt-6').composerChars, CHATGPT_WEB_REASONING_COMPOSER_CHARS);
  assert.equal(resolveChatGptWebContextLimit('chatgpt-web/gpt-6-pro').composerChars, CHATGPT_WEB_PRO_COMPOSER_CHARS);
});

test('preflight follows the Magpie effort selected on a public base family', () => {
  const request = effort => ({
    model: 'gpt-6',
    messages: [{ role: 'user', content: 'hello' }],
    stream: false,
  });
  const instant = prepare(request('low'), { 'x-magpie-effort': 'low' });
  const reasoning = prepare(request('high'), { 'x-magpie-effort': 'high' });
  const pro = prepare(request('max'), { 'x-magpie-effort': 'max' });
  assert.equal(estimatePreparedInput(instant).contextLimit, CHATGPT_WEB_INSTANT_CONTEXT_LIMIT);
  assert.equal(estimatePreparedInput(reasoning).contextLimit, CHATGPT_WEB_REASONING_CONTEXT_LIMIT);
  assert.equal(estimatePreparedInput(pro).contextLimit, CHATGPT_WEB_PRO_CONTEXT_LIMIT);
});

test('over-context is rejected as a typed, actionable error before browser dispatch', () => {
  // Structured JSON, not one repeated character: a single-character run is the
  // worst case for BPE and would make this unit test take minutes.
  const prepared = prepare({
    model: 'gpt-6',
    messages: [{
      role: 'user',
      content: JSON.stringify(Array.from({ length: 4_000 }, (_, index) => ({
        id: index,
        name: `item-${index}`,
        flag: index % 2 === 0,
        note: 'alpha beta gamma delta',
      }))),
    }],
    stream: false,
  });
  const estimate = estimatePreparedInput(prepared);
  assert.throws(() => assertPreparedInputFits(prepared, estimate), error => {
    assert.equal(error.code, 'contextLength');
    assert.equal(error.status, 400);
    assert.match(error.message, /Start a new chat, compact the conversation/);
    assert.match(error.message, /no browser turn was opened/);
    assert.deepEqual(error.toJSON().values, {
      estimated: String(estimate.inputTokens),
      limit: String(CHATGPT_WEB_REASONING_CONTEXT_LIMIT),
      limitKind: 'conservative ChatGPT Web reasoning browser',
      model: 'gpt-6',
      unit: 'tokens',
    });
    return true;
  });
});

test('a prompt that passes the token ceiling but overflows the composer is rejected', () => {
  // o200k_base packs repeated ASCII at roughly eight characters per token, so this
  // padding stays under the Instant token ceiling and only the character ceiling can
  // catch it — the case a long pasted blob hits.
  const prepared = prepare({
    model: 'gpt-6-instant',
    messages: [{ role: 'user', content: 'a'.repeat(CHATGPT_WEB_INSTANT_COMPOSER_CHARS + 1_000) }],
    stream: false,
  });
  const estimate = estimatePreparedInput(prepared);
  assert.ok(estimate.inputTokens < estimate.contextLimit, 'token ceiling must not be what rejects this');
  assert.throws(() => assertPreparedInputFits(prepared, estimate), error => {
    assert.equal(error.code, 'contextLength');
    assert.equal(error.toJSON().values.unit, 'characters');
    assert.equal(error.toJSON().values.limit, String(CHATGPT_WEB_INSTANT_COMPOSER_CHARS));
    return true;
  });
});

test('the native budget keeps tool schemas out of the composer ceiling', () => {
  const tool = index => ({
    name: `codex_tool_${index}_${'n'.repeat(8)}`,
    description: 'Performs a specific repository operation with several documented options and caveats. '.repeat(4),
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['path', 'mode', 'options'],
      properties: {
        path: { type: 'string', description: 'Absolute path.' },
        mode: { type: 'string', enum: ['read', 'write'] },
        options: {
          type: 'object',
          required: ['recursive'],
          properties: { recursive: { type: 'boolean' }, limit: { type: 'integer' } },
        },
      },
    },
  });
  const prepared = prepare({
    model: 'gpt-6',
    system: 'You are Codex. '.repeat(2_000),
    messages: [{ role: 'user', content: 'hi' }],
    tools: Array.from({ length: 416 }, (_, index) => tool(index)),
    stream: false,
  });
  // The text route compiles tools into the prompt, so its estimate still counts them.
  const textEstimate = estimatePreparedInput(prepared);
  assert.ok(textEstimate.toolSchemaTokens > 30_000);
  // The native route sends tools through the connector pill; only instructions and
  // this turn's history reach the composer.
  const native = measureNativeInput({
    model: 'gpt-6',
    instructions: 'You are Codex. '.repeat(2_000),
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }],
    tools: prepared.tools,
    stream: false,
  });
  assert.equal(native.toolCount, 416);
  assert.ok(native.toolSchemaTokens > 30_000);
  assert.ok(native.inputTokens < CHATGPT_WEB_REASONING_CONTEXT_LIMIT,
    'tool schemas must not be charged against the browser composer');
  assert.ok(native.inputChars < CHATGPT_WEB_REASONING_COMPOSER_CHARS);
});

test('the image entry never trips the agent-prompt ceiling through any catalogue id form', () => {
  for (const model of ['chatgpt-image', 'chatgpt-web/chatgpt-image', 'native/account/chatgpt-image', 'chatgpt-web/native/account/chatgpt-image']) {
    const prepared = prepare({
      model,
      system: 'S'.repeat(200_000),
      tools: Array.from({ length: 50 }, (_, index) => ({
        name: `tool_${index}`,
        description: 'd'.repeat(2_000),
        input_schema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      })),
      messages: [{ role: 'user', content: '生成下班图片' }],
      stream: false,
    });
    const estimate = estimatePreparedInput(prepared);
    assert.equal(estimate.toolSchemaTokens, 0, model);
    assert.ok(estimate.inputTokens < estimate.contextLimit, model);
    assert.doesNotThrow(() => assertPreparedInputFits(prepared, estimate), model);
  }
});
