import { BackendError } from '../../backend/guard.mjs';
import { IMAGE_MODEL } from '../../backend/site-adapter/images.mjs';
import {
  selectionPlans,
  wireModels,
  workSelectionPlans,
} from '../../backend/site-adapter/compatibility.mjs';
import { estimateTextTokens } from './tokenizer.mjs';

// These ceilings include the hidden product reserve below. They follow the measured browser
// boundaries used by the reference adapter, with unknown/automatic modes kept on the smallest
// documented boundary so a preflight cannot turn an optimistic estimate into a doomed submission.
//
// Measured 2026-11-30 against the live non-Pro composer with mixed-density payloads:
// 45,149 o200k tokens passed and 45,422 failed, independent of character count
// (164,914 characters passed while 69,939 characters failed). The old 90,000 ceiling was
// copied from a Pro account, so doomed turns reached the page and only failed 5-7 s later.
export const CHATGPT_WEB_INSTANT_CONTEXT_LIMIT = 41_000;
export const CHATGPT_WEB_REASONING_CONTEXT_LIMIT = 45_000;
export const CHATGPT_WEB_PRO_CONTEXT_LIMIT = 111_001;
export const CHATGPT_WEB_PLATFORM_RESERVE_TOKENS = 8_192;
export const CHATGPT_WEB_IMAGE_RESERVE_TOKENS = 4_096;
export const CHATGPT_WEB_ORIGINAL_IMAGE_RESERVE_TOKENS = 8_192;
// The browser also refuses a turn whose composer text exceeds a character
// ceiling that is independent of the token window: a tool catalogue can pass
// the 90K token check and still be refused because its JSON is too long.
export const CHATGPT_WEB_INSTANT_COMPOSER_CHARS = 211_256;
export const CHATGPT_WEB_REASONING_COMPOSER_CHARS = 500_000;
export const CHATGPT_WEB_PRO_COMPOSER_CHARS = 500_000;
export const CHATGPT_WEB_PRO_MAX_COMPOSER_CHARS = 1_635_000;
// The composer ceiling above is a transport limit. When the native route carries
// the prompt as a tool result (MAGPIE_CONTEXT_TOOL), that limit no longer applies
// and only the model window binds. These are the same windows the runtime budget
// table used before the composer boundary was measured on the live account.
export const CHATGPT_WEB_INSTANT_MODEL_LIMIT = 41_000;
export const CHATGPT_WEB_REASONING_MODEL_LIMIT = 90_000;
export const CHATGPT_WEB_PRO_MODEL_LIMIT = 111_001;

// Re-exported so callers keep one import site for token accounting.
export { estimateTextTokens };

function requestModelSlug(model) {
  const raw = typeof model === 'string' ? model : '';
  const value = raw.startsWith('chatgpt-web/') ? raw.slice('chatgpt-web/'.length) : raw;
  const native = /^native\/[A-Za-z0-9_-]{1,64}\/(.+)$/.exec(value);
  return native ? native[1] : value;
}

export function resolveChatGptWebContextLimit(model) {
  const originalSlug = requestModelSlug(model);
  const bridgedSlug = wireModels[originalSlug]?.uiModel ?? originalSlug;
  const plan = selectionPlans[bridgedSlug];
  if (plan?.effort === 'Pro') {
    return {
      limit: CHATGPT_WEB_PRO_CONTEXT_LIMIT,
      kind: 'ChatGPT Pro model browser',
      composerChars: CHATGPT_WEB_PRO_COMPOSER_CHARS,
    };
  }
  if (plan?.effort === 'Instant') {
    return {
      limit: CHATGPT_WEB_INSTANT_CONTEXT_LIMIT,
      kind: 'conservative ChatGPT Web Instant browser',
      composerChars: CHATGPT_WEB_INSTANT_COMPOSER_CHARS,
    };
  }
  if (plan || Object.hasOwn(workSelectionPlans, originalSlug)) {
    return {
      limit: CHATGPT_WEB_REASONING_CONTEXT_LIMIT,
      kind: Object.hasOwn(workSelectionPlans, originalSlug)
        ? 'conservative ChatGPT Web Work browser'
        : 'conservative ChatGPT Web reasoning browser',
      composerChars: CHATGPT_WEB_REASONING_COMPOSER_CHARS,
    };
  }
  return {
    limit: CHATGPT_WEB_INSTANT_CONTEXT_LIMIT,
    kind: 'conservative ChatGPT Web page-default browser',
    composerChars: CHATGPT_WEB_INSTANT_COMPOSER_CHARS,
  };
}

