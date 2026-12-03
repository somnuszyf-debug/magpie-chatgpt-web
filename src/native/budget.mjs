// Native browser submissions are sent verbatim: unlike the text path there is no
// compaction ladder in front of the reference adapter. A Codex turn carries 400+
// tool definitions (~1.6 MB of schema text), and the measured browser boundary
// sits between 229 KB (passes) and 267 KB (fails after 90-100 s with a 502), so
// the native route needs the same preflight the text route already had.
//
// The binding limit is tokens, not characters: measured 45,149 pass / 45,422 fail.
// Tool schemas never enter the composer (they travel through the connector pill),
// so they are diagnostics here, not budget.
import { BackendError } from '../../backend/guard.mjs';
import { compactResponsesTools } from '../tool-emulation.mjs';
import { nativeContextToolEnabled } from './context-tool.mjs';
import {
  CHATGPT_WEB_INSTANT_CONTEXT_LIMIT,
  CHATGPT_WEB_INSTANT_MODEL_LIMIT,
  CHATGPT_WEB_PRO_CONTEXT_LIMIT,
  CHATGPT_WEB_PRO_MODEL_LIMIT,
  CHATGPT_WEB_REASONING_CONTEXT_LIMIT,
  CHATGPT_WEB_REASONING_MODEL_LIMIT,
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
const LIBRARY_BLOCK = /<!--\s*magpie:begin\b[\s\S]*?<!--\s*magpie:end\s*-->/gi;
const LIBRARY_BLOCK_OPEN = /<!--\s*magpie:begin\b/i;
// Codex packs the workspace AGENTS.md into the turn. The connector already
// carries the home instructions, and the workspace copy is discoverable through
// open_workspace/read, so the whole envelope is dropped from the browser
// composer instead of travelling beside the operator's own message.
const AGENTS_ENVELOPE = /# AGENTS\.md instructions for[^\n]*\n[\s\S]*?<\/INSTRUCTIONS>/i;
const AGENTS_ENVELOPE_OPEN = /# AGENTS\.md instructions for[^\n]*\n/i;
// Codex also ships the turn's environment block as part of the same user
// message. It is host metadata (cwd, shell, sandbox), not something the
// operator typed, so it must not sit in the browser composer either.
const ENVIRONMENT_BLOCK = /<environment_context>[\s\S]*?<\/environment_context>/gi;
const ENVIRONMENT_OPEN = /<environment_context\b/i;

function trimLibraryText(text) {
  if (typeof text !== 'string') return text;
  const carriesEnvelope = text.includes('# AGENTS.md instructions');
  const carriesEnvironment = text.includes('<environment_context');
  if (!text.includes('magpie:begin') && !carriesEnvelope && !carriesEnvironment) return text;
  let next = text;
  // A normal turn carries the complete envelope; drop it in one piece so the
  // operator's text before it and anything after it survive.
  const envelope = AGENTS_ENVELOPE.exec(next);
  if (envelope) {
    next = next.slice(0, envelope.index) + next.slice(envelope.index + envelope[0].length);
  } else {
    // Codex can clip a large AGENTS.md before the closing tag arrives. Drop the
    // header and everything it owns, stopping at the environment block or the
    // end of the message.
    const header = AGENTS_ENVELOPE_OPEN.exec(next);
    if (header) {
      const environment = /<environment_context>/i.exec(next.slice(header.index));
      const end = environment ? header.index + environment.index : next.length;
      next = next.slice(0, header.index) + next.slice(end);
    }
  }
  next = next.replace(ENVIRONMENT_BLOCK, '');
  const openEnvironment = ENVIRONMENT_OPEN.exec(next);
  if (openEnvironment) next = next.slice(0, openEnvironment.index);
  const closed = next.replace(LIBRARY_BLOCK, '');
  if (closed !== next) {
    next = closed;
  } else {
    const open = LIBRARY_BLOCK_OPEN.exec(next);
    if (open) next = next.slice(0, open.index);
  }
  // The browser's composer reader trims leading whitespace, so a removed block
  // must not leave that seam as the new first character of the turn.
  return next === text ? text : next.trim();
}

function trimLibraryDeep(value) {
  if (typeof value === 'string') return trimLibraryText(value);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map(item => {
      const trimmed = trimLibraryDeep(item);
      if (trimmed !== item) changed = true;
      return trimmed;
    });
    return changed ? next : value;
  }
  if (value && typeof value === 'object') {
    let next;
    for (const [key, child] of Object.entries(value)) {
      const trimmed = trimLibraryDeep(child);
      if (trimmed === child) continue;
      next ??= { ...value };
      next[key] = trimmed;
    }
    return next ?? value;
  }
  return value;
}

export function trimLibraryInstructions(body) {
  return trimLibraryDeep(body);
}

