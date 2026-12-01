// One Codex thread must own exactly one ChatGPT Web conversation, no matter how
// often its model or reasoning effort changes. The pinned bundle derived the
// conversation key from {threadId, modelId, reasoning, modelFamily, compaction},
// so switching effort mid-thread silently opened a second browser conversation.
// Keep the key bound to the thread (and the compaction shadow conversation),
// because the retained turn already reselects model and effort every time.

export function patchNativeConversationAffinity(source) {
  if (typeof source !== 'string') throw new TypeError('Native conversation affinity requires source text');
  const conversationKey =
    'function Di(e,t){let n=ue(e);if(!n.threadId)return;let r=e._rawBody;'
    + 'return AT("sha256").update(JSON.stringify({namespace:t,threadId:n.threadId,modelId:e.modelId,'
    + 'reasoning:e.options.reasoning,...e._chatgptModelFamily?{modelFamily:e._chatgptModelFamily}:{},'
    + 'compaction:ST(r?.input)})).digest("hex")}';
  const affinityKey =
    'function Di(e,t){let n=ue(e);if(!n.threadId)return;let r=e._rawBody,'
    + 'magpieCompaction=ST(r?.input)===true,'
    // `t` is normally the whole model descriptor, so hashing it would keep the
    // key pinned to the picked model again. A string namespace (the execution
    // key caller) stays as-is; otherwise use the stable account app name.
    + 'magpieNamespace=typeof t==="string"?t:(e.chatgptWeb?.appName??"chatgpt-web"),'
    + 'magpieKey=AT("sha256").update(JSON.stringify({namespace:magpieNamespace,'
    + 'threadId:n.threadId,compaction:magpieCompaction})).digest("hex");'
    // The execution-key caller passes a string config hash; registering that
    // would create a second, page-less mapping for the same thread.
    + 'if(typeof t!=="string")globalThis.__magpieConversationKey?.(magpieKey,n.threadId,magpieCompaction);'
    + 'return magpieKey}';
  const healthz =
    'if(w.method==="GET"&&C.pathname==="/healthz")return Response.json({status:"ok",'
    + 'service:"codex-chatgpt-web",version:yt,mode:e.mode,pid:process.pid,port:e.port,'
    + 'uptime:(Date.now()-n)/1000,accepting_turns:!o,successful_model_catalog_requests:a,'
    + 'last_successful_model_catalog_request_at:s,model_catalog_requests:c,last_model_catalog_result:l,...p()});';
  // Local-only inspector used by the incremental-submission side-car. It answers
  // with the retained page instance (or retained:false) so the side-car can drop
  // its prefix when the browser opened a different page for the same thread.
  const conversationRoute =
    'if(w.method==="GET"&&C.pathname==="/magpie/conversation"){'
    + 'if(!h(w))return new Response("Unauthorized",{status:401});'
    + 'let t=C.searchParams.get("thread")??"",'
    + 'info=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(t)'
    + '&&typeof globalThis.__magpieConversationInfo==="function"?globalThis.__magpieConversationInfo(t):null;'
    + 'return Response.json({status:"ok",service:"codex-chatgpt-web",...(info??{retained:!1})})}';
  for (const [name, anchor] of [['conversation key', conversationKey], ['health route', healthz]]) {
    if (source.split(anchor).length !== 2) {
      throw new Error(`Native conversation affinity anchor mismatch: ${name}`);
    }
  }
  return source.replace(conversationKey, () => affinityKey).replace(healthz, () => healthz + conversationRoute);
}
