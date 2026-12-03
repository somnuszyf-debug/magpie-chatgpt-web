import { BackendError } from './bridge.mjs';
import { prepare } from './wire/prepare.mjs';
import { translate, reconstruct, errorEvent, errorType, backendFrameError } from './wire/translate.mjs';
import { requireAuth } from './hooks/auth.mjs';
import { compile } from '../backend/prompt.mjs';
import { compactToolDefinitions } from './tool-emulation.mjs';
import { API, PROVIDER } from './hooks/config.mjs';
import { nativeRoute } from './native/models.mjs';
import { restore, NONCE, CHECKED, TICKET } from './native/provenance.mjs';
import { isCompaction, textFallback } from './native/fallback.mjs';
import { nativeTurnHeaders } from './native/compaction.mjs';
import { adaptResponsesStream } from './native/stream.mjs';
import { preserveNativeVerification } from './native/response-errors.mjs';
import { fitNativeInput } from './native/budget.mjs';
import { createTurnRecorder } from './native/transcript.mjs';
import { createNativeDelta } from './native/delta.mjs';
import { historyRecords } from './native/history.mjs';
import {
  assertPreparedInputFits,
  estimatePreparedInput,
} from './usage/context.mjs';

export function makeLoader({ bridge, profileRoot, input, native }) {
  return async getAuth => {
    const auth = await getAuth();
    if (!auth) return {};
    requireAuth(auth);
    const loader = {
      baseURL: native ? 'http://127.0.0.1:1/v1' : API, apiKey: 'managed-locally',
      async fetch(resource, init = {}) {
        let upstream;
        let request;
        let preflight = true;
        let nativeStage;
        let nativeOutage;
        let signal;
        try {
          const current = requireAuth(await getAuth());
          try { request = JSON.parse(init.body ?? (resource instanceof Request ? await resource.text() : '')); }
          catch { throw new BackendError('invalidRequest'); }
          signal = init.signal ?? (resource instanceof Request ? resource.signal : undefined);
          signal?.throwIfAborted();
          const path = new URL(resource instanceof Request ? resource.url : resource).pathname;
          if (/\/responses(?:\/compact)?$/.test(path)) {
            const headers = init.headers ?? (resource instanceof Request ? resource.headers : undefined);
            const headerEffort = new Headers(headers).get('x-magpie-effort') ?? undefined;
            let canonicalCompaction;
            // Check only the selected model/account before restoration. Vendor
            // reasoning and compaction markers cannot select the native endpoint.
            const route = nativeRoute(request.model);
            if (route && route.profile !== 'auto' && route.profile !== current.profile) throw new BackendError('invalidRequest');
            // Any proof marker must validate, even with native disabled or an
            // unsupported route. Partial/legacy proof is not an unproven turn.
            const hasProof = [NONCE, CHECKED].some(key => Object.hasOwn(request.client_metadata ?? {}, key))
              || (Array.isArray(request.input) && request.input.some(item => Object.hasOwn(item ?? {}, TICKET)));
            // Restore only a detached copy; text fallback keeps the masked body.
            const nativeRequest = { ...request };
            if (hasProof) {
              try { restore(nativeRequest, current.profile, PROVIDER, { headerEffort }); }
              catch (err) { throw Object.assign(new BackendError('invalidRequest'), { diagnostic: { reason: err?.message } }); }
              canonicalCompaction = isCompaction(nativeRequest, path, nativeTurnHeaders(nativeRequest, headers));
            }
            // Ordinary unproven requests use strict text conversion without
            // starting native. Compaction retains its separate read-only path.
            if (route?.daemonSupported && native && (input?.magpie?.option?.(PROVIDER, 'native-tools') ?? true)
                && (hasProof || isCompaction(request, path, headers))) {
              const forwardedHeaders = nativeTurnHeaders(nativeRequest, headers);
              const compact = isCompaction(nativeRequest, path, forwardedHeaders);
              const target = nativeRoute(nativeRequest.model, nativeRequest.reasoning?.effort ?? headerEffort);
              if (target?.daemonSupported) {
                let runtime;
                nativeStage = 'runtime';
                try { runtime = await native.runtime(current, signal); } catch (error) {
                  // A known account refusal is not a daemon startup outage.
                  if (error instanceof BackendError && ['verification', 'expired', 'cooldown', 'binding'].includes(error.code)) throw error;
                  // A silent downgrade to the text path is what turned a stale
                  // native install into "502 after 3m": log the outage shape so
                  // the fallback is visible in the host log.
                  const safe = value => typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : undefined;
                  const reason = value => typeof value === 'string' ? value.replace(/[^A-Za-z0-9 _.:/=()-]/g, '').slice(0, 200) : undefined;
                  const shape = { name: safe(error?.name), code: safe(error?.code), causeCode: safe(error?.cause?.code),
                    cause: reason(error?.cause?.message), root: reason(error?.cause?.cause?.message ?? error?.cause?.cause) };
                  console.warn('[chatgpt-web] native_startup_failure ' + JSON.stringify(shape));
                  try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'error',
                    message: 'nativeStartupFailure ' + JSON.stringify(shape) } }); } catch {}
                  nativeOutage = 'startup-failed';
                }
                // Cancellation is not a startup failure eligible for fallback.
                signal?.throwIfAborted();
                const payload = { ...nativeRequest, model: target.model,
                  ...(target.effort ? { reasoning: { ...nativeRequest.reasoning, effort: target.effort } } : {}),
                  ...(path.endsWith('/responses/compact') && nativeRequest.stream === undefined ? { stream: false } : {}) };
                if (compact && runtime?.compaction) {
                  // Header/path-only compaction without proof remains read-only.
                  preflight = false;
                  nativeStage = 'compaction';
                  return await runtime.compaction(payload, forwardedHeaders, signal, path);
                }
                if (!compact && hasProof && runtime && await runtime.health(signal)) {
                  const home = native.home?.(current) ?? null;
                  const log = (event, error) => {
                    // console.warn reaches app.log even when the app-log API is absent.
                    try { console.warn('[chatgpt-web] ' + event + ' ' + (error?.code ?? '') + ' ' + (error?.message ?? '')); } catch {}
                    try {
                      const pending = input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'warn',
                        message: event + ' ' + (error?.message ?? '') } });
                      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
                    } catch { /* logging must never fail a turn */ }
                  };
                  // Opt-in: only the items the page does not already hold.
                  const delta = await createNativeDelta({ home, body: payload, log, generation: runtime.generation,
                    conversation: threadId => runtime.conversation?.(threadId, signal) ?? null });
                  if (delta.applied) {
                    try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'info',
                      message: 'nativeDelta ' + JSON.stringify({ saved: delta.saved, sent: delta.sent }) } }); } catch {}
                  }
                  // Native submissions are verbatim; apply the same tool-schema
                  // compaction the text path uses before the browser sees them.
                  const fitted = fitNativeInput(delta.body, target.model.slice('chatgpt-web/'.length));
                  // Counts only: no prompt, tool or schema text. One line per turn
                  // is enough to tell whether the Library block was stripped and
                  // how much text the composer will actually receive.
                  try {
                    await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'info',
                      message: 'nativeFit ' + JSON.stringify({ model: target.model,
                        composerChars: fitted.estimate.composerChars,
                        composerTokens: fitted.estimate.composerTokens,
                        inputChars: fitted.estimate.inputChars,
                        inputTokens: fitted.estimate.inputTokens,
                        instructionsTokens: fitted.estimate.instructionsTokens,
                        libraryInstructionsOmitted: fitted.estimate.libraryInstructionsOmitted,
                        toolCount: fitted.estimate.toolCount, imageCount: fitted.estimate.imageCount,
                        toolCompaction: fitted.estimate.toolCompaction }) } });
                  } catch { /* logging must never fail a turn */ }
                  if (fitted.estimate.toolCompaction) {
                    try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'info',
                      message: 'nativeToolCompaction ' + JSON.stringify(fitted.estimate) } }); } catch {}
                  }
                  // Lossless local copy of every turn; failures never break the turn.
                  const recorder = createTurnRecorder({ home, body: fitted.body, historyRecords, log });
                  recorder?.recordRequest();
                  preflight = false;
                  nativeStage = 'response';
                  // Once submitted, never replay through text: tools may have run.
                  let upstreamResponse = await runtime.responses(fitted.body, forwardedHeaders, signal);
                  upstreamResponse = delta.tap(upstreamResponse);
                  if (recorder) upstreamResponse = recorder.tapResponse(upstreamResponse);
                  return adaptResponsesStream(await preserveNativeVerification(upstreamResponse, signal), request);
                }
                if (!compact && hasProof && runtime && !nativeOutage) {
                  // The daemon exists but is not accepting turns (restart,
                  // tunnel down, browser lost). Replaying the same 400+ tool
                  // turn through the text route can only fail the context
                  // check, so report the outage instead of masking it.
                  nativeOutage = 'unhealthy';
                  try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'error',
                    message: 'nativeDaemonUnhealthy ' + JSON.stringify({ model: target.model }) } }); } catch {}
                }
                // Unprovisioned accounts (runtime === null) keep the text route:
                // no native daemon exists yet, so there is nothing to report.
                // A proven turn that lost its daemon also keeps the text route,
                // but only if that route can actually carry it. The text
                // preflight decides below; when it rejects, the failure is
                // reported as the native outage it really was instead of the
                // misleading "context ceiling" the browser never reached.
                if (!compact && hasProof && nativeOutage) {
                  try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'info',
                    message: 'nativeOutageTextAttempt ' + JSON.stringify({ reason: nativeOutage, model: target.model }) } }); } catch {}
                }
              }
            }
            preflight = false;
            const compact = canonicalCompaction ?? isCompaction(request, path, headers);
            if (path.endsWith('/responses/compact') && request.stream === undefined) request.stream = false;
            const fallbackHeaders = new Headers(headers);
            const fallbackRoute = nativeRoute(request.model, request.reasoning?.effort ?? headerEffort);
            const effort = request.reasoning?.effort ?? headerEffort ?? fallbackRoute?.effort ?? (route ? route.slug.endsWith('-pro') ? 'max' : route.slug.endsWith('-instant') || route.slug.endsWith('-luna') ? 'low' : 'high' : undefined);
            return await textFallback(request, compact, text => {
              // Text conversion preserves fixed Pro effort; the browser picker
              // consumes this header, not reasoning_effort in the body.
              const textEffort = text.reasoning_effort ?? effort;
              if (textEffort) fallbackHeaders.set('x-magpie-effort', textEffort);
              return loader.fetch(`${API}/messages`, {
                body: JSON.stringify(text), headers: fallbackHeaders, signal,
              });
            }, signal);
          }
          const prepared = prepare(request, init.headers ?? (resource instanceof Request ? resource.headers : undefined));
          let inputEstimate = estimatePreparedInput(prepared);
          // Escalate only as far as needed: level 8 keeps names plus required keys, which is the
          // last shape that still lets the model pick an action before the host validates it.
          for (const level of [1, 2, 3, 4, 5, 6, 7, 8]) {
            if (!prepared.tools?.length || prepared.promptTools?.length === 0 ||
                inputEstimate.inputTokens < Math.floor(inputEstimate.contextLimit * 0.5)) break;
            prepared.promptTools = compactToolDefinitions(prepared.tools, level);
            prepared.toolCompaction = { level, toolCount: prepared.tools.length, exposedToolCount: prepared.tools.length };
            prepared.prompt = compile(prepared);
            inputEstimate = estimatePreparedInput(prepared);
            if (inputEstimate.inputTokens < Math.floor(inputEstimate.contextLimit * 0.95)) break;
          }
          prepared.usageEstimate = inputEstimate;
          assertPreparedInputFits(prepared, inputEstimate);
          preflight = false;
          signal = init.signal ?? (resource instanceof Request ? resource.signal : undefined);
          const visibleTurns = input?.magpie?.option?.(PROVIDER, 'visible-turns') ?? false;
          upstream = await bridge.open({ method: 'complete', auth: current, profileRoot, ...prepared, visibleTurns }, signal);
          const headers = { 'x-magpie-sign-in': 'kept', 'cache-control': 'no-store' };
          if (upstream.metadata?.route) headers['x-chatgptweb-route'] = upstream.metadata.route;
          if (upstream.metadata?.degraded) {
            await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'info', message: 'observationDegraded', extra: { ...upstream.metadata } } });
          }
          if (request.stream === false) {
            const frames = [];
            let bytes = 0;
            for await (const frame of upstream) {
              signal?.throwIfAborted();
              bytes += Buffer.byteLength(JSON.stringify(frame));
              if (bytes > 8 << 20) throw new BackendError('protocol');
              frames.push(frame);
            }
            if (!frames.length) throw new BackendError('empty');
            const translated = translate(frames, prepared);
            const message = await reconstruct(translated);
            upstream.close();
            return Response.json(message, { headers });
          }
          // Bridge.open returns a head before the browser has produced anything.
          // Await actual data so an immediate logout can still set HTTP headers.
          const iterator = upstream[Symbol.asyncIterator]();
          const first = await iterator.next();
          signal?.throwIfAborted();
          if (first.done) throw new BackendError('empty');
          if (first.value?.type === 'error') throw backendFrameError(first.value);
          async function* frames() {
            try {
              yield first.value;
              for (;;) {
                const next = await iterator.next();
                if (next.done) return;
                yield next.value;
              }
            } finally { await iterator.return?.(); }
          }
          const translated = translate(frames(), prepared);
          const encoder = new TextEncoder();
          const body = new ReadableStream({
            async pull(controller) {
              try {
                signal?.throwIfAborted();
                const next = await translated.next();
                if (next.done) {
                  controller.close();
                  upstream.close();
                } else {
                  controller.enqueue(encoder.encode(next.value));
                }
              } catch (error) {
                if (signal?.aborted) controller.error(signal.reason);
                else { controller.enqueue(encoder.encode(errorEvent(error))); controller.close(); }
                upstream.close();
              }
            },
            async cancel() {
              upstream.close();
              await translated.return();
            },
          });
          return new Response(body, { headers: { ...headers, 'content-type': 'text/event-stream' } });
        } catch (failure) {
          upstream?.close();
          if (nativeStage && !(failure instanceof BackendError)) {
            const safe = value => typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : undefined;
            const frames = [...String(failure?.stack ?? '').matchAll(/([A-Za-z0-9_-]+\.m?js):(\d+):\d+/g)]
              .slice(0, 4).map(match => `${match[1]}:${match[2]}`);
            console.warn('[chatgpt-web] native_request_failure ' + JSON.stringify({ stage: nativeStage,
              name: safe(failure?.name), code: safe(failure?.code), causeCode: safe(failure?.cause?.code),
              aborted: signal?.aborted === true, frames }));
          }
          const cancelled = signal?.aborted === true;
          let error = cancelled
            ? new BackendError('upstream')
            : failure instanceof BackendError ? failure : new BackendError('upstream');
          // A proven turn never reaches the browser text ceiling on its own
          // merits: it is a 400+ tool catalogue that only fits the native
          // composer. When the daemon was down for this turn, that rejection is
          // an outage, not a context limit the user can act on.
          if (!cancelled && nativeOutage && error.code === 'contextLength') {
            const usage = error.usage;
            console.warn('[chatgpt-web] native_outage_text_rejected ' + JSON.stringify({ reason: nativeOutage, usage }));
            try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'error',
              message: 'nativeOutageTextRejected ' + JSON.stringify({ reason: nativeOutage, usage }) } }); } catch {}
            error = new BackendError('nativeUnavailable', { values: { reason: nativeOutage } });
          }
          if (preflight) {
            const usage = error.code === 'contextLength' && error.usage;
            console.error(JSON.stringify({
              event: 'preflightRejected',
              shape: requestShape(request, error.code, error.diagnostic),
              ...(usage ? { usage } : {}),
            }));
            try { await input?.client?.app?.log?.({ body: { service: PROVIDER, level: 'error', message: 'preflightRejected ' + JSON.stringify(requestShape(request, error.code, error.diagnostic)) } }); } catch {}
          }
          return Response.json({ error: { type: errorType(error), ...error.toJSON() } }, { status: error.status, headers: error.headers });
        }
      },
    };
    return loader;
  };
}