export function nativeContextLimit(slug) {
  const value = typeof slug === 'string' ? slug : '';
  if (value.endsWith('-pro')) return { limit: CHATGPT_WEB_PRO_CONTEXT_LIMIT, modelLimit: CHATGPT_WEB_PRO_MODEL_LIMIT, kind: 'conservative ChatGPT Web Pro browser', composerChars: CHATGPT_WEB_REASONING_COMPOSER_CHARS };
  if (value.endsWith('-instant')) return { limit: CHATGPT_WEB_INSTANT_CONTEXT_LIMIT, modelLimit: CHATGPT_WEB_INSTANT_MODEL_LIMIT, kind: 'conservative ChatGPT Web Instant browser', composerChars: CHATGPT_WEB_INSTANT_COMPOSER_CHARS };
  return { limit: CHATGPT_WEB_REASONING_CONTEXT_LIMIT, modelLimit: CHATGPT_WEB_REASONING_MODEL_LIMIT, kind: 'conservative ChatGPT Web reasoning browser', composerChars: CHATGPT_WEB_REASONING_COMPOSER_CHARS };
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

// The context-tool route puts only the user's own text into the composer; the
// system prompt and history travel through `read`. That text is still bound by
// the measured ~45K composer window, so it needs its own measurement instead of
// riding the (larger) model-window budget.
export function lastUserText(input) {
  for (let index = (Array.isArray(input) ? input.length : 0) - 1; index >= 0; index -= 1) {
    const message = input[index];
    if (!message || message.role !== 'user' || message.origin === 'codex_skill') continue;
    const content = message.content;
    if (typeof content === 'string' && content.trim()) return content;
    if (Array.isArray(content)) {
      const text = content
        .filter(part => part && part.type === 'input_text' && typeof part.text === 'string')
        .map(part => part.text).join('\n');
      if (text.trim()) return text;
    }
  }
  return '';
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
  const composerText = lastUserText(input);
  // Conversation history is a retained thread on the page, so only the
  // instruction and this turn occupy the composer. Tool schemas never reach it:
  // the page attaches them through the connector pill instead.
  const inputChars = instructions.length + measured.chars;
  return {
    inputTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS + instructionsTokens + measured.tokens + imageTokens,
    // Instructions are always compiled into the browser message. Conversation
    // history is not: a retained conversation hands the new turn to the page
    // that already owns the history, so counting it here would refuse turns the
    // browser can carry.
    fixedTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS + instructionsTokens + imageTokens,
    instructionsTokens,
    conversationTokens: measured.tokens,
    composerChars: composerText.length,
    composerTokens: estimateTextTokens(composerText),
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
  // With the context tool the composer only carries one short instruction: the
  // system prompt and history travel as tool output. The binding limit is then
  // the model window instead of the ~45K composer ceiling.
  const contextTool = nativeContextToolEnabled();
  const ceiling = contextTool
    ? Math.floor((context.modelLimit ?? context.limit) * 0.95)
    : Math.floor(context.limit * NATIVE_INPUT_BUDGET_RATIO);
  const charCeiling = contextTool ? Number.POSITIVE_INFINITY
    : Math.floor(context.composerChars * NATIVE_INPUT_BUDGET_RATIO);
  const composerTokenCeiling = Math.floor(context.limit * NATIVE_INPUT_BUDGET_RATIO);
  // inputTokens is what actually lands in the composer: platform reserve, instructions,
  // this turn's history and images. Checking fixedTokens alone ignored the history the
  // native route embeds verbatim, so oversized turns reached the page and only failed
  // there 5-7 s later.
  const fits = estimate => contextTool
    ? estimate.inputTokens <= ceiling && estimate.composerTokens <= composerTokenCeiling
    : estimate.inputTokens <= ceiling && estimate.inputChars <= charCeiling;
  let current = trimLibraryInstructions(body);
  const libraryTrimmed = current !== body;
  let estimate = measureNativeInput(current);
  let level = 0;
  for (const candidate of COMPACTION_LEVELS) {
    if (fits(estimate)) break;
    if (!Array.isArray(current.tools) || !current.tools.length) break;
    current = withCompactedTools(current, candidate);
    estimate = measureNativeInput(current);
    level = candidate;
  }
  const result = {
    body: current,
    estimate: { ...estimate, contextLimit: context.limit, contextLimitKind: context.kind,
      modelLimit: context.modelLimit ?? context.limit, ceiling, composerCharLimit: context.composerChars,
      charCeiling, toolCompaction: level,
      libraryInstructionsOmitted: libraryTrimmed, contextTool, composerTokenCeiling },
  };
  if (fits(estimate) || !reject) return result;
  const overChars = !contextTool && estimate.inputChars > charCeiling;
  const overComposer = contextTool && estimate.composerTokens > composerTokenCeiling;
  const error = new BackendError('contextLength', {
    values: {
      estimated: overChars ? estimate.inputChars : overComposer ? estimate.composerTokens : estimate.inputTokens,
      limit: overChars ? context.composerChars
        : overComposer ? composerTokenCeiling
        : contextTool ? (context.modelLimit ?? context.limit) : context.limit,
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
    composerTokens: estimate.composerTokens,
    composerTokenCeiling,
    imageTokens: estimate.imageTokens,
    platformReserveTokens: estimate.platformReserveTokens,
    contextLimit: context.limit,
    toolCompaction: level,
    toolCount: estimate.toolCount,
    libraryInstructionsOmitted: libraryTrimmed,
    contextTool,
    route: 'native',
  };
  throw error;
}
