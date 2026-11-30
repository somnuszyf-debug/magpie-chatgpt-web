// Token counting for the browser preflight.
//
// The old estimator charged `ceil(utf8Bytes / 3)`, which over-counts English by
// 1.4-1.5x against the tokenizer the browser actually uses. That error turned
// requests that fit comfortably into "131151 tokens" refusals. The native
// runtime we already download ships `tiktoken` with the exact `o200k_base`
// encoding, so prefer it and keep the heuristic only as a fallback for hosts
// that have never installed the runtime.
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENCODING = 'o200k_base';
// Long runs of one character make the BPE encoder quadratic; the browser chunks
// its own text for the same reason. Chunking also caps per-call latency at a
// few hundred milliseconds for a 1.6 MB tool catalogue.
const CHUNK_CHARS = 2_000;
// Cache by total characters rather than entries: native bodies reach 1.6 MB and
// a 32-entry cache of those would hold tens of megabytes.
const CACHE_CHARS = 256_000;
const CACHE_ENTRY_CHARS = 200_000;

let encoder;
const cache = new Map();
let cacheChars = 0;

function nativeRoot() {
  return resolve(homedir(), '.config/magpie/chatgpt-web-native');
}

function candidateDirectories() {
  // `import.meta.dirname` only exists on Node 20.11+; the package supports 20.0.
  const here = fileURLToPath(new URL('.', import.meta.url));
  const directories = [resolve(here, '../../node_modules/tiktoken')];
  const root = nativeRoot();
  try {
    const runtimes = readdirSync(root)
      .filter(name => /^runtime-\d/.test(name))
      .sort()
      .reverse();
    for (const name of runtimes) directories.push(join(root, name, 'payload/app/node_modules/tiktoken'));
  } catch {
    // No runtime installed yet: the fallback estimator covers this host.
  }
  return directories;
}

function load() {
  const require = createRequire(import.meta.url);
  try {
    const encoding = require('tiktoken').get_encoding(ENCODING);
    return { encoding: ENCODING, count: chunked(encoding) };
  } catch {
    // Not installed as a direct dependency; fall through to the runtime copy.
  }
  for (const directory of candidateDirectories()) {
    if (!existsSync(join(directory, 'tiktoken.cjs'))) continue;
    try {
      const encoding = require(directory).get_encoding(ENCODING);
      return { encoding: ENCODING, count: chunked(encoding) };
    } catch {
      // A half-extracted runtime is not a reason to refuse a turn.
    }
  }
  return null;
}

function chunked(encoding) {
  return text => {
    if (text.length <= CHUNK_CHARS) return encoding.encode(text).length;
    let total = 0;
    for (let at = 0; at < text.length; at += CHUNK_CHARS) {
      total += encoding.encode(text.slice(at, at + CHUNK_CHARS)).length;
    }
    return total;
  };
}

function activeEncoder() {
  if (encoder === undefined) encoder = load();
  return encoder;
}

/**
 * Calibrated fallback used when no real tokenizer is reachable. Measured against
 * `o200k_base`: English prose is ~4 characters per token, CJK is ~0.7 tokens per
 * character, and other non-ASCII script is roughly one token per character.
 */
export function approximateTextTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  let ascii = 0;
  let cjk = 0;
  let other = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0x7f) ascii += 1;
    else if (
      (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xff00 && codePoint <= 0xffef) ||
      (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
      (codePoint >= 0x20000 && codePoint <= 0x2fa1f)
    ) cjk += 1;
    else other += 1;
  }
  // `o200k_base` averages ~4 characters per token on English and roughly one
  // token per CJK character. Ceil at the byte level so a short ASCII string is
  // never counted as a fraction of a token.
  return Math.ceil(ascii / 4 + cjk * 0.75 + other);
}

/**
 * Token count for a browser preflight. Uses the runtime's real `o200k_base`
 * encoder when it is installed, so a request is refused only when the browser
 * itself would refuse it.
 */
export function estimateTextTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const encoderNow = activeEncoder();
  if (!encoderNow) return approximateTextTokens(text);
  if (text.length > CACHE_ENTRY_CHARS) return encoderNow.count(text);
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const count = encoderNow.count(text);
  while (cache.size && cacheChars + text.length > CACHE_CHARS) {
    const oldest = cache.keys().next().value;
    cacheChars -= oldest.length;
    cache.delete(oldest);
  }
  cache.set(text, count);
  cacheChars += text.length;
  return count;
}

/** Diagnostics only: which counter the preflight is using on this host. */
export function tokenizerInfo() {
  const encoderNow = activeEncoder();
  return encoderNow
    ? { kind: 'exact', encoding: encoderNow.encoding }
    : { kind: 'heuristic', encoding: null };
}
