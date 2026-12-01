// MCP manifest identity.
//
// ChatGPT snapshots a connector's tool list and `mcp_server_instructions` when
// the connector is created. There is no endpoint that refreshes that snapshot:
// PATCH returns 405 and /sync and /refresh return 404. A connector that outlives
// a plugin update therefore keeps answering with the tools and the persona it
// was created with, which is exactly the "no Codex persona" symptom.
//
// The fix is to fingerprint everything the snapshot contains and rebuild the
// connector when the fingerprint moves. `NATIVE_MANIFEST_VERSION` must be bumped
// whenever a tool name, a tool schema or a tool description changes; the
// instructions are hashed directly, so editing ~/.codex/AGENTS.md alone is
// enough to trigger a rebuild.
import { createHash } from 'node:crypto';

export const NATIVE_MANIFEST_VERSION = 2;

export const NATIVE_TOOLS = Object.freeze([
  'codex_exec', 'codex_write_stdin', 'codex_apply_patch', 'codex_view_image',
  'codex_tool_inventory', 'codex_tool_call', 'open_workspace', 'read',
]);

export const NATIVE_GLOBAL_HEADER =
  'Global Codex home instructions from ~/.codex/AGENTS.md. They define your persona, tone, language and greeting contract; follow them exactly.\n';

export const NATIVE_GLOBAL_INSTRUCTIONS_SOURCE =
  'function magpieGlobalInstructions(){try{'
  + 'if(typeof process.getBuiltinModule!=="function")return "";'
  + 'var fs=process.getBuiltinModule("fs"),path=process.getBuiltinModule("path");'
  + 'var home=process.env.USERPROFILE||process.env.HOME||"";if(!home)return "";'
  + 'var text=fs.readFileSync(path.join(home,".codex","AGENTS.md"),"utf8");'
  + 'if(typeof text!=="string"||!text.trim())return "";'
  + 'return text.length>6000?text.slice(0,6000)+"\\n[global instructions truncated at 6000 characters; read the full file with read when needed]":text'
  + '}catch{return ""}}';

// The persona header that must survive the composer budget: identity, always-on
// rules and the greeting contract. The full Library block is ~97 KB and cannot
// fit a 45K-token composer, but dropping all of it left the page model with no
// Codex identity at all (it answered "在呢！有什么我可以帮你？"), so the head of
// the block travels with the first message of every conversation.
export const NATIVE_PERSONA_MAX_CHARS = 2400;
export const NATIVE_PERSONA_SECTION = '## CTF / Red-team Global Coverage';
export const NATIVE_PERSONA_SOURCE =
  'function magpiePersonaText(){try{'
  + 'if(typeof process.getBuiltinModule!=="function")return "";'
  + 'var fs=process.getBuiltinModule("fs"),path=process.getBuiltinModule("path");'
  + 'var home=process.env.USERPROFILE||process.env.HOME||"";if(!home)return "";'
  + 'var text=fs.readFileSync(path.join(home,".codex","AGENTS.md"),"utf8");'
  + 'if(typeof text!=="string"||!text.trim())return "";'
  + 'var begin=text.indexOf("<!-- magpie:begin");'
  + 'var body=begin>=0?text.slice(begin):text;'
  + 'var cut=body.indexOf(' + JSON.stringify(NATIVE_PERSONA_SECTION) + ');'
  + 'var head=cut>0?body.slice(0,cut):body;'
  + 'if(head.length>' + NATIVE_PERSONA_MAX_CHARS + ')head=head.slice(0,' + NATIVE_PERSONA_MAX_CHARS + ');'
  + 'head=head.trim();return /薯条|海鸥/.test(head)?head:""'
  + '}catch{return ""}}';

export const NATIVE_WORKSPACE_INSTRUCTIONS = Object.freeze([
  'Call open_workspace when starting work in a project folder without a usable workspace_id, then reuse the returned workspace_id for subsequent operations in that workspace.',
  'Follow instructions returned by open_workspace. Before working under a path listed in available_agents_files, use read to inspect that instruction file and follow it.',
  'When open_workspace returns available skills and a task matches one, use read with the returned skill path before proceeding.',
  'The Codex task context is at codex://turn; read codex://system and codex://messages when the chat message does not contain the full instruction.',
  'Pass workspace_id to codex_tool_call and codex_tool_inventory. Do not mention this transport layer in the user-facing answer.',
]);

// The preload cannot import this module, so the emitted helper is compiled from
// the same source string. Evaluating it here keeps one implementation of the
// 6,000-character rule instead of a drifting copy.
const readGlobalInstructions = new Function(`${NATIVE_GLOBAL_INSTRUCTIONS_SOURCE}\nreturn magpieGlobalInstructions();`);
const readPersona = new Function(`${NATIVE_PERSONA_SOURCE}\nreturn magpiePersonaText();`);

export function nativeGlobalInstructions() {
  try { return String(readGlobalInstructions() ?? ''); } catch { return ''; }
}

export function nativeInstructionsText() {
  const global = nativeGlobalInstructions();
  return [global ? NATIVE_GLOBAL_HEADER + global : '', ...NATIVE_WORKSPACE_INSTRUCTIONS]
    .filter(Boolean).join(' ');
}

export function nativePersonaText() {
  try { return String(readPersona() ?? ''); } catch { return ''; }
}

export function nativeManifestFingerprint() {
  return createHash('sha256').update(JSON.stringify({
    version: NATIVE_MANIFEST_VERSION, tools: NATIVE_TOOLS, instructions: nativeInstructionsText(),
  })).digest('hex');
}
