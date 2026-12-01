import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { patchNativeConversationAffinity } from '../src/native/conversation-affinity.mjs';

const key = 'function Di(e,t){let n=ue(e);if(!n.threadId)return;let r=e._rawBody;'
  + 'return AT("sha256").update(JSON.stringify({namespace:t,threadId:n.threadId,modelId:e.modelId,'
  + 'reasoning:e.options.reasoning,...e._chatgptModelFamily?{modelFamily:e._chatgptModelFamily}:{},'
  + 'compaction:ST(r?.input)})).digest("hex")}';
const health = 'if(w.method==="GET"&&C.pathname==="/healthz")return Response.json({status:"ok",'
  + 'service:"codex-chatgpt-web",version:yt,mode:e.mode,pid:process.pid,port:e.port,'
  + 'uptime:(Date.now()-n)/1000,accepting_turns:!o,successful_model_catalog_requests:a,'
  + 'last_successful_model_catalog_request_at:s,model_catalog_requests:c,last_model_catalog_result:l,...p()});';

test('the conversation key is bound to the Codex thread, not the model or effort', () => {
  const source = patchNativeConversationAffinity(`const a=1;${key}${health}const b=2;`);
  assert.doesNotMatch(source, /modelId:e\.modelId/);
  assert.doesNotMatch(source, /reasoning:e\.options\.reasoning/);
  assert.match(source, /namespace:magpieNamespace/);
  assert.match(source, /threadId:n\.threadId,compaction:magpieCompaction/);
  assert.match(source, /if\(typeof t!=="string"\)globalThis\.__magpieConversationKey/);
  assert.match(source, /__magpieConversationKey/);
  assert.match(source, /C\.pathname==="\/magpie\/conversation"/);
  assert.match(source, /__magpieConversationInfo/);
});

test('the patch refuses an already changed or duplicated anchor', () => {
  assert.throws(() => patchNativeConversationAffinity('nothing here'), /anchor mismatch/);
  assert.throws(() => patchNativeConversationAffinity(key + key + health), /anchor mismatch/);
});

test('the pinned installed runtime carries both anchors', { skip: process.env.NATIVE_CLI_AFFINITY !== '1' }, async () => {
  const source = await readFile(join(homedir(), '.config', 'magpie', 'chatgpt-web-native',
    'runtime-6.1.18', 'payload', 'app', 'cli.js'), 'utf8');
  assert.match(source, /modelId:e\.modelId,reasoning:e\.options\.reasoning/);
  const patched = patchNativeConversationAffinity(source);
  assert.notEqual(patched, source);
});