export function estimatePreparedInput(prepared) {
  const prompt = typeof prepared?.prompt === 'string' ? prepared.prompt : '';
  const history = Array.isArray(prepared?.history) ? prepared.history : [];
  const tools = Array.isArray(prepared?.tools) ? prepared.tools : [];
  const images = Array.isArray(prepared?.images) ? prepared.images : [];
  const promptTokens = estimateTextTokens(prompt);
  const imageTokens = images.reduce((total, image) => total + (
    image?.detail === 'original'
      ? CHATGPT_WEB_ORIGINAL_IMAGE_RESERVE_TOKENS
      : CHATGPT_WEB_IMAGE_RESERVE_TOKENS
  ), 0);
  const historyTokens = history.reduce((total, message) => total + estimateTextTokens(message?.content), 0);
  const systemTokens = estimateTextTokens(prepared?.system);
  const toolSchemaTokens = tools.length ? estimateTextTokens(JSON.stringify(tools)) : 0;
  // Magpie selects efforts through x-magpie-effort on the base model. Use the resolved
  // browser selection for preflight so Instant cannot inherit the base reasoning ceiling.
  const context = resolveChatGptWebContextLimit(prepared?.selectionModel ?? prepared?.model);
  return {
    inputTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS + promptTokens + imageTokens,
    promptTokens,
    historyTokens,
    systemTokens,
    toolSchemaTokens,
    imageTokens,
    platformReserveTokens: CHATGPT_WEB_PLATFORM_RESERVE_TOKENS,
    contextLimit: context.limit,
    contextLimitKind: context.kind,
    // The composer ceiling is a character count, not a token count.
    promptChars: prompt.length,
    composerCharLimit: context.composerChars,
    estimated: true,
  };
}

// `promptTokens` is the prepared browser text and already contains system, history and tool
// schemas. The component counts are diagnostics and must not be added to it again.
export function assertPreparedInputFits(prepared, estimate = estimatePreparedInput(prepared)) {
  // The image route rebuilds its prompt from the last user sentence and carries
  // no tool catalogue, so a host-sized agent request must never be rejected on
  // the image entry. Every other route keeps the dynamic ceiling.
  if (requestModelSlug(prepared?.model) === IMAGE_MODEL && (prepared?.tools?.length ?? 0) === 0) return estimate;
  if (estimate.inputTokens < estimate.contextLimit &&
      !(estimate.composerCharLimit && estimate.promptChars >= estimate.composerCharLimit)) return estimate;
  const overChars = estimate.composerCharLimit && estimate.promptChars >= estimate.composerCharLimit;
  const error = new BackendError('contextLength', {
    values: {
      estimated: overChars ? estimate.promptChars : estimate.inputTokens,
      limit: overChars ? estimate.composerCharLimit : estimate.contextLimit,
      limitKind: estimate.contextLimitKind,
      model: typeof prepared?.model === 'string' ? prepared.model : 'unknown',
      unit: overChars ? 'characters' : 'tokens',
    },
  });
  // Counts only: the preflight log must never carry prompt, schema or tool text.
  error.usage = {
    inputTokens: estimate.inputTokens,
    promptChars: estimate.promptChars,
    composerCharLimit: estimate.composerCharLimit,
    promptTokens: estimate.promptTokens,
    systemTokens: estimate.systemTokens,
    historyTokens: estimate.historyTokens,
    toolSchemaTokens: estimate.toolSchemaTokens,
    imageTokens: estimate.imageTokens,
    platformReserveTokens: estimate.platformReserveTokens,
    contextLimit: estimate.contextLimit,
    toolCompaction: prepared?.toolCompaction?.level ?? 0,
    toolCount: prepared?.tools?.length ?? 0,
  };
  throw error;
}
