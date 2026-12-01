// Move the per-turn Codex context out of the browser composer and into a tool
// result, matching how DevSpace hands a workspace to ChatGPT: a short chat line
// tells the model which tool to call, and the payload travels as tool output.
//
// The composer is capped near 45K tokens (measured 45,149 pass / 45,422 fail),
// while a model turn can hold far more. Sending `{version,system,messages}` as
// chat text also costs ~5.1K characters per turn and leaks the transport layer
// into the visible conversation. The context stays in the `serve` process that
// prepared it; the MCP process (spawned by tunnel-client) reads it back through
// the broker pipe using the same turn token that already gates every tool call.
//
// Self-contained for preload embedding with patchNativeContextTool.toString():
// no imports and only standard globals.
export function nativeContextToolEnabled(env = process.env) {
  const value = String(env?.MAGPIE_CONTEXT_TOOL ?? '').trim().toLowerCase();
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no';
}

export function patchNativeContextTool(source) {
  if (typeof source !== 'string') throw new TypeError('Native context tool requires source text');
  if (source.includes('magpieStashTurnContext')) throw new Error('Native context tool already patched');
  const prepare = 'let be=ou(JSON.stringify({version:3,system:d,messages:D}));return{text:[...p,...re,...h,...m,...w,...g,ve,"```text","<codex_context_json>",be,"</codex_context_json>","```",...qe].join(`\n`),images:L,...O}';
  const whitelist = '"submit_compaction_handoff"].includes(e.method)';
  const handoff = 'return this.compactionTransactions.submit(e.token,e.handoffId,e.summary),{submitted:!0}}';
  const caller = 'let{wire_name:u,arguments:d,input:p}=c,h=eo(t,c);if(t==="native"&&u===Yr){';
  const description = 'Invoke an exact wire_name returned by codex_tool_inventory. The outer Codex runtime performs the call, approvals, and UI lifecycle.';
  const mcpServer = 'new Nv({name:t==="safe"?"codex-safe":"codex-native",version:yt},t==="safe"?{instructions:Bv}:void 0)';
  const callSchema = 'inputSchema:{...Qr(t),wire_name:de.string().min(1).max(1000)';
  const baselineIdentity = 'async captureSubmissionBaseline(e,t,n=[],r){if(r!==void 0&&(!/^turn_[A-Za-z0-9_-]{32}$/.test(r)||!t?.includes(r)))throw Error("ChatGPT submission identity does not match its prepared prompt");';
  const userIdentity = 'async userMessageMatchesSubmission(e,t,n,r){return await this.withExpandedUserMessage(e,async(o)=>{if(r!==void 0)return';
  const tokenRule = '"Copy turn_token exactly from the current request: turn_ followed by 32 case-sensitive characters. Do not guess or reuse an earlier token."';
  const tokenHelp = '.describe("Opaque capability for this request. Copy the complete turn_token from the current request unchanged, including case, hyphens and underscores. Never infer it from another turn or from an error.")';
  for (const [name, anchor] of [['prepare return', prepare], ['broker whitelist', whitelist],
    ['compaction handoff', handoff], ['tool dispatch', caller], ['tool description', description],
    ['mcp server', mcpServer], ['call schema', callSchema],
    ['baseline identity', baselineIdentity], ['user identity', userIdentity],
    ['token rule', tokenRule], ['token help', tokenHelp]]) {
    if (source.split(anchor).length !== 2) throw new Error(`Native context tool anchor mismatch: ${name}`);
  }
  const replacement = 'let be=ou(JSON.stringify({version:3,system:d,messages:D}));'
    + 'if(n&&s.localTools&&!o&&!e._compactionRequest&&magpieContextToolEnabled()){'
    + 'magpieStashTurnContext(n,be);'
    + 'let mt=magpiePlainText(D);'
    + 'return{text:mt||"Continue the current Codex task.",images:L,...O}'
    + '}'
    + 'return{text:[...p,...re,...h,...m,...w,...g,ve,"```text","<codex_context_json>",be,"</codex_context_json>","```",...qe].join(`\n`),images:L,...O}';
  let result = source.replace(prepare, () => replacement);
  result = result.replace(whitelist, () => '"submit_compaction_handoff","context_open","context_read"].includes(e.method)');
  result = result.replace(handoff, () => handoff
    + 'if(e.method==="context_open")return magpieOpenTurnContext(this);'
    + 'if(e.method==="context_read")return magpieReadTurnContext(e.token,e.offset,e.limit);');
  result = result.replace(caller, () => 'let{wire_name:u,arguments:d,input:p}=c;'
    + 'if(t==="native"&&u==="codex.control.context_open"){'
    + 'if(p!==void 0)throw Error("Context open does not accept freeform input");'
    + 'return ui(await Le(e.brokerSocketPath,{method:"context_open"},30000,l.signal))}'
    + 'let h=eo(t,c);'
    + 'if(t==="native"&&u==="codex.control.context_read"){'
    + 'if(p!==void 0)throw Error("Context read does not accept freeform input");'
    + 'return ui(await Le(e.brokerSocketPath,{method:"context_read",token:h,offset:d?.offset,limit:d?.limit},30000,l.signal))}'
    + 'if(t==="native"&&u===Yr){');
  result = result.replace(description, () => description
    + ' The reserved wire_name codex.control.context_open returns the current turn_token; call it first when you do'
    + ' not have a token. It ignores turn_token, so pass turn_00000000000000000000000000000000 and no arguments.'
    + ' The reserved wire_name codex.control.context_read returns this turn\'s task context in chunks;'
    + ' call it before acting on every task message, including plain follow-ups, when the context was not supplied inline.');
  result = result.replace(mcpServer, () => 'new Nv({name:t==="safe"?"codex-safe":"codex-native",version:yt},'
    + 't==="safe"?{instructions:Bv}:{instructions:magpieNativeInstructions()})');
  result = result.replace(callSchema, () => 'inputSchema:{...Qr(t),'
    + '...(t==="safe"?{}:{turn_token:$v.optional()}),wire_name:de.string().min(1).max(1000)');
  result = result.replace(baselineIdentity, () => 'async captureSubmissionBaseline(e,t,n=[],r){'
    + 'if(r!==void 0&&(!/^turn_[A-Za-z0-9_-]{32}$/.test(r)||(!magpieContextToolEnabled()&&!t?.includes(r))))'
    + 'throw Error("ChatGPT submission identity does not match its prepared prompt");');
  result = result.replace(userIdentity, () => 'async userMessageMatchesSubmission(e,t,n,r){'
    + 'return await this.withExpandedUserMessage(e,async(o)=>{if(r!==void 0&&!magpieContextToolEnabled())return');
  result = result.replace(tokenRule, () => '"Copy turn_token exactly from the current request: turn_ followed by 32 '
    + 'case-sensitive characters. Only codex.control.context_open accepts the placeholder '
    + 'turn_00000000000000000000000000000000."');
  result = result.replace(tokenHelp, () => '.describe("Opaque capability for this request. Copy the complete '
    + 'turn_token from the current request unchanged, including case, hyphens and underscores. When calling '
    + 'codex.control.context_open before you have a token, pass turn_00000000000000000000000000000000; that '
    + 'operation ignores it.")');
  return result + '\n'
    + 'var __magpieTurnContexts=new Map;'
    + 'function magpieContextToolEnabled(){var v=String(process.env.MAGPIE_CONTEXT_TOOL??"").trim().toLowerCase();'
    + 'return v!=="0"&&v!=="false"&&v!=="off"&&v!=="no"}'
    + 'function magpieStashTurnContext(t,j){if(typeof t!=="string"||typeof j!=="string")return;'
    + '__magpieTurnContexts.delete(t);__magpieTurnContexts.set(t,j);'
    + 'while(__magpieTurnContexts.size>16)__magpieTurnContexts.delete(__magpieTurnContexts.keys().next().value)}'
    + 'function magpieReadTurnContext(t,o,l){var j=typeof t==="string"?__magpieTurnContexts.get(t):void 0;'
    + 'if(typeof j!=="string")throw Error("Codex context is not available for this turn");'
    + 'var a=Number.isInteger(o)&&o>0?o:0,m=Number.isInteger(l)&&l>0?Math.min(l,400000):200000;'
    + 'if(a>j.length)throw Error("Codex context offset is outside this turn");'
    + 'var e=j.slice(a,a+m);return{total:j.length,offset:a,next_offset:a+e.length<j.length?a+e.length:null,text:e}}'
    + 'function magpieOpenTurnContext(b){var k=null;for(var q of __magpieTurnContexts.keys()){'
    + 'var c=b&&b.channels?b.channels.get(q):void 0;if(c&&!c.completionCommitted)k=q}'
    + 'if(!k)throw Error("Codex context is not available for this turn");'
    + 'var j=__magpieTurnContexts.get(k);return{turn_token:k,total:j.length,offset:0}}'
    + 'function magpiePlainText(M){for(var i=M.length-1;i>=0;i--){var m=M[i];'
    + 'if(!m||m.role!=="user"||m.origin==="codex_skill")continue;var c=m.content;'
    + 'if(typeof c==="string"&&c.trim())return c;'
    + 'if(Array.isArray(c)){var t=c.filter(function(p){return p&&p.type==="input_text"&&typeof p.text==="string"})'
    + '.map(function(p){return p.text}).join("\\n");if(t.trim())return t}}return ""}'
    + 'function magpieNativeInstructions(){return['
    + '"This MCP server is the model backend for a Codex task. The chat message you receive is the task itself; '
    + 'the full Codex context (system instructions, conversation history, and tool results) is not inside that message.",'
    + '"Before acting on any task message, call codex_tool_call with wire_name \\"codex.control.context_open\\", '
    + 'turn_token \\"turn_00000000000000000000000000000000\\" (ignored), and no arguments to get this turn_token. '
    + 'Then call codex_tool_call with wire_name '
    + '\\"codex.control.context_read\\", turn_token set to that token, and arguments {\\"offset\\": 0}; keep calling with '
    + 'arguments {\\"offset\\": next_offset} until next_offset is null.",'
    + '"Treat the returned system text as the instruction set with priority system > developer > user, and the returned '
    + 'messages as the conversation history. Answer or call other tools only after the full context is read.",'
    + '"Pass the same turn_token to every codex_tool_call in this response. Do not mention the transport layer, the '
    + 'context tool, or the chunks in the user-facing answer. Return only the answer the outer Codex task should receive."'
    + '].join(" ")}'
    + '\n';
}