// Structural diagnostics only: never record prompts, schemas, tool names or credentials.
export function requestShape(request, code, definitionFailure) {
  const schemaKeys = new Set();
  let nodes = 0;
  const walk = (value, depth = 0) => {
    if (++nodes > 10000 || depth > 32 || !value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (['$schema', '$id', '$ref', 'format', 'pattern', 'nullable', 'readOnly', 'writeOnly', 'deprecated', 'prefixItems', 'unevaluatedProperties', 'dependentRequired'].includes(key)) schemaKeys.add(key);
      if (child && typeof child === 'object') walk(child, depth + 1);
    }
  };
  const tools = Array.isArray(request?.tools) ? request.tools : [];
  for (const tool of tools) walk(tool?.input_schema ?? tool?.function?.parameters);
  return { code, definitionFailure, hasModel: typeof request?.model === 'string', messagesArray: Array.isArray(request?.messages),
    messageCount: request?.messages?.length ?? null, roles: [...new Set((Array.isArray(request?.messages) ? request.messages : []).map(m => ['user','assistant','system','tool'].includes(m?.role) ? m.role : 'other'))],
    contentTypes: [...new Set((Array.isArray(request?.messages) ? request.messages : []).flatMap(m => Array.isArray(m?.content) ? m.content.map(b => ['text','image','tool_use','tool_result','thinking','redacted_thinking','tool_reference'].includes(b?.type) ? b.type : 'other') : [typeof m?.content]))],
    toolCount: tools.length, missingInputSchemas: tools.filter(t => !t?.input_schema).length,
    functionWrappedTools: tools.filter(t => !!t?.function).length, schemaKeywords: [...schemaKeys].sort(),
    choiceType: ['auto','any','tool','none'].includes(request?.tool_choice?.type) ? request.tool_choice.type : typeof request?.tool_choice };
}
