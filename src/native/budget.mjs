// Native browser submissions are sent verbatim: unlike the text path there is no
// compaction ladder in front of the reference adapter. A Codex turn carries 400+
// tool definitions (~1.6 MB of schema text), and the measured browser boundary
// sits between 229 KB (passes) and 267 KB (fails after 90-100 s with a 502), so
// the native route needs the same preflight the text route already had.
import { BackendError } from '../../backend/guard.mjs';
import { compactResponsesTools } from '../tool-emulation.mjs';
import {
  CHATGPT_WEB_INSTANT_CONTEXT_LIMIT,
  CHATGPT_WEB_PRO_CONTEXT_LIMIT,
  CHATGPT_WEB_REASONING_CONTEXT_LIMIT,
  CHATGPT_WEB_PLATFORM_RESERVE_TOKENS,
  CHATGPT_WEB_IMAGE_RESERVE_TOKENS,
  CHATGPT_WEB_INSTANT_COMPOSER_CHARS,
  CHATGPT_WEB_REASONING_COMPOSER_CHARS,
  estimateTextTokens,
} from '../usage/context.mjs';

// The local estimator approximates the browser tokenizer to within a few percent
// on JSON-heavy payloads; the margin keeps a pass from landing on the boundary.
export const NATIVE_INPUT_BUDGET_RATIO = 0.9;
const COMPACTION_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

export function nativeContextLimit(slug) {
  const value = typeof slug === 'string' ? slug : '';
  if (value.endsWith('-pro')) return { limit: CHATGPT_WEB_PRO_CONTEXT_LIMIT, kind: 'conservative ChatGPT Web Pro browser', composerChars: CHATGPT_WEB_REASONING_COMPOSER_CHARS };
  if (value.endsWith('-instant')) return { limit: CHATGPT_WEB_INSTANT_CONTEXT_LIMIT, kind: 'conservative ChatGPT Web Instant browser', composerChars: CHATGPT_WEB_INSTANT_COMPOSER_CHARS };
  return { limit: CHATGPT_WEB_REASONING_CONTEXT_LIMIT, kind: 'conservative ChatGPT Web reasoning browser', composerChars: CHATGPT_WEB_REASONING_COMPOSER_CHARS };
}

// Inline images dominate any text estimate, so substitute a marker and charge the
// documented per-image reserve instead. Only the measurement copy is rewritten.
function measureInput(input) {
  let images = 0;
  const json = JSON.stringify(input, (key, value) => {
    if (typeof value === 'string' && value.length > 2048 && value.startsWith('data:image/')) {
      images++;
      return '[Image]';
    }
    return value;
  });
  return { tokens: estimateTextTokens(json ?? ''), chars: (json ?? '').length, images };
}

export function measureNativeInput(body) {
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  const input = Array.isArray(body?.input) ? body.input : [];
  const instructions = typeof body?.instructions === 'string' ? body.instructions : '';
  const instructionsTokens = estimateTextTokens(instructions);
  const measured = measureInput(input);
  const toolSchema = tools.length ? JSON.stringify(tools) : '';
  const toolSchemaTokens = tools.length ? estimateTextTokens(toolSchema) : 0;
  const imageTokens = measured.images * CHATGPT_WEB_IMAGE_RESERVE_TOKENS;
  // Conversation history is a retained thread on the page, so only the
  // instruction, this turn and the tool catalogue occupy the composer.
  const inputChars = instructions.length + measured.chars + toolSchema.length;
  return {
    inputTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS + instructionsTokens + measured.tokens + toolSchemaTokens + imageTokens,
    // Instructions and the tool catalogue are always compiled into the browser
    // message. Conversation history is not: a retained conversation hands the
    // new turn to the page that already owns the history, so counting it here
    // would refuse turns the browser can carry.
    fixedTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS + instructionsTokens + toolSchemaTokens + imageTokens,
    instructionsTokens,
    conversationTokens: measured.tokens,
    toolSchemaTokens,
    // The browser composer is also bounded by characters, and a 400+ tool
    // catalogue can pass the token ceiling while its JSON is still too long.
    inputChars,
    imageTokens,
    platformReserveTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS,
    toolCount: tools.length,
    imageCount: measured.images,
  };
}

function withCompactedTools(body, level) {
  const tools = Array.isArray(body.tools) ? compactResponsesTools(body.tools, level) : body.tools;
  const input = Array.isArray(body.input) ? body.input.map(item => (
    Array.isArray(item?.tools) ? { ...item, tools: compactResponsesTools(item.tools, level) } : item
  )) : body.input;
  return { ...body, ...(tools === undefined ? {} : { tools }), ...(input === undefined ? {} : { input }) };
}

// Never removes history, tool names or required argument keys: the host still
// validates each returned argument against the complete original schema.
export function fitNativeInput(body, slug, { reject = true } = {}) {
  const context = nativeContextLimit(slug);
  const ceiling = Math.floor(context.limit * NATIVE_INPUT_BUDGET_RATIO);
  const charCeiling = Math.floor(context.composerChars * NATIVE_INPUT_BUDGET_RATIO);
  const fits = estimate => estimate.fixedTokens <= ceiling && estimate.inputChars <= charCeiling;
  let estimate = measureNativeInput(body);
  let current = body;
  let level = 0;
  for (const candidate of COMPACTION_LEVELS) {
    if (fits(estimate)) break;
    if (!Array.isArray(body.tools) || !body.tools.length) break;
    current = withCompactedTools(body, candidate);
    estimate = measureNativeInput(current);
    level = candidate;
  }
  const result = {
    body: current,
    estimate: { ...estimate, contextLimit: context.limit, contextLimitKind: context.kind,
      ceiling, composerCharLimit: context.composerChars, charCeiling, toolCompaction: level },
  };
  if (fits(estimate) || !reject) return result;
  const overChars = estimate.inputChars > charCeiling;
  const error = new BackendError('contextLength', {
    values: {
      estimated: overChars ? estimate.inputChars : estimate.inputTokens,
      limit: overChars ? context.composerChars : context.limit,
      limitKind: context.kind,
      model: typeof body?.model === 'string' ? body.model : 'unknown',
      unit: overChars ? 'characters' : 'tokens',
    },
  });
  // Counts only: never record prompt, schema or tool text.
  error.usage = {
    inputTokens: estimate.inputTokens,
    inputChars: estimate.inputChars,
    composerCharLimit: context.composerChars,
    promptTokens: estimate.conversationTokens,
    systemTokens: estimate.instructionsTokens,
    historyTokens: 0,
    toolSchemaTokens: estimate.toolSchemaTokens,
    imageTokens: estimate.imageTokens,
    platformReserveTokens: estimate.platformReserveTokens,
    contextLimit: context.limit,
    toolCompaction: level,
    toolCount: estimate.toolCount,
    route: 'native',
  };
  throw error;
}
