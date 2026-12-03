// DevSpace-shaped workspace surface.
//
// DevSpace hands ChatGPT a project through `open_workspace` (root, AGENTS.md
// contents, nested instruction files, skills, one short instruction line) and
// `read` (file contents). The user's message is the task; no transport contract
// is pasted into the composer.
//
// This plugin keeps that shape on the ChatGPT side:
//   composer  -> the user's own text, verbatim
//   open_workspace -> workspace_id + AGENTS.md chain + skills + instruction
//   read       -> AGENTS.md / skill / file contents, plus codex://system,
//                 codex://messages and codex://turn for the Codex context
//   codex_tool_call -> outer Codex tools, addressed by workspace_id
//
// The turn token never reaches the model: `open_workspace` resolves it inside
// the serve process, the MCP process caches workspace_id -> turn_token, and
// `eo()` falls back to that cache when `turn_token` is absent.
//
// Self-contained for preload embedding with patchNativeContextTool.toString():
// no imports and only standard globals.
import {
  NATIVE_GLOBAL_HEADER,
  NATIVE_GLOBAL_INSTRUCTIONS_SOURCE,
  NATIVE_PERSONA_SOURCE,
  NATIVE_WORKSPACE_INSTRUCTIONS,
} from './manifest.mjs';

export function nativeContextToolEnabled(env = process.env) {
  const value = String(env?.MAGPIE_CONTEXT_TOOL ?? '').trim().toLowerCase();
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'no';
}

// The browser composer must only ever receive what the operator typed. Codex
// packs the workspace AGENTS.md envelope and the Magpie Library block into the
// same user message, and an image-only turn has no text of its own, so the
// fallback scan can otherwise land on the instructions envelope. Keep this
// self-contained: patchNativeContextTool is stringified into the preload and
// has no module scope there.
export function composerVisibleText(value) {
  var text = String(value || '');
  // Codex prefixes attachment turns with a generated preamble and wraps every
  // image in <image name=...> ... </image> markers. Neither is the operator's
  // own words, so the composer and the submitted message must drop them.
  var mention = /(?:^|\n)[ \t]*#\s*Files mentioned by the user:[ \t]*(?:\n|$)/i.exec(text);
  if (mention) {
    var rest = text.slice(mention.index + mention[0].length);
    var request = /(?:^|\n)[ \t]*##\s*My request:[ \t]*(?:\n|$)/i.exec(rest);
    text = request ? rest.slice(request.index + request[0].length) : rest;
  }
  text = text.replace(/<image\b[^>]*\bname\s*=[^>]*>[\s\S]*?<\/image>/gi, '');
  text = text.replace(/<image\b[^>]*\bname\s*=[^>]*>/gi, '');
  text = text.replace(/<\/image>/gi, '');
  text = text.replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '');
  text = text.replace(/# AGENTS\.md instructions for[^\n]*\n[\s\S]*?<\/INSTRUCTIONS>/i, '');
  text = text.replace(/<!--\s*magpie:begin\b[\s\S]*?<!--\s*magpie:end\s*-->/gi, '');
  var agents = /# AGENTS\.md instructions for[^\n]*\n/i.exec(text);
  if (agents) text = text.slice(0, agents.index);
  var library = /<!--\s*magpie:begin\b/i.exec(text);
  if (library) text = text.slice(0, library.index);
  var environment = /<environment_context\b/i.exec(text);
  if (environment) text = text.slice(0, environment.index);
  return text.trim();
}

// Emitted into the preload as a string, so the helper text and the fingerprint
// in provision.mjs come from the same source instead of two drifting copies.
//
// runtime.mjs stringifies patchNativeContextTool and writes it into the
// preload, where no module scope exists. The statements therefore have to be
// passed in as a value; a closure reference here is a ReferenceError at runtime
// startup, which silently drops the whole native path to the text fallback.
export const COMPOSER_CLEAN_SOURCE = composerVisibleText.toString();

export const nativeHelperStatements = Object.freeze({
  globalInstructions: NATIVE_GLOBAL_INSTRUCTIONS_SOURCE,
  persona: NATIVE_PERSONA_SOURCE,
  composerClean: COMPOSER_CLEAN_SOURCE,
  nativeInstructions: 'function magpieNativeInstructions(){var g=magpieGlobalInstructions();return['
    + `g?${JSON.stringify(NATIVE_GLOBAL_HEADER)}+g:"",`
    + NATIVE_WORKSPACE_INSTRUCTIONS.map(line => JSON.stringify(line)).join(',')
    + '].filter(Boolean).join(" ")}',
});

export function patchNativeContextTool(source, helpers) {
  if (typeof source !== 'string') throw new TypeError('Native context tool requires source text');
  if (!helpers || typeof helpers.globalInstructions !== 'string' || typeof helpers.nativeInstructions !== 'string'
    || typeof helpers.persona !== 'string' || typeof helpers.composerClean !== 'string')
    throw new TypeError('Native context tool requires helper statements; the preload has no module scope to read them from');
  // Local on purpose: this function is stringified into the preload.
  const helperLine = statement => (statement.endsWith('}') ? statement : `${statement}}`)
    .replace(/[\r\n]+/g, '');
  if (source.includes('magpieStashTurnContext')) throw new Error('Native context tool already patched');
  const prepare = 'let be=ou(JSON.stringify({version:3,system:d,messages:D}));return{text:[...p,...re,...h,...m,...w,...g,ve,"```text","<codex_context_json>",be,"</codex_context_json>","```",...qe].join(`\n`),images:L,...O}';
  const whitelist = '"submit_compaction_handoff"].includes(e.method)';
  const handoff = 'return this.compactionTransactions.submit(e.token,e.handoffId,e.summary),{submitted:!0}}';
  const caller = 'let{wire_name:u,arguments:d,input:p}=c,h=eo(t,c);if(t==="native"&&u===Yr){';
  const description = 'Invoke an exact wire_name returned by codex_tool_inventory. The outer Codex runtime performs the call, approvals, and UI lifecycle.';
  const mcpServer = 'new Nv({name:t==="safe"?"codex-safe":"codex-native",version:yt},t==="safe"?{instructions:Bv}:void 0)';
  const callSchema = 'inputSchema:{...Qr(t),wire_name:de.string().min(1).max(1000)';
  const inventorySchema = 'inputSchema:{...Qr(t),query:de.string().max(500).optional()';
  const tokenSchema = 'function Qr(e){return e==="safe"?{request_id:vl}:{turn_token:$v}}';
  const tokenLookup = 'function eo(e,t){let n=e==="safe"?"request_id":"turn_token",r=t[n];if(typeof r!=="string")throw Error(`${n} is required`);return r}';
  const connect = 'await n.connect(Am(new Lv,yl))}';
  const baselineIdentity = 'async captureSubmissionBaseline(e,t,n=[],r){if(r!==void 0&&(!/^turn_[A-Za-z0-9_-]{32}$/.test(r)||!t?.includes(r)))throw Error("ChatGPT submission identity does not match its prepared prompt");';
  const userIdentity = 'async userMessageMatchesSubmission(e,t,n,r){return await this.withExpandedUserMessage(e,async(o)=>{if(r!==void 0)return';
  const tokenRule = '"Copy turn_token exactly from the current request: turn_ followed by 32 case-sensitive characters. Do not guess or reuse an earlier token."';
  const tokenHelp = '.describe("Opaque capability for this request. Copy the complete turn_token from the current request unchanged, including case, hyphens and underscores. Never infer it from another turn or from an error.")';
  for (const [name, anchor] of [['prepare return', prepare], ['broker whitelist', whitelist],
    ['compaction handoff', handoff], ['tool dispatch', caller], ['tool description', description],
    ['mcp server', mcpServer], ['call schema', callSchema], ['inventory schema', inventorySchema],
    ['token schema', tokenSchema], ['token lookup', tokenLookup], ['mcp connect', connect],
    ['baseline identity', baselineIdentity], ['user identity', userIdentity],
    ['token rule', tokenRule], ['token help', tokenHelp]]) {
    if (source.split(anchor).length !== 2) throw new Error(`Native context tool anchor mismatch: ${name}`);
  }
  const replacement = 'let be=ou(JSON.stringify({version:3,system:d,messages:D}));'
    + 'if(n&&s.localTools&&!o&&!e._compactionRequest&&magpieContextToolEnabled()){'
    + 'magpieStashTurnContext(n,be);'
    + 'let mt=magpiePlainText(D);'
    // ChatGPT caches connector mcp_server_instructions at connector creation,
    // and temporary chats were answering without them. The Codex identity
    // therefore travels with the first message of each conversation; a page
    // that already owns the earlier message must not receive it again.
    + 'var pk=e.conversationKey,pf=globalThis.__magpiePersonaSent||(globalThis.__magpiePersonaSent=new Set);'
    + 'if(mt&&!(pk&&pf.has(pk))){var pt=magpiePersonaText();if(pt){mt=pt+"\\n\\n---\\n\\n"+mt;if(pk)pf.add(pk)}}'
    + 'return{text:mt||"Continue the current Codex task.",images:L,...O}'
    + '}'
    + 'return{text:[...p,...re,...h,...m,...w,...g,ve,"```text","<codex_context_json>",be,"</codex_context_json>","```",...qe].join(`\n`),images:L,...O}';
  let result = source.replace(prepare, () => replacement);
  result = result.replace(whitelist, () => '"submit_compaction_handoff","context_open","context_read","workspace_open","workspace_read"].includes(e.method)');
  result = result.replace(handoff, () => handoff
    + 'if(e.method==="context_open")return magpieOpenTurnContext(this);'
    + 'if(e.method==="context_read")return magpieReadTurnContext(e.token,e.offset,e.limit);'
    + 'if(e.method==="workspace_open")return magpieOpenWorkspace(this,e.path);'
    + 'if(e.method==="workspace_read")return magpieReadWorkspace(e.token,e.workspaceId,e.path,e.offset,e.limit);');
  result = result.replace(caller, () => 'let{wire_name:u,arguments:d,input:p}=c;'
    + 'if(t==="native"&&u==="codex.control.context_open"){'
    + 'if(p!==void 0)throw Error("Context open does not accept freeform input");'
    + 'return ui(await Le(e.brokerSocketPath,{method:"context_open"},30000,l.signal))}'
    + 'let h=eo(t,c);'
    + 'if(t==="native"&&u==="codex.control.context_read"){'
    + 'if(p!==void 0)throw Error("Context read does not accept freeform input");'
    + 'return ui(await Le(e.brokerSocketPath,{method:"context_read",token:h,offset:d?.offset,limit:d?.limit},30000,l.signal))}'
    + 'if(t==="native"&&u===Yr){');
  result = result.replace(description, () => 'Use the workspace_id returned by open_workspace. ' + description);
  result = result.replace(mcpServer, () => 'new Nv({name:t==="safe"?"codex-safe":"codex-native",version:yt},'
    + 't==="safe"?{instructions:Bv}:{instructions:magpieNativeInstructions()})');
  result = result.replace(callSchema, () => 'inputSchema:{...Qr(t),workspace_id:de.string().optional(),wire_name:de.string().min(1).max(1000)');
  result = result.replace(inventorySchema, () => 'inputSchema:{...Qr(t),workspace_id:de.string().optional(),query:de.string().max(500).optional()');
  result = result.replace(tokenSchema, () => 'function Qr(e){return e==="safe"?{request_id:vl}:{turn_token:$v.optional(),workspace_id:de.string().optional()}}');
  result = result.replace(tokenLookup, () => 'function eo(e,t){let n=e==="safe"?"request_id":"turn_token",r=t[n];'
    + 'if(typeof r!=="string"&&e!=="safe"&&typeof t.workspace_id==="string")r=__magpieWorkspaceTokens.get(t.workspace_id);'
    + 'if(typeof r!=="string")throw Error(`${n} is required`);return r}');
  result = result.replace(connect, () => 'magpieRegisterWorkspaceTools(n,e,t);' + connect);
  result = result.replace(baselineIdentity, () => 'async captureSubmissionBaseline(e,t,n=[],r){'
    + 'if(r!==void 0&&(!/^turn_[A-Za-z0-9_-]{32}$/.test(r)||(!magpieContextToolEnabled()&&!t?.includes(r))))'
    + 'throw Error("ChatGPT submission identity does not match its prepared prompt");');
  result = result.replace(userIdentity, () => 'async userMessageMatchesSubmission(e,t,n,r){'
    + 'return await this.withExpandedUserMessage(e,async(o)=>{if(r!==void 0&&!magpieContextToolEnabled())return');
  result = result.replace(tokenRule, () => '"turn_token is optional. Prefer workspace_id from open_workspace; '
    + 'when you do copy a turn_token it is turn_ followed by 32 case-sensitive characters."');
  result = result.replace(tokenHelp, () => '.describe("Optional. Prefer workspace_id returned by open_workspace. '
    + 'When present, copy the complete turn_token unchanged, including case, hyphens and underscores.")');
  // Must stay inside patchNativeContextTool: runtime.mjs embeds this function
  // with toString(), so an external helper would not exist in the preload.
  const helperSource = ''
    + 'var __magpieTurnContexts=new Map;'
    + 'var __magpieWorkspaceTokens=new Map;'
    + 'var __magpieWorkspaceRoots=new Map;'
    + 'function magpieContextToolEnabled(){var v=String(process.env.MAGPIE_CONTEXT_TOOL??"").trim().toLowerCase();'
    + 'return v!=="0"&&v!=="false"&&v!=="off"&&v!=="no"}'
    + 'function magpieStashTurnContext(t,j){if(typeof t!=="string"||typeof j!=="string")return;'
    + '__magpieTurnContexts.delete(t);__magpieTurnContexts.set(t,j);'
    + 'while(__magpieTurnContexts.size>16)__magpieTurnContexts.delete(__magpieTurnContexts.keys().next().value)}'
    + 'function magpieReadTurnContext(t,o,l){var j=typeof t==="string"?__magpieTurnContexts.get(t):void 0;'
    + 'if(typeof j!=="string")throw Error("Codex context is not available for this turn");'
    + 'var a=Number.isInteger(o)&&o>0?o:0,m=Number.isInteger(l)&&l>0?Math.min(l,12000):12000;'
    + 'if(a>j.length)throw Error("Codex context offset is outside this turn");'
    + 'var e=j.slice(a,a+m);return{total:j.length,offset:a,next_offset:a+e.length<j.length?a+e.length:null,text:e}}'
    + 'function magpieActiveTurnToken(b){var k=null;for(var q of __magpieTurnContexts.keys()){'
    + 'var c=b&&b.channels?b.channels.get(q):void 0;if(c&&!c.completionCommitted)k=q}'
    + 'if(!k)throw Error("Codex context is not available for this turn");return k}'
    + 'function magpieOpenTurnContext(b){var k=magpieActiveTurnToken(b);'
    + 'var j=__magpieTurnContexts.get(k);return{turn_token:k,total:j.length,offset:0}}'
    + 'function magpiePlainText(M){var clean=' + helpers.composerClean + ';'
    + 'for(var i=M.length-1;i>=0;i--){var m=M[i];'
    + 'if(!m||m.role!=="user"||m.origin==="codex_skill")continue;var c=m.content;'
    + 'if(typeof c==="string"){var s=clean(c);if(s)return s}'
    + 'if(Array.isArray(c)){var t=clean(c.filter(function(p){return p&&(p.type==="input_text"||p.type==="text")&&typeof p.text==="string"})'
    + '.map(function(p){return p.text}).join("\\n"));if(t)return t}}return ""}'
    + 'function magpieContextTexts(ctx){var out=[];var push=function(v){if(typeof v==="string"&&v)out.push(v)};'
    + 'if(ctx&&typeof ctx.system==="string")push(ctx.system);'
    + 'for(var m of Array.isArray(ctx&&ctx.messages)?ctx.messages:[]){'
    + 'if(!m)continue;if(typeof m.content==="string")push(m.content);'
    + 'else if(Array.isArray(m.content))for(var c of m.content)push(c&&c.text)}return out}'
    + 'function magpieEnvironment(ctx){var roots=[],cwd=null;'
    + 'var texts=magpieContextTexts(ctx);'
    + 'for(var i=texts.length-1;i>=0;i--){var t=texts[i];'
    + 'var mr=/<workspace_roots>([\\s\\S]*?)<\\/workspace_roots>/.exec(t);'
    + 'if(mr){roots=[];var rr=/<root>([^<]+)<\\/root>/g,m;'
    + 'while((m=rr.exec(mr[1])))roots.push(m[1].trim())}'
    + 'var mc=/<cwd>([^<]+)<\\/cwd>/.exec(t);if(mc)cwd=mc[1].trim();'
    + 'if(roots.length||cwd)break}'
    + 'return{root:roots[0]||cwd||null,cwd:cwd||roots[0]||null}}'
    + 'function magpieReadText(fs,p){try{return fs.readFileSync(p,"utf8")}catch{return null}}'
    + 'function magpieContextNames(){return["AGENTS.md","AGENTS.MD","CLAUDE.md","CLAUDE.MD"]}'
    + 'function magpieLoadAgentsFiles(fs,path,root,cwd){var out=[],seen=new Set(),budget=12000;'
    + 'var rel=path.relative(root,cwd||root),parts=rel&&!rel.startsWith("..")?rel.split(path.sep).filter(Boolean):[];'
    + 'var dirs=[root],cur=root;for(var p of parts){cur=path.join(cur,p);dirs.push(cur)}'
    + 'for(var dir of dirs){for(var name of magpieContextNames()){var f=path.join(dir,name);'
    + 'var key=f.toLowerCase();if(seen.has(key))continue;var text=magpieReadText(fs,f);'
    + 'if(text===null)continue;seen.add(key);'
    + 'if(text.length<=budget){out.push({path:f,content:text});budget-=text.length}'
    + 'else out.push({path:f,chars:text.length,omitted:true});break}}return out}'
    + 'function magpieFindNestedAgents(fs,path,root,loaded){var out=[],seen=new Set(loaded.map(function(f){return f.path.toLowerCase()}));'
    + 'var skip=new Set([".git",".hg",".svn",".devspace","node_modules","dist","build",".next",".turbo",".cache"]);'
    + 'var walk=function(dir,depth){if(out.length>=200||depth>6)return;var entries;'
    + 'try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{return}'
    + 'for(var e of entries){if(out.length>=200)return;var full=path.join(dir,e.name);'
    + 'if(e.isDirectory()){if(skip.has(e.name))continue;walk(full,depth+1);continue}'
    + 'if(!e.isFile()||!magpieContextNames().includes(e.name))continue;'
    + 'var key=full.toLowerCase();if(seen.has(key))continue;seen.add(key);out.push({path:full})}};'
    + 'walk(root,0);return out.sort(function(a,b){return a.path.localeCompare(b.path)})}'
    + 'function magpieSkillDirs(fs,path,root){var home=process.env.USERPROFILE||process.env.HOME||"";'
    + 'var out=[],seen=new Set();var add=function(d){try{if(!fs.statSync(d).isDirectory())return}catch{return}'
    + 'var k=d.toLowerCase();if(seen.has(k))return;seen.add(k);out.push(d)};'
    + 'if(home)add(path.join(home,".codex","skills"));add(path.join(root,".agents","skills"));'
    + 'if(home)add(path.join(home,".agents","skills"));add(path.join(root,".codex","skills"));return out}'
    + 'function magpieSkillMeta(fs,path,file,name){var text=magpieReadText(fs,file)||"";'
    + 'var title=name,desc="";var m=/^---\\s*\\n([\\s\\S]*?)\\n---/.exec(text);'
    + 'if(m){var n=/^name:\\s*(.+)$/m.exec(m[1]),d=/^description:\\s*(.+)$/m.exec(m[1]);'
    + 'if(n)title=n[1].trim().replace(/^"|"$/g,"");if(d)desc=d[1].trim().replace(/^"|"$/g,"")}'
    + 'if(!desc){var line=text.split(/\\r?\\n/).find(function(l){return l.trim()&&!l.startsWith("#")&&!l.startsWith("---")});'
    + 'desc=line?line.trim().slice(0,300):""}return{name:title,description:desc,path:file}}'
    + 'function magpieLoadSkills(fs,path,root){var out=[];'
    + 'for(var dir of magpieSkillDirs(fs,path,root)){var entries;try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{continue}'
    + 'for(var e of entries){if(out.length>=500)break;if(!e.isDirectory()&&!e.isSymbolicLink())continue;'
    + 'var full=path.join(dir,e.name);try{if(!fs.statSync(full).isDirectory())continue}catch{continue}'
    + 'var file=path.join(full,"SKILL.md");if(!magpieReadText(fs,file))continue;'
    + 'out.push(magpieSkillMeta(fs,path,file,e.name))}}return out}'
    + 'async function magpieOpenWorkspace(b,requestedPath){var token=magpieActiveTurnToken(b);'
    + 'var raw=__magpieTurnContexts.get(token),ctx;try{ctx=JSON.parse(raw)}catch{ctx={system:"",messages:[]}}'
    + 'var fs=await import("node:fs"),path=await import("node:path"),crypto=await import("node:crypto");'
    + 'var env=magpieEnvironment(ctx);var root=env.root||process.cwd();'
    + 'if(typeof requestedPath==="string"&&requestedPath.trim()){var rp=requestedPath.trim();'
    + 'if(rp==="~"||rp.startsWith("~/")||rp.startsWith("~\\\\")){var home=process.env.USERPROFILE||process.env.HOME||"";'
    + 'rp=path.join(home,rp.slice(1))}root=path.resolve(rp)}'
    + 'try{root=fs.realpathSync(root)}catch{}'
    + 'var cwd=env.cwd&&env.cwd.startsWith(root)?env.cwd:root;'
    + 'var id="ws_"+crypto.createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0,16);'
    + 'var agents=magpieLoadAgentsFiles(fs,path,root,cwd);'
    + 'var available=magpieFindNestedAgents(fs,path,root,agents);'
    + 'var home2=process.env.USERPROFILE||process.env.HOME||"";'
    + 'if(home2){var g=path.join(home2,".codex","AGENTS.md");if(magpieReadText(fs,g))available.unshift({path:g})}'
    + 'var skills=magpieLoadSkills(fs,path,root);'
    + '__magpieWorkspaceRoots.set(id,root);__magpieWorkspaceTokens.set(id,token);'
    + 'return{workspace_id:id,root:root,mode:"checkout",agents_files:agents,'
    + 'available_agents_files:available,skills:skills,review:{available:false,reason:"Code review checkpoints are not enabled for the Codex bridge."},'
    + 'instruction:["Use this workspace_id for subsequent work in this project. Keep reusing it while working in this project.",'
    + '"Entries in agents_files with content are already loaded. Entries marked omitted are too large to load; do not read them just to load instructions, and read only the relevant section when the task depends on that rule. Before working under a path listed in available_agents_files, read that instruction file only when the task depends on it.",'
    + '"When a task matches an available skill in skills, read its path before proceeding.",'
    + '"The Codex task context is available through read at codex://system, codex://messages and codex://turn."].join(" ")}}'
    + 'async function magpieReadWorkspace(token,workspaceId,p,o,l){'
    + 'if(typeof token!=="string")throw Error("workspace_id is not open");'
    + 'if(typeof p!=="string"||!p)throw Error("read requires a path");'
    + 'var a=Number.isInteger(o)&&o>0?o:0,m=Number.isInteger(l)&&l>0?Math.min(l,12000):12000;'
    + 'var slice=function(text,label){if(a>text.length)throw Error("read offset is outside "+label);'
    + 'var e=text.slice(a,a+m);return{path:label,total:text.length,offset:a,'
    + 'next_offset:a+e.length<text.length?a+e.length:null,text:e}};'
    + 'if(p==="codex://turn"||p==="codex://system"||p==="codex://messages"){'
    + 'var raw=__magpieTurnContexts.get(token);if(typeof raw!=="string")throw Error("Codex context is not available for this turn");'
    + 'var text=raw;if(p!=="codex://turn"){var ctx;try{ctx=JSON.parse(raw)}catch{ctx={}}'
    + 'text=p==="codex://system"?String(ctx.system||""):JSON.stringify(ctx.messages||[])}return slice(text,p)}'
    + 'var fs=await import("node:fs"),path=await import("node:path");'
    + 'var root=__magpieWorkspaceRoots.get(workspaceId)||process.cwd();'
    + 'var abs=path.isAbsolute(p)?p:path.resolve(root,p);'
    + 'var home=process.env.USERPROFILE||process.env.HOME||"";'
    + 'var inside=function(base){try{var rel=path.relative(base,abs);return rel===""||(!rel.startsWith("..")&&!path.isAbsolute(rel))}catch{return false}};'
    + 'if(!inside(root)&&!(home&&inside(home)))throw Error("read path is outside the workspace");'
    + 'var text;try{text=fs.readFileSync(abs,"utf8")}catch(err){throw Error("read failed: "+((err&&err.message)||String(err)))}'
    + 'return slice(text,abs)}'
    + 'function magpieRegisterWorkspaceTools(n,e,t){'
    + 'if(t!=="native")return;'
    + 'n.registerTool("open_workspace",{title:"Open workspace",'
    + 'description:"Open a project directory when the task needs its files, instructions, or skills. Call it at most once per conversation, then use the returned workspace_id. Large instruction files are returned as omitted paths; read one only when the task needs its rules. Reuse the workspace_id instead of calling this tool again.",'
    + 'inputSchema:{path:de.string().optional().describe("Absolute path, or a leading-tilde home path such as ~/project. Defaults to the current Codex workspace."),'
    + 'mode:de.enum(["checkout","worktree"]).optional(),base_ref:de.string().optional()},'
    + 'annotations:{readOnlyHint:true}},async(c,l)=>{'
    + 'var r=await Le(e.brokerSocketPath,{method:"workspace_open",path:c.path},30000,l.signal);'
    + 'if(r&&typeof r.workspace_id==="string"&&typeof r.turn_token==="string"){'
    + '__magpieWorkspaceTokens.set(r.workspace_id,r.turn_token);var out={...r};delete out.turn_token;return ui(out)}'
    + 'return ui(r)});'
    + 'n.registerTool("read",{title:"Read file",'
    + 'description:"Read a bounded page of a file in a workspace, or the Codex task context at codex://system, codex://messages or codex://turn. Each call returns at most 12000 characters; use offset and next_offset to page. Do not read a large omitted AGENTS.md just to load instructions; read only the relevant rule when the task depends on it.",'
    + 'inputSchema:{workspace_id:de.string().describe("Workspace identifier returned by open_workspace."),'
    + 'path:de.string().describe("File path relative to the workspace root, an absolute path, a skill path returned by open_workspace, or codex://system, codex://messages, codex://turn."),'
    + 'offset:de.number().int().min(0).optional(),limit:de.number().int().min(1).max(12000).optional()},'
    + 'annotations:{readOnlyHint:true}},async(c,l)=>{'
    + 'var token=__magpieWorkspaceTokens.get(c.workspace_id);'
    + 'if(typeof token!=="string")throw Error("Unknown workspace_id; call open_workspace first");'
    + 'var msg={method:"workspace_read",token:token,workspaceId:c.workspace_id,path:c.path};'
    + 'if(c.offset!==void 0)msg.offset=c.offset;if(c.limit!==void 0)msg.limit=c.limit;'
    + 'return ui(await Le(e.brokerSocketPath,msg,30000,l.signal))})}'
    + helperLine(helpers.globalInstructions)
    + helperLine(helpers.persona)
    + helperLine(helpers.nativeInstructions)
    + '\n';
  return result + '\n' + helperSource;
}
