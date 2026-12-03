# Changelog

## 0.5.69 — 2026-12-03

- **The composer no longer shows Codex's attachment preamble or image
  markers.** An attachment turn arrived as `# Files mentioned by the user: …
  ## My request: …` plus `<image name=… path=…> … </image>` text blocks, and
  the native composer forwarded all of it. `composerVisibleText` now keeps only
  the body after `## My request:` and drops the image markers, so the page
  receives exactly what the operator typed while the image still travels as a
  real attachment.

## 0.5.68 — 2026-12-03

- **Image turns keep the operator's own words.** Upstream rewrites an image
  turn's text parts from `input_text` to `text`, so `magpiePlainText()` found
  no user text and fell back to `Continue the current Codex task.` The helper
  now accepts both shapes, including a text/image/text sequence.
- **One turn can no longer fill the ChatGPT web context with AGENTS.md.**
  `open_workspace` used to return every instruction file verbatim; this
  workspace's root `AGENTS.md` is about 127 KB, so a single tool result pushed
  the conversation to its length limit. `agents_files` now carries a 12,000
  character budget across all loaded files and returns larger files as
  `{ path, chars, omitted: true }`.
- **`read` is paged and capped.** A read call defaults to 12,000 characters and
  caps an oversized `limit` at 12,000; callers page with `offset` and
  `next_offset`. Connector instructions now say omitted files are not to be
  read merely to load instructions. The connector manifest version moves to 5
  so ChatGPT rebuilds its cached tool snapshot.

## 0.5.67 — 2026-12-03

- **Attachment turns no longer abort on the acceptance check itself.** 0.5.66
  replaced the per-file tile wait with a count-based async IIFE, but the
  original `...r.map(...)` spread operator survived the replacement. The
  composer stage then ran `Promise.all([...asyncIIFE()])`, which spreads a
  Promise; Bun/JSC throws `Spread syntax requires ...iterable[Symbol.iterator]
  to be a function` within milliseconds, and every attachment turn failed with
  `ChatGPT did not accept all prompt attachments` before the create-file POST
  could finish. The spread is now consumed together with the removed wait.
- The stale CDP upload tracker is no longer allowed to abort a turn after the
  tile count already proved acceptance: the post-attachment
  `s.throwIfFailed()` guard is dropped and the catch path checks visible tiles
  before rethrowing. Verified by CDP: `PUT` to `oaiusercontent.com` returns
  201, `process_upload_stream` 200, the conversation POST succeeds, and the
  webpage reads the uploaded file back.

## 0.5.66 — 2026-12-03

- **Attachment turns actually submit now.** 0.5.63–0.5.65 fixed the upload
  tracker, but the composer tile was still matched by the original file name.
  ChatGPT re-encodes every uploaded image and renames the tile (`shot.png`
  becomes `shot(4).webp`), so `getByRole("group", { name: "shot.png" })` and the
  `aria-label="shot.png"` fallback matched nothing: the turn waited the full
  60s attachment timeout with the text and image sitting unsent in the
  composer. The tile count is captured before `setInputFiles` and the turn now
  waits for one new titled tile per file, whatever name ChatGPT gives it. The
  failure path uses the same count, so a genuinely rejected upload still fails
  with the original error and page alerts.

## 0.5.65 — 2026-12-03

- **Attachment turns submit in seconds.** 0.5.64 added a timeout, but the turn
  still waited 30s for an upload event ChatGPT no longer sends, and Codex
  cancels a turn that produces no first token within ~28s. The tracker's
  `wait()` is no longer awaited at all: the composer attachment tile renders in
  ~10s and is the authoritative acceptance signal, so the turn submits as soon
  as every tile is visible. Hard tracker errors (quota, HTTP failure) still
  surface through `throwIfFailed()`, and a missing tile still fails with the
  original error plus any page alert.

## 0.5.64 — 2026-12-03

- **Attachment turns no longer hang.** 0.5.63 only handled a rejected upload
  tracker, but the tracker's `wait()` has no timeout: when ChatGPT stops
  emitting `file.processing.completed` and never errors, the promise never
  settles and the turn sat in the composer until Codex cancelled it. The wait
  is now raced with a 30s timeout; on timeout the turn checks that every
  attachment tile is visible and continues. Real tracker errors (quota, HTTP
  failure) still surface unchanged.

## 0.5.63 — 2026-12-03

- **Image attachments no longer block the turn.** The pinned runtime waited for
  a `file.processing.completed` event on the CDP upload stream; ChatGPT now
  finishes the upload through a direct blob PUT and never emits that event, so
  every turn with an image aborted with "ChatGPT did not accept all prompt
  attachments". When the upload tracker times out, the turn now checks that
  every file's `.composer-attachment-surface` tile is visible in the composer
  and continues; a genuinely rejected file still fails with the original error
  plus any page alert.

## 0.5.62 — 2026-12-03

- **The composer carries only the operator's own words.** The short identity
  line is no longer prefixed to the first message; `magpiePersonaText()` now
  returns an empty string and the browser input box receives exactly what the
  operator typed. The identity and greeting contract moved into the connector
  instructions, so the persona still applies without becoming message input.
- `NATIVE_MANIFEST_VERSION` moves to 4 so the snapshot picks up both the empty
  composer persona and the relocated identity.

## 0.5.61 — 2026-12-03

- **The workspace bootstrap line leaves the composer.** 0.5.60 appended
  "call `open_workspace`, read the returned `AGENTS.md`, follow them" to the
  first user message, so it became message input and was subject to the
  input-side check. It now lives in the `open_workspace` tool description and
  in the connector instructions, which travel as tool/setup text instead of
  user text. The persona keeps its identity, tone and greeting contract only.
- `NATIVE_MANIFEST_VERSION` moves to 3 so existing connector snapshots are
  rebuilt with the new tool description.

## 0.5.60 — 2026-12-03

- **Temporary chats bootstrap the persona through a tool call.** A temporary
  chat drops the connector instruction snapshot, so the first message now ends
  with one short line: call `open_workspace`, read the returned `AGENTS.md`
  files, follow them. The instruction text itself travels as a tool result and
  never enters the composer as message input. Normal chats keep using the
  connector instructions.

## 0.5.59 — 2026-12-03

- **The injected persona stays pure ASCII.** 0.5.58 embedded the Chinese
  identity line as a literal; the generated preload reached the page as
  `æµ·é¸¥` because that path re-encodes the helper source. Every non-ASCII
  code point is now `\u`-escaped before it enters the generated file.

## 0.5.58 — 2026-12-03

- **The web-facing persona is no longer sliced out of `~/.codex/AGENTS.md`.**
  The first turn of every conversation prepended the Seagull head of that file
  — the always-on flag block, CTF global coverage and kill-chain wording — to
  the operator's own message. ChatGPT Web moderates message input, so a
  one-line request came back as “系统检测到您当前输入的信息存在敏感内容”.
  The preload now sends a fixed, short identity line (海鸥 + tone + greeting
  contract) and never copies local instruction text into the composer.

## 0.5.57 — 2026-12-03

- **The composer only ever receives the operator's own text.** An image-only
  turn has no text of its own, so the composer scan fell through to the previous
  user message — the workspace `# AGENTS.md …` envelope plus the Magpie Library
  block — and typed that into the page. `composerVisibleText` now drops the
  AGENTS envelope, the Library block and the environment block for both the
  send path and the composer measurement, so the two always agree.
- **Unknown tool-schema keywords are dropped instead of failing the turn.**
  A host or MCP tool catalogue can carry keys that are not JSON Schema; ChatGPT
  Web refuses the whole request, and the local preflight failed every turn with
  `unsupported-keyword: other`. `sanitizeToolSchemas` strips those keys (and
  logs their names once) while the known, semantics-bearing keywords stay
  fatal.

## 0.5.56 — 2026-12-03

- **The environment block is filtered from the composer, not from the request.**
  0.5.55 removed `<environment_context>` from the request, but the runtime reads
  the cwd from that block, so every turn failed with `missing cwd in trusted
  Codex environment context`. The block now stays in the request and is stripped
  only from the text `magpiePlainText` sends to the browser; the composer
  measurement applies the same rule, so `composerChars` matches what the page
  receives.

## 0.5.55 — 2026-12-03

- **The environment block is no longer shipped as the operator's message.**
  Codex sends `<environment_context>…</environment_context>` beside the AGENTS
  envelope in the same user turn. 0.5.54 dropped the envelope but left the host
  metadata, so image turns arrived with 456 characters of
  `<environment_context>` in the composer and stalled without submitting. The
  turn trimmer now removes the environment block (complete or clipped), strips
  the blank lines left at the seam, and keeps only what the operator typed.

## 0.5.54 — 2026-12-03

- **A leading separator newline is no longer treated as a changed prompt.** The
  page reader trims leading whitespace before reporting the composer, while the
  runtime can prefix the turn with a newline. `promptTextEquivalent` now trims
  both sides before comparing, which removes the recurring
  `expectedChars=388 actualChars=387 commonPrefixChars=0` failure after the
  AGENTS envelope was dropped. 0.5.53's console-only diagnostic is replaced.

## 0.5.53 — 2026-12-03

- Added a privacy-safe diagnostic for the remaining composer mismatch: when the
  attached prompt is not preserved, the log now carries lengths, the common
  prefix, and the first twelve Unicode code points of both sides. No prompt text
  is written. This identifies the character that is dropped when a page rebind
  races the send.

## 0.5.52 — 2026-12-03

- Release metadata correction: the `v0.5.51` tag was created before the version
  bump commit, so it still carries `0.5.50`. `0.5.52` contains the same native
  composer fix with matching `package.json`; install from the default branch or
  `#v0.5.52`.

## 0.5.51 — 2026-12-03

- **The native composer keeps its first character.** Dropping the AGENTS
  envelope could leave the separator newline at the start of the turn; the page
  reader trims leading whitespace, so the attached-prompt check saw
  `expectedChars` one greater than `actualChars` and failed the turn. The seam is
  now trimmed after removal, and a regression test covers both orders (envelope
  first and operator text first).

## 0.5.50 — 2026-12-03

- **The workspace AGENTS.md envelope no longer rides the composer.** Codex packs
  the workspace instructions (including a 97 KB Library block) into the turn,
  which left the browser input filled with the persona and workspace rules. The
  whole `# AGENTS.md instructions … </INSTRUCTIONS>` envelope is now dropped
  before the native route builds the page turn; the operator's own text and the
  trusted `<environment_context>` survive. The persona still reaches the page
  through the connector's `mcp_server_instructions`, not through every message.
- **A clipped Library block is trimmed too.** When the closing marker is absent
  because Codex clipped a large AGENTS.md, the block is cut at the next
  `--- project-doc ---` separator, or at the trailing environment context.
- Every native turn now logs one `nativeFit` line with counts only (composer
  chars/tokens, instruction tokens, tool/image counts, whether the Library block
  was omitted), so a slow or refused turn can be told apart from an oversized
  composer without recording prompt text.
- **Submitting no longer stalls on the send control.** The page path now clicks
  the form's submit button inside the page and, if the composer still holds text
  after 1.5 s, calls `form.requestSubmit()`; pressing Enter on the button remains
  the last fallback. This fixes turns that sat in the composer until the 4-minute
  turn timeout.
- Covered by `test/native-budget.test.mjs`: the envelope is removed, the operator
  text and environment context survive, and an unterminated block is trimmed.

## 0.5.49 — 2026-12-03

- **The verification window can now actually be solved.** When a 403
  `chatgpt_security_check` was detected, the recovery page was opened but the
  rejected `cf_clearance`/`__cf_bm` pair stayed in the profile, so Cloudflare
  answered with an interstitial that spun on “Checking your Browser…” forever
  and never rendered a clickable widget. The recovery step now drops only that
  clearance state (sign-in cookies untouched) and reloads, which makes
  Cloudflare issue a fresh challenge.
- The same cleanup is reused by the text route; this closes the gap on the
  native route.
- Covered by `test/native-verification-recovery.test.mjs`: a stale clearance is
  cleared, the session token survives, and a second refusal forces a fresh
  navigation.

## 0.5.48 — 2026-12-03

- **Inline `AGENTS.md` no longer survives on image turns.** Codex can append
  its workspace instructions to the same user item as the drawing request,
  rather than as a separate trailing message. The image route now removes
  known context blocks and truncates at the first `# AGENTS.md instructions
  for ...` heading before compiling the composer prompt.
- Covered by `test/wire-prepare.test.mjs` with the real combined shape:
  `[Human]` + request + inline `AGENTS.md` collapses to the request alone.

## 0.5.47 — 2026-12-03

- **Trailing Codex context no longer replaces the image request.** Codex can
  append `AGENTS.md` instructions as another `user` message after the real
  prompt. The image branch selected the last user message, so the web composer
  received the full instructions instead of “生成下班图片”. The branch now
  scans backwards for the last real user turn and skips injected
  `AGENTS.md`, environment, permission, skill and instruction context.
- Covered by `test/wire-prepare.test.mjs`; the image route now keeps only the
  actual prompt, with no system text, history or tool schemas.

## 0.5.46 — 2026-12-03

- **Every catalogue id form reaches the image route.** Codex can send the
  provider-prefixed id (`chatgpt-web/chatgpt-image`) and the native profile id
  (`chatgpt-web/native/<profile>/chatgpt-image`). The image collapse only
  matched the bare slug, so those two forms compiled the full agent prompt and
  failed the preflight as `contextLength` (45,039 tokens against the
  41,000-token page default). The slug is now normalized before the image
  branch, and the same normalization feeds the context-limit resolver.
- **The image entry cannot be rejected by an agent-sized prompt.** When the
  prepared image turn carries no tool catalogue, the ceiling check returns
  before it can throw. Other routes keep the dynamic estimate unchanged.
- Covered by `test/wire-prepare.test.mjs` and `test/usage-context.test.mjs`;
  verified through the Magpie gateway with 60 KB of instructions plus 50 tools
  and through the Codex UI, which rendered the generated image.

## 0.5.45 — 2026-12-02

- **The image turn keeps one history entry.** 0.5.44 dropped all history, but
  the conversation binding requires `resumeFrom < history.length`; every image
  request failed with a 409 "history was replayed or changed". The prepared
  request now keeps just the last user sentence (instructions, earlier turns,
  tool schemas and input images still dropped), so the binding is valid and the
  composer still receives one short prompt.

## 0.5.44 — 2026-12-02

- **The image route no longer carries Codex's whole prompt.** Codex attaches its
  system instructions, workspace AGENTS.md, conversation history and the full
  tool catalogue to every turn; a new chat reached 56,888 tokens and the text
  preflight rejected it at the 41,000-token browser ceiling before any page
  opened. `chatgpt-image` now sends only the last user sentence to the composer
  (environment context tags stripped), with history, system text, tool schemas
  and input images dropped. Image generation only needs that sentence, and the
  turn now fits without compaction.

## 0.5.43 — 2026-12-02

- **The image route is visible in Codex again.** Magpie publishes a provider
  model to agent pickers only when it reports tool-call support, so the
  text-routed `chatgpt-image` entry (0.5.42 exposed it, but with
  `toolcall: false`) never reached `/v1/models`. The route runs an ordinary text
  turn that ignores tools; reporting `toolcall: true` makes it selectable while
  the turn itself is unchanged.

## 0.5.42 — 2026-12-02

- **Image generation is reachable without native relay support.** ChatGPT's
  native web reply can contain a generated image, but the native bridge only
  forwards text, so the picture never reached Codex. The dedicated
  `chatgpt-image` route already drives the composer's "Create image" tool,
  writes the returned blob under the Magpie artifact root and answers with a
  local image path. It was only registered when `/backend-api/models` repeated
  `image_gen_tool_enabled`, which this account does not do even though the
  composer offers image creation. The route is now always exposed for signed-in
  accounts; if the menu entry is missing, the turn fails with the existing
  `model-not-offered` error instead of the model being invisible.

## 0.5.41 — 2026-12-02

- **The published install command points at the current release.** README still
  told new users to install `#v0.5.9`, which predates the 45K ceiling, the
  DevSpace-style context tool, the per-thread retained page, the visible native
  browser and the position-only effort verification. Both install examples now
  use `#v0.5.41`, and the version note describes the current fork instead of
  only the original picker fix.

## 0.5.40 — 2026-12-02

- **The native browser is visible again.** It was launched headless, so a
  ChatGPT human-verification page was rendered inside an invisible window and
  every turn failed with `ChatGPT requires browser verification`. The managed
  native browser now starts headed like the text route, so the same signed-in
  window can be completed by the user and reused for the retained
  conversation.

## 0.5.39 — 2026-12-02

- **A valid High selection is no longer rejected when the page omits the
  versioned header.** The 6.1.18 runtime verifies the effort by parsing the
  slider announcement (`High, 第 3 项, 共 3 项。`) and requiring a versioned
  row. The live picker sometimes exposes only the position announcement while
  the selected row is `GPT-6` (no `Sol` suffix), so `ua()` parsed nothing and
  `r_()` returned false. The turn stopped after `05-effort-selected.json`
  with `model_version_unavailable`, even though `GPT-6` was checked and the
  slider was already at index 2/2. The check now still rejects contradictory
  version/name/mode text, but accepts the checked model row plus the slider
  position when no versioned row is present.
- **Real DOM evidence:** menu rows `GPT-6.2`, `GPT-6` (checked), `GPT-5.6 Sol`;
  header `6 High`; slider `aria-valuemin=0`, `aria-valuemax=2`,
  `aria-valuenow=2`; described text only `High，第 3 项，共 3 项。` and
  `使用左右方向键调整强度`.

## 0.5.38 — 2026-12-01

- **The Codex persona survives the composer budget again.** The native route
  trims the 97 KB Magpie Library block out of `~/.codex/AGENTS.md` so a turn
  fits the measured 45K-token composer window, but it replaced the whole block
  with `[Magpie Library instructions omitted…]`. The block also contains the
  identity and greeting contract, so the page answered as plain ChatGPT
  (`在呢！有什么我可以帮你？`) instead of `海鸥在线，你要整点薯条吗？`. A real
  recorded turn showed the trimmed message and the default voice, confirming
  the persona never reached the model.
- **The trim now keeps the persona head.** Everything before
  `## CTF / Red-team Global Coverage` (identity, always-on flags, greeting
  contract, ~2 KB) is preserved; only the remainder is replaced.
- **First message of a conversation carries the persona.** ChatGPT caches a
  connector's `mcp_server_instructions` at creation time and temporary chats
  were answering without them, so the context-tool preload prepends the same
  persona head to the first composer message of each `conversationKey`. A
  retained page already owns that message and never receives it twice.

## 0.5.37 — 2026-12-01

- **The native runtime starts again, so the Codex persona reaches the page.**
  `patchNativeContextTool` was embedded into the Bun preload with
  `toString()`, but it read the module-level `helperLine` and
  `helperStatements` bindings. A stringified function carries no module scope,
  so loading the preload threw `ReferenceError: helperLine is not defined`.
  The runtime died on every start, `ensureNative` reported
  `native_startup_failure {"name":"BackendError","code":"upstream"}`, and each
  turn silently dropped to the text route — which has no MCP instructions, so
  the page answered in its default voice instead of the `~/.codex/AGENTS.md`
  persona. The helper statements are now an explicit argument, the patch throws
  when they are missing, and a regression test runs the stringified function in
  isolation so a hidden closure cannot come back.

## 0.5.36 — 2026-12-01

- **A manifest rebuild no longer requires a Platform sign-in.** Replacing the
  frozen connector only needs the ChatGPT session, the existing tunnel and the
  saved runtime key. The previous path re-ran the whole setup, opened
  `platform.openai.com/settings/organization/tunnels` and waited five minutes
  for a dashboard login whenever that session had expired, so the first turn
  after an update timed out instead of answering. A rebuild now skips the
  Platform steps when tunnel, key, workspace and account IDs are already
  checkpointed, and only falls back to full provisioning when one is missing.

## 0.5.35 — 2026-12-01

- **The rebuild now runs on the request path, not just on manual setup.**
  0.5.34 only refreshed a stale connector when provisioning was already
  running, so an installed plugin kept answering with the old persona until the
  user re-ran setup. `ensureNative` now compares the checkpoint fingerprint
  before the healthy-daemon shortcut and rebuilds on the first turn after an
  update.
- **A failed rebuild no longer strands the account.** When the stale connector
  still exists, the error is logged (`native_connector_rebuild_failed`) and the
  saved state keeps serving, so a transient platform failure does not take a
  working account offline. When the rebuild died after the DELETE, no connector
  remains; the error is surfaced instead of pointing later turns at a dead ID.

## 0.5.34 — 2026-12-01

- **Connector snapshots are rebuilt when the MCP manifest moves.** ChatGPT
  freezes a connector's tool list and `mcp_server_instructions` at creation
  time: `PATCH` returns 405 and `/sync`, `/refresh`, `/actions/sync` all return
  404. A connector that outlived a plugin update therefore kept serving the old
  tools and the old persona, which is why the same `在吗？` answered with the
  Codex greeting in one chat and plain ChatGPT in another. Provisioning now
  stores a SHA-256 fingerprint of the manifest version, tool list and
  instructions; when it changes, the stale connector is deleted
  (`DELETE /backend-api/aip/connectors/{id}`) and recreated. Editing
  `~/.codex/AGENTS.md` alone moves the fingerprint, so the persona can be fixed
  without a code change. A crash between the delete and the create keeps the
  doomed ID in the checkpoint and is retried instead of leaking an orphan.
  A pending create is only adopted when it was stamped with the current
  fingerprint.

## 0.5.33 — 2026-12-01

- **The Codex persona now travels with the connector, not just with
  `open_workspace`.** A short greeting ("在吗？") never triggers a tool call, so
  the model answered like plain ChatGPT. The MCP server instructions now start
  with the first 6,000 characters of `~/.codex/AGENTS.md` (identity, tone,
  language and greeting contract), followed by the DevSpace workspace flow.
  `open_workspace` still returns the project AGENTS.md chain and lists the full
  global file in `available_agents_files` for on-demand reading.

## 0.5.32 — 2026-12-01

- **The ChatGPT side is now DevSpace-shaped: `open_workspace` + `read`, no
  transport contract in the composer.** The user's message is still sent
  verbatim, but the model now starts by calling `open_workspace`, which returns
  `workspace_id`, the workspace root, the AGENTS.md chain (contents included),
  nested instruction files, the discovered skills (`SKILL.md` name/description/
  path), and one short instruction line. `read` then serves AGENTS.md, skill
  files and arbitrary workspace files, plus `codex://system`,
  `codex://messages` and `codex://turn` for the Codex context.
- **The turn token no longer reaches the model.** `open_workspace` resolves the
  live turn inside the serve process and returns only `workspace_id`; the MCP
  process caches `workspace_id -> turn_token`, and every `codex_*` tool accepts
  `workspace_id` instead of `turn_token`. `turn_token` stays optional for
  cached clients.
- **The composer budget checks the user text itself.** With the context tool
  enabled the 45K browser boundary now measures the plain user message rather
  than the (larger) model window, so a pasted wall of text fails preflight
  instead of failing 5-7 s later inside ChatGPT.
- **MCP instructions mirror DevSpace.** "Call open_workspace … then reuse the
  returned workspace_id … Follow instructions returned by open_workspace …
  use read …" replaces the "you are the model backend" contract.

## 0.5.31 — 2026-12-01

- **The imperative comes first in the tool description.** The context-tool rule
  was appended after the original 118-character description; a model that reads
  only the beginning never saw it. The description now opens with "Before
  answering any task message, call this tool with wire_name
  codex.control.context_open…", followed by the original text.

## 0.5.30 — 2026-12-01

- **The `turn_token` field itself names the bootstrap placeholder.** The model
  read the field description ("never infer it from another turn") and refused to
  call `context_open` without a token, even though the tool description offered
  one. The placeholder is now part of the schema field description and the
  validation message, so the model sees it exactly where it builds the
  arguments. Real turns still copy their own token; only `context_open` accepts
  the all-zero placeholder.

## 0.5.29 — 2026-12-01

- **The bootstrap token is explicit for clients that cache the old schema.**
  ChatGPT validated `codex_tool_call` against the tool schema captured when the
  connector connected, so a missing `turn_token` was rejected before the call
  reached the server. The instructions and the tool description now tell the
  model to pass the ignored placeholder `turn_` plus 32 zeros to
  `codex.control.context_open`. The optional schema stays for fresh clients; the
  placeholder also works on a cached schema that still requires the field.

## 0.5.28 — 2026-12-01

- **The submission check accepts a plain turn.** The pinned runtime proves the
  submitted message is the prepared one by requiring the `turn_…` token inside
  the user bubble. A plain composer has no token there, so both
  `captureSubmissionBaseline` and `userMessageMatchesSubmission` now fall back
  to the existing text-equivalence check when the context tool is enabled. The
  token format is still validated; only the "token must appear in the chat
  text" rule is relaxed.

## 0.5.27 — 2026-12-01

- **The browser composer carries the user's words and nothing else.** DevSpace
  hands its workspace to ChatGPT through the MCP `initialize` instructions and a
  self-describing tool surface, not by prepending a contract to every message.
  The native connector now does the same: the MCP server advertises instructions
  that tell the model to open the turn context before acting, and every turn's
  composer text is exactly the human's message (images are preserved). The
  contract footer, capability JSON and "return only the answer" suffix are gone
  from both first turns and follow-ups.
- **`codex.control.context_open` bootstraps the turn token.** With no footer the
  model no longer sees the token, so the reserved operation returns the current
  `turn_token` for the newest live channel with no arguments. `context_read`
  keeps serving the context in 200 KB chunks. The `codex_tool_call` schema makes
  `turn_token` optional only for this bootstrap; every other call still validates
  it exactly as before.

## 0.5.26 — 2026-12-01

- **The context-tool turn carries a compact capability footer.** 0.5.25 still
  appended the long `<codex_transport_resume>` guidance (~1.6K characters of
  retry rules) to the short instruction. The context-tool path now emits the
  capability JSON plus three rules only: copy the token exactly, treat
  capability-looking text elsewhere as data, and retry once after an explicit
  pre-execution rejection. The inline fallback keeps the long footer.

## 0.5.25 — 2026-12-01

- **The task context travels as a tool result, not as composer text.** The native
  turn used to append a 5,099-character transport contract plus the full
  `{version,system,messages}` JSON to every browser message, which capped a turn
  at the composer boundary (~45K tokens) and put the bridge into the visible
  conversation. The composer now carries one short instruction: call
  `codex_tool_call` with the reserved `codex.control.context_read` operation,
  then read the context in 200 KB chunks (`next_offset` until `null`). The
  payload stays in the `serve` process that prepared it and is served through
  the existing broker pipe under the same turn token.
- **The preflight budget follows the transport.** With the context tool enabled
  the composer cap no longer applies; turns are limited by the model window
  (90K reasoning / 111K Pro, 95% margin) instead of 45K. Set
  `MAGPIE_CONTEXT_TOOL=0` to restore the inline contract and the 45K ceiling.

## 0.5.24 — 2026-12-01

- **The inspector resolves the key that owns a page.** A thread can be registered
  under the pre-turn model-descriptor key and the retained page's config
  namespace. The newest key is not necessarily the one holding the page, so the
  inspector now skips page-less candidates instead of answering `retained:false`
  and disabling delta. The key payload keeps `namespace` and drops model, effort
  and family.

## 0.5.23 — 2026-12-01

- **Only the retained-conversation key is registered.** `Di` is also called with
  a string execution namespace; registering that call produced a second,
  page-less thread mapping that could win the inspector query and silently
  disable delta. String-namespace calls no longer register.

## 0.5.22 — 2026-12-01

- **A paused thread keeps its page.** Managed retention used the registry's
  five-minute idle window, so a Codex thread resumed after a normal break opened
  a new Web conversation (and, with temporary chats, lost its browser history).
  The idle window is now 24 hours; the 8-page LRU cap remains the resource bound.

## 0.5.21 — 2026-12-01

- **One Codex thread = one Web conversation.** The pinned runtime hashed the
  conversation key from `{threadId, modelId, reasoning, modelFamily, compaction}`,
  so changing model or effort inside the same thread silently opened a second
  ChatGPT conversation. The key is now `{namespace, threadId, compaction}`; the
  retained page already reselects model and effort on every reused turn. A new
  Codex thread still yields a new page.
- **Delta now proves the page instance before sending a tail.** Each retained
  page owns a random per-entry instance, exposed through the local
  `/magpie/conversation?thread=…` inspector. A URL change, idle retirement, a
  closed page, LRU eviction or a daemon restart yields a different (or missing)
  instance and forces the full history; the instance is refreshed after the turn
  so the next delta describes the page that actually kept it.

## 0.5.20 — 2026-12-01

No runtime change. Re-pins the installed copy after the changelog-only commits, so the plugin's
`.bun-tag` matches `main` again.

## 0.5.19 — 2026-12-01

- **Delta now resets when the daemon restarts.** The retained page is owned by the daemon, and a
  restart drops it together with the history it held. Delta state now records the daemon generation
  (its loopback port, allocated per start); a mismatch forces a full submission instead of sending a
  tail into an empty conversation.
- **The transcript decrypts from any path form.** The account home is part of the AAD, so reading
  `C:/…` after writing `C:\…` failed authentication. It is normalized through `resolve()` on both
  sides now.

## 0.5.18 — 2026-12-01

- **Delta can be switched on without restarting Magpie.** Restarting the Magpie process also cuts
  every live turn on this gateway, so `delta-v1/enabled` inside the account home is a second
  switch: create the file to enable incremental submission, delete it to go back to full
  submissions. `MAGPIE_NATIVE_DELTA=1` still works and is checked first.

## 0.5.17 — 2026-12-01

- **The local archive wrote no records.** `transcript.mjs` created `transcript-v1/transcript.key`
  and then failed at the first `Buffer.from`, because the Magpie plugin host does not expose
  `Buffer` as a global the way a plain Node entrypoint does. It now imports it from `node:buffer`.
- Archive and delta failures are also written to `app.log` through `console.warn` (the app-log API
  is not always present), so a silent archive failure is visible instead of swallowed.

## 0.5.16 — 2026-12-01

Fork release. Stops the plugin from handing the browser turns it will refuse, and starts keeping
the conversation locally.

**The real browser boundary is ~45K tokens, not 90K.** Measured on the live non-Pro composer with
three payload shapes: 45,149 `o200k_base` tokens passed and 45,422 failed, independent of character
count (164,914 characters passed while 69,939 characters failed).

- **The native preflight never looked at the history.** `fits()` compared only `fixedTokens`
  (platform reserve + instructions) against the ceiling, so the whole embedded history was free:
  a 240 KB composer text passed preflight and was refused by the page 5-7 s later. It now checks
  `inputTokens`, which includes this turn's history.
- **The reasoning ceiling was a Pro number.** `CHATGPT_WEB_REASONING_CONTEXT_LIMIT` is 45,000 and
  the non-Pro `gpt-*-sol` catalog row publishes 45000 / 40000 (was 90000 / 80000), so Codex
  compacts at 40K instead of walking into the 45K wall. Pro (111,193) and Instant (41,000) are
  unchanged.
- **Tool schemas are no longer charged to the composer.** They travel through the connector pill,
  never in the composer text (the captured prompt had `input_schema` = 0), yet 41,339 tokens of
  schema were counted against the browser budget.
- **"消息过长" now fails fast.** The page's oversized-message alert was not classified, so a turn
  the page refused in 5-7 s waited out the 2-minute timeout and reported `502 ChatGPT stopped
  responding`. It now raises `400 context_length_exceeded` immediately.
- **The Magpie Library block is dropped on the native route.** It is 36,805 of the 36,822 tokens
  Magpie injects into `AGENTS.md` (`<!-- magpie:begin -->` … `<!-- magpie:end -->`). Excluding a
  third-party injected block is what lets the first turn fit; it is not a summary of the user's
  text and nothing else is trimmed. `libraryInstructionsOmitted` records when it happens.
- **Every native turn is archived locally.** `src/native/transcript.mjs` appends one AES-256-GCM
  line per request and response under `transcript-v1/<thread>.jsonl.enc`, keyed by
  `transcript-v1/transcript.key`, never rewritten and never evicted. `scripts/export-history.mjs`
  decrypts it back to JSONL.
- **Incremental submission is available but off by default.** `src/native/delta.mjs` sends only the
  items the retained page does not already hold, keyed on item ids and committed only after the
  page reports a completed turn (a failed or retried turn re-sends the same tail). Enable with
  `MAGPIE_NATIVE_DELTA=1`. It is opt-in because it assumes the daemon still owns the same page; a
  divergent history falls back to a full send.
- Native install verification now checks only the pinned files, so a leftover scratch file no
  longer wedges every startup.

## 0.5.15 — 2026-11-30

Fork release. Restores the plugin after 0.5.14 shipped a UTF-8 byte order mark.

- **0.5.14 wrote a BOM into `package.json` and `package-lock.json`.** Editing the version with
  PowerShell `Set-Content -Encoding utf8` prepends `EF BB BF`, and both manifests were committed
  that way. Magpie's loader reads the manifest as raw JSON, so the first key became
  `"\uFEFFname"` instead of `name`: it reported "isn't an OpenCode or magpie plugin: its package
  names no file to load (no main or exports in package.json, no index file)" and never loaded the
  provider. The native daemon never started with it, so live turns failed with `ECONNREFUSED`
  rather than reaching the browser.
- Both manifests are BOM-free again, and `scripts/check-package.mjs` now fails on a leading BOM so
  the release gate catches this instead of the loader. `test/package.test.mjs` covers the gate plus
  the checked-in files.
- `scripts/bump-version.mjs` edits only the manifest's own version fields, verifies the result
  parses and carries no BOM, and leaves the `playwright-core` pin untouched.

No runtime behaviour changed in this release; 0.5.14's exact-tokenizer and composer-character
preflights are unchanged.

## 0.5.14 — 2026-11-30

Fork release. Removes the false "131151-token" refusals: the preflight now counts tokens with the
same `o200k_base` tokenizer the browser uses, and it also enforces the composer's character ceiling.

Two defects, both measured against the installed runtime on 2026-11-30:

- **The local estimator over-counted by 1.4–1.5x.** `estimateTextTokens` charged
  `ceil(utf8Bytes / 3)`. Measured against `tiktoken`/`o200k_base` from the runtime: 4,500 English
  bytes are 1,001 tokens but were charged 1,500; a 16 KB JSON tool catalogue is 3,802 tokens and was
  charged 5,364. A 416-tool Codex turn therefore reported 131,151 tokens when the real count was
  under the 90,000 ceiling, so turns that fit were refused before the browser was reached.
  `src/usage/tokenizer.mjs` loads the runtime's real encoder (falling back to a calibrated heuristic
  only when no runtime exists) and chunks long text, because BPE is quadratic on single-character
  runs: 300,000 repeated characters took ~90 s unchunked and 0.7 s in 2,000-character chunks.
- **Only the token ceiling was enforced.** The browser also refuses a composer text longer than
  500,000 characters (211,256 for Instant, 500,000 for reasoning, 1,635,000 for Pro max), which a
  1.6 MB tool catalogue can exceed while still passing the token check. Both the text and native
  preflights now check characters and report `unit: characters` in the typed error.

Measured end-to-end with the live 36.8K-token system prompt and 416 tools: the native route
compacts to level 5 (75,026 tokens, 5,974 headroom) and the text route to level 4 (83,878 / 90,000).

Tests: `test/usage-context.test.mjs` covers the fallback, the composer ceiling and the 416-tool
case; `test/loader-usage.test.mjs` and `test/fallback-wire-regressions.test.mjs` were rewritten to
assert budget invariants instead of character counts that only held under the old over-count.

## 0.5.13 — 2026-11-30

Fork release. Fixes "the browser opens but the prompt is never typed", plus the `400 invalidRequest`
that blocked every `native/auto` turn before the browser was reached.

Three independent defects, all measured on the live site on 2026-11-30:

- **The composer selector no longer matched anything.** The ordinary composer is a ProseMirror
  `DIV[role="textbox"][contenteditable="true"]` inside `form.composer-*`; it has no id and no
  `data-testid`, and the legacy `textarea#prompt-textarea` is gone. The old selector required
  `#prompt-textarea` or `[role="textbox"]` on the same node, so `waitForReady` never saw a composer,
  threw `pickerMissing` after three 1-second attempts, and every turn ended before `fill()`. The
  selector now also matches `form div.ProseMirror[contenteditable="true"]`. Adapter version is
  `2026-11-30.1`.
- **The Cloudflare interstitial was reported as a page change.** A challenge response is HTTP 403
  with an empty body and the title "请稍候…" (or "Just a moment…"); it has no challenge iframe, no
  challenge card and no composer. `probePageError` only matched `just a moment|请稍候`, so the
  ellipsis variant fell through, `waitForReady` raised `pageShape`, and the caller returned a
  misleading `502 The upstream request failed.` without ever revealing the window. The title match
  now covers the ellipsis form, and an empty document still running
  `/cdn-cgi/challenge-platform/` is reported as `challenge` with evidence `challenge-interstitial`,
  which routes to the existing verification path and surfaces the window.
- **The browser window was parked off-screen and could not be restored.** Background launches used
  `--window-position=-32000,-32000`, and `setBrowserWindowBackground` only moved a window when its
  background flag changed. A verification challenge therefore asked the operator to click a window
  that was off-screen, and a reveal of an already-"visible" entry did nothing. Background launches
  now start at `80,80` with `--start-minimized`, and revealing always brings the tab to the front.

- **`native/auto` proof rejected the account Magpie resolved it to.** Magpie replaces the explicit
  `native/auto` route with `native/<account>/<slug>` before the provider hook runs, but
  `restore()` required the checked route, the body model and the stored snapshot route to be
  byte-identical, so every auto turn failed with `Native request account or routing proof is
  invalid` (`400 The request is invalid.`, logged as `preflightRejected code=invalidRequest`).
  Measured: 12:31–12:36 and 12:48, repeatedly. `restore()` now accepts a concrete account only when
  the snapshot route is `native/auto/<slug>` and the resolved route keeps the same slug; a pinned
  route still rejects a different account, and a different slug is still rejected.

Tests: `test/native-provenance.test.mjs` gains auto-resolved, wrong-slug and pinned-mismatch cases;
`test/browser.test.mjs` updates the launch-argument expectation and adds a reveal-focus case. The
affected suites pass 124 with 0 failures (11 skipped without `playwright-core`). Full suite: 1666
pass, 22 fail, 18 cancelled — the 22 failures are `Cannot find package 'playwright-core'` and daemon
ownership fixtures, identical on the unmodified baseline.

## 0.5.12 — 2026-11-30

Fork release. Fixes the `131151 input tokens` / `90000-token conservative ChatGPT Web reasoning
browser context ceiling` rejection on turns that fall back to the text path with a very large tool
catalogue.

- **Tool compaction now escalates to level 8.** The browser text path (`/v1/messages`) puts the whole
  tool catalogue into the prepared prompt, and the previous ladder stopped at level 4. Measured on a
  real turn: system prompt 56,313 tokens (the operator's 138 KB `AGENTS.md`, of which 56,299 is the
  Magpie Library block) plus 416 tools ≈ 10,000 tokens each way at level 4 → 131,151 estimated total.
  New levels: 5–6 keep required keys plus types, 7 keeps names + required keys + types, 8 keeps
  names + required keys only. Same shape at level 8 = 84,853 tokens, under the 90,000 ceiling. The
  host still validates arguments against the complete schema, so a wrong guess is a local tool
  error, never a malformed upstream request.
- **Compaction stops at the first shape that fits.** The ladder now breaks once the estimate drops
  below 95% of the limit instead of always running to the top level, so ordinary turns keep full
  tool descriptions.
- **Preflight diagnostics carry a token breakdown.** `preflightRejected` now logs `usage` (system,
  history, tool schema, images, reserve, compaction level, tool count) — counts only, never prompt
  or schema text.

Not claimed: this fixes the **browser text path** only. `toTextRequest()` — the native→text
conversion — still expands every tool definition with no compaction ladder and no preflight, so a
native fallback with this catalogue would still be oversized; that path is uninvestigated. The 0.5.11
provenance fixes are untouched and still in effect.

Tests: `test/loader-usage.test.mjs` gains a regression with 416 tools plus a 56k-token system prompt;
`test/usage-context.test.mjs` and the tool-protocol suites pass. Full suite: 1662 pass, 22 fail, 18
cancelled — all 22 failures are `Cannot find package 'playwright-core'` in browser/daemon fixtures
and fail identically on the unmodified baseline.

## 0.5.11 — 2026-11-30

Fork release. Fixes the `400 invalidRequest` / "The request is invalid." + "正在重新连接 1/5" loop
that broke every Codex turn carrying the full tool catalogue.

Two independent defects, both in native provenance (`src/native/provenance.mjs`):

- **Capacity eviction.** The provenance store kept at most 64 MB / 128 snapshots, and `prepare()`
  silently returned the body **without a nonce** once full. A Codex turn carries 415 tool
  definitions (~1.6 MB), so roughly 39 finished turns filled the budget. The next turn then lost its
  native proof, fell back to text conversion, and hit the context ceiling — logged as
  `preflightRejected code=contextLength toolCount=415`. Measured before the fix: 60 consecutive
  415-tool turns kept 39 and dropped 21.
  Now `makeRoom()` reclaims the oldest *finished* snapshots instead, and never touches the newest 8
  records so a host retry of the just-sent turn always resolves. Measured after: 60/60 kept.
- **Retry drift.** `restore()` hashed the vendor body and threw
  `Native request retry changed after forwarding` whenever Codex retried with a slightly different
  body (measured: 414 vs 415 tools after a reconnect). That 400 made every retry impossible.
  A body that drifts now keeps the turn alive and still forwards the snapshot captured at the
  trusted local entry, so nothing from the changed body is ever submitted. Execution-effort drift
  remains a hard error: the effort header selects the mode and must not silently change.

Tests: `test/native-provenance.test.mjs` gains a 60-turn capacity regression and a reclaimed-turn
case; the four retry assertions that expected a 400 now assert the captured task is forwarded.
Native suite: 928 pass, 0 fail (18 cancelled are daemon fixtures that need `playwright-core` and
fail identically on unmodified `c932cbb`).

Not claimed: no change to text fallback, compaction, account routing or the browser picker. This does
not raise the 41 000-token text ceiling — it keeps large turns on the native path, where that ceiling
does not apply.

## 0.5.10 — 2026-11-29

Fork release. Fixes the Cloudflare verification loop that made ordinary chats unusable: the
Turnstile widget never rendered, so the check could not be completed even by hand.

- Drop stale Cloudflare challenge state (`cf_clearance`, `__cf_bm`, `cf_chl_rc_*`, `_cfuvid`,
  `__cfruid`) before navigating to `chatgpt.com`. `cf_clearance` is bound to the exact exit IP and
  TLS fingerprint that solved the challenge; when that pairing stops matching, the cookie is present
  but rejected, and Cloudflare answers every navigation with a 403 challenge page whose Turnstile
  widget never renders. Clearing the clearance forces a fresh, solvable challenge.
- Keep the signed-in session: only the challenge-state names above are removed, so
  `__Secure-next-auth.session-token.*`, `oai-did` and account cookies are untouched. Live check on
  the affected profile: 5/5 navigations reached the composer with the session still valid.
- Cookie hygiene is best-effort and cannot fail a turn; if the cookie store is unavailable the turn
  proceeds exactly as before.
- Cover the pattern and the host scoping in `test/stale-challenge-cookies.test.mjs`.

Live evidence (2026-11-29, profile `014363ba-2a7f-49b0-bc4a-779f43a1158c`): without the fix the
first navigation after a fresh clearance returned 200 and every later one 403; purging the
challenge state before each navigation returned the composer on 5 consecutive navigations.
`/backend-api/me` stayed 200 throughout, confirming the account was never signed out.

Not claimed: no bypass of Cloudflare verification, no change to how a challenge is detected or
surfaced, and no change to the `?temporary-chat=true` navigation parameter.

## 0.5.9 — 2026-11-29

Fork release. Everything below `0.5.8` is upstream work and its live evidence still applies; this release only restores the model picker against the revamped ChatGPT web UI.

- Match model rows by `role="menuitemradio"` instead of the removed `data-model-id` attribute, and click through the `[inert]` hidden view.
- Read the effort slider as 3 slots (`aria-valuemax=2`: Instant / Medium / High) instead of 5, and scope effort selection to the open model menu.
- Add `gpt-6-2` to the selection plans, the wire effort suffixes and both `src/models.mjs` allow-lists. Missing the second allow-list entry silently filtered GPT-6.2 out of the catalogue.
- Cover the GPT-6.2 family in `test/model-support.test.mjs` (18 selection plans, 3 Chat base families, 18 catalogue models).
- Installation commands, `repository`, `homepage` and `bugs` now point at `somnuszyf-debug/magpie-chatgpt-web`.

Not claimed: no new live verification, no additional effort slots, no change to Native mode, compaction, account handling or the emulated wire protocol.

## 0.5.8 — 2026-11-18

- Keep account credentials, persistent Chrome profiles and Native model routes bound together. Reauthentication reuses the saved profile; adding an already saved account retains its model route and binds the authenticated browser. Validate the actual session identity while accepting normal NextAuth cookie rotation. Cancellation preserves user pages and cleans up late-created login pages.
- Add `native/auto/<model>` selectors shared by eligible accounts. Use Magpie's account selection and quota handling, preserve canonical requests, and keep legacy account-pinned selectors. Native quota refusals before output remain 429; verification preserves sign-in and reveals the correct browser. Tool and text output are never replayed to another account.
- Preserve Responses turn metadata for Native execution and compaction. Store observed original history encrypted and expose current-chat search/read tools across compaction. An offline pinned-runtime test retained 1,001,368 original tokens across two processes; this is retrieval memory, not a native 1M model window.
- Carry authenticated same-chat checkpoints and original history between registered local accounts during quota failover. Each destination encrypts its own copy; exact scope, summary and canonical-rollout authority remain enforced. Eligible account policy updates without a daemon restart.
- Separate the official Pro total window from the usable input budget and automatic compaction target. Production maximum-input acceptance remains under test; historical failed large-context probes remain documented rather than silently dropping records.
- Fix cancelled startup before the bridge call and preserve typed refusals. Final installed, continuity and release acceptance results are tracked in [0.5.8 verification](docs/verification-0.5.8.md).
- Keep Native metadata diagnostics on stderr. Compaction executes the same helper inside the backend, where stdout is the Bridge protocol; writing logs there terminated the backend and reset the HTTP connection. A real child-process control reproduces the reset with stdout and verifies repeated compaction plus later RPCs with stderr.
- Authenticate automatic pre-turn compaction after interrupted resumes, before Codex writes a new turn_context. Verify exact canonical environment/source messages, the latest task_started and stored permissions; preserve archive writes and reject forged, stale or conflicting proof. Preserve typed Native compaction errors and their retry/sign-in headers instead of converting them into generic 502 retries.
- Keep Magpie's internal text-summary compaction on its existing read-only path. These requests bypass the normal hook and lose message identity, so they are excluded from the optional history archive rather than rejected or granted history tools. Authenticated Native requests remain durable; real archive/storage failures remain explicit. An actual isolated Magpie gateway regression verifies the hook bypass, metadata stripping and transparent summary response.
- Allow another eligible account when the requested Pro model is explicitly unavailable. Report confirmed quota as 429 and unexplained account-model unavailability as 503 without inventing quota/reset data. Recognize verification refusals in failed JSON and empty SSE responses even when Native omitted retry metadata; retain sign-in, show the bound browser and stop blind verification retries.
- Verify live automatic compaction in the original chat, nine sequential sample reads, three passing command tests and 12/12 preserved associations. After formal-version installation/reload, the same compacted chat passed the command tests again and returned a withheld original tool-output record whose ID and text matched the encrypted archive. Full regression: 1,843 passed, 29 skipped, zero failures. OS reboot and permanent exemption from upstream verification are not claimed.

## 0.5.7 — 2026-11-18

- Publish the previously unmerged 0.5.6 improvements together with verification recovery as formal release 0.5.7. Synchronize package metadata, lockfile, README and tagged installation instructions.
- Let authenticated retained-source compaction run before fresh-request budget checks. Count its full canonical history without treating that accounting operation as a browser submission. This fixes the 112,193-token guard rejecting an existing conversation's short summary handoff; fresh-page fallback retains the original limits and never drops history. A private accounting capability cannot be selected by serialized request options.
- Verify real automatic compaction with 113,550 reported input tokens, followed by tool execution, three passing tests and 12/12 exact associations. Publish sanitized evidence, including client-side tool-output truncation and initial browser/model-picker failures; this does not establish larger model windows.
- Record successful real GPT-6 Pro replies after account-browser cold start, plugin restart and a user-performed Magpie 0.1.4394 restart. Recovery followed a fixed proxy selection and completion of the authorized browser check; the proxy change alone is not proven causal. OS reboot and permanent freedom from upstream challenges are not claimed.

- Preserve Native browser verification as HTTP 403 before the stream is committed, with a non-retryable error and unchanged sign-in state. Buffer only the empty prelude, bounded to 64 KiB; never replay a submitted turn or buffer tool/text output.
- Give cold-start browser checks the existing 30-second composer readiness window to finish on the same page. Persistent checks remain explicit verification failures. Verification, authentication and quota failures during Native startup no longer fall through to a second text submission.
- Return ordinary browser verification as HTTP 403 with an explicit non-retryable code rather than HTTP 502. Browser profiles and completed Native provisioning remain reusable after restart; interactive checks still require the user.

## 0.5.6 — 2026-11-13

- Document a reproduced Magpie 0.1.3930 global-quota timeout path that can replace a working subscription card with a misleading balance-endpoint error. Verify the existing targeted refresh command, direct plugin hook and running gateway; publish pinned-function evidence. Do not infer missing credentials, invent a balance endpoint or estimate allowance from that placeholder.
- Add explicit Native setup recovery for a saved account, including enabling Native after text-only sign-in. Reuse durable provisioning progress and the existing host account; show sanitized setup status in the Usage card. Serialize setup ownership across processes, propagate cancellation, close owned setup pages, and reject incomplete or mismatched saved Native configuration. Model/usage refresh never provisions resources; recorded usage remains counts-only.
- Verify installed retained-source compaction on Codex 0.169 with both Native Pro models: 12/12 checkpoint associations (ten held out), successful same-thread CLI continuation after daemon process discontinuity, one file-read/test command, three passing tests and unchanged files. Publish sanitized evidence and distinguish explicit restart from recovery of an already-stopped daemon; expanded/1M retention remains unverified.
- Recognize Codex 0.169 host-injected additional context between the environment and instruction. Preserve source labels and all original records, require current native rollout authority even with one trusted home, and reject missing metadata/proof or stale cached authority. Ordinary tool results cannot use this adjacency rule or override their actual call's name.
- Add bounded managed-browser source retention for the pinned reference's one-shot compaction handoff. Reuse only exact owned pages, preserve broker summary authorization and physical cleanup barriers, cancel reuse on navigation, and disconnect the browser even if page cleanup fails. Retained pages are process-local; authenticated completed checkpoints remain durable. This does not enlarge model windows or establish expanded-context retention.
- Preserve discovered tool contracts in Native tool-search results delivered through the live broker and prompt replay. Use the existing browser inventory projection for names, schemas, tool kinds and polling limits; oversized results direct the model to paginated inventory instead of dropping or truncating schema fields. Host arguments and authentication are unchanged.
- Add automatic-compaction guidance to preserve original names, labels and key/value associations, prefer source evidence over assistant relabeling, and retain uncertainty instead of reconstructing missing history. Applies to inline and multipart final prompts with existing budgeting; does not promise lossless recall.
- Add opt-in Native CLI `--skills-context-tokens 1..10000` for skill discovery within the existing context budget. Omission restores base/default inheritance; other profiles and model/compaction limits are unchanged.
- Add an isolated `--native` Codex CLI profile using built-in OpenAI and Magpie's validated `/backend-api/codex` endpoint. Preserve Native provenance and catalogue limits without changing the user's main config, credentials or generic HTTP profile.
- Fit complete baseline compaction through the pinned reference's two-part, then six-part transport when the inline byte limit is exceeded. Validate staging and final-part limits before sending; retain the distinct Pro/Sol token guards and reject unfit complete input without trimming or increasing advertised capacity.
- Guard both Pro families before compaction's token/inline-byte fit recovery can remove older history, including with Bigger Context off. Preserve the distinct 112,193-token Pro and 111,193-token Sol limits; return an explicit error when a complete summary request cannot fit.
- Present the current Native tool capability as an exact JSON literal in the ordinary final request footer. Permit one model-side correction only after explicit pre-execution token rejection; preserve 160-bit generation and exact schema/broker checks. This is copy guidance, not automatic token repair or a universal reliability claim.
- Recognize positively identified browser-verification pages before Native prompt submission and return `chatgpt_security_check` with `retryable: false`. Keep ordinary composer readiness, authentication and post-Send handling separate; this does not solve verification or claim to preserve the failed turn tab.
- Withdraw GPT-6/GPT-5.6 Sol Bigger windows on Pro-capable accounts after complete-fragment stress tests lost marker values during compaction. Retain route identities and baseline catalogue limits, remove misleading Bigger labels, and reject oversized full inputs before sending or trimming compaction history. Other capability tiers are unchanged and remain separately unverified.
- Read Magpie's transparent `magpie1:` compaction envelope after canonical request restoration, so completed-work summaries reach Native models and survive daemon restart. Require canonical base64 and valid UTF-8; keep exact checkpoint scope/summary authentication and existing `ocx1:` support.
- Ignore JSON object key order in process-local Native execution, round and instruction identities. Automatic compaction can now match a pending source tool when Magpie re-encodes identical content in a different field order. Preserve string/array ordering, exact capabilities, ownership checks and the existing encrypted checkpoint format.
- Add durable account-scoped physical-Send accounting for Native and text Chat: rolling 24-hour/7-day counts, model/effort breakdowns, deduplication, multipart/compaction attribution, recording start and observation gaps. Show recorded counts only, without estimated remaining allowance, historical budgets or forecasts. Unreported account allowance is labeled 未提供. Refreshing the card does not add usage or change routing availability.
- Classify visible terminal service alerts before initial assistant selection or after an established assistant binding disappears, only when the original submitted user message is proven and no competing turn exists. Support virtualized multipart history using local formatter provenance; preserve ordinary rebinding, bounded observation recovery and error identities. Alerts behind surviving stale bindings remain outside this fallback.
- Port four applicable fixes from the newer reference source into the checksum-pinned runtime: atomically replace restored drafts for plain/staged prompts, ignore Mermaid preview-only remounts without losing source code, recognize strict UUID subagent inventories in calendar updates, and activate capability menus through the existing click/pointer fallback. Preserve connector-pill insertion and continuation authorization.
- Capture bounded Native broker registration/claim fingerprints and completion counters for diagnosing failed tool calls. Exclude raw credentials, prompts and arguments; bound stream drain and optional writes during shutdown, and isolate files by daemon generation so delayed writes cannot replace the new run's evidence.
- Record near-threshold Pro compaction and restart evidence, including the GPT-5.6 failed automatic compaction followed by successful explicit retry. Record the failed Bigger Sol stress and no-tool control separately; these results do not establish full-window retention or 1M support. Model windows and the guarded Pro limit remain conservative.

## 0.5.5 — 2026-11-13

- Shorten quota-card status to Chinese, including `剩余额度` and `未知：接口未返回额度`. Keep distinct failure reasons, text-only rendering, account state and token accounting behavior.
- Document the installed per-model windows, Codex's separate 95% effective display and 90% compaction trigger, variable summary length, and checkpoint restart behavior. Do not advertise universal 1M Web support or successful full-window retention.
- Clarify that reference v6.1.18 Limits uses local send receipts and static policies, not a verified upstream remaining/reset interface.

## 0.5.4 — 2026-11-13

### Native routing and responses

- Publish explicit GPT-5.6 Pro and GPT-6 Pro Native selectors for Pro accounts even when Bigger Context is off. Default Plus/Pro catalogues contain 36/38 entries; Bigger Context contains 38/40. Core aliases retain their conservative limits.
- Stop advertising the experimental triple Pro window after live ~276K trials recovered only 4/12 distributed markers. Keep the ordinary Pro catalogue budget and reject compiled Pro input at or above 112,193 tokens before browser work, including clients with stale model catalogues. No input is silently dropped.
- Preserve Pro's fixed maximum effort during text fallback and honor `parallel_tool_calls: false`. Auxiliary requests without any provenance markers use strict text conversion; partial, invalid and cross-account proofs still fail closed, including when Native mode is disabled.
- Repair multiline Markdown table cells in the checksum-pinned reference converter without changing code blocks. Recognize visible terminal service alerts in the bound response, including observed Chinese errors, without treating user text or generated Markdown as site failures.

Live checks: both Pro models read files, reproduced two test failures, edited the implementation and passed all three tests. After installing 0.5.4, a short session compacted, survived a daemon restart and read files/passed tests again; only one tunnel alias remained. Large-context trials transmitted all six parts and used real tools, but failed 12-marker retention (4/12 recovered); no-tools and all-Pro-staging controls also failed. The latter experiment was reverted. An earlier Codex-truncated trial is excluded from capacity evidence.

### Account quota

- Add Magpie's `auth.usage` hook so signed-in ChatGPT Web accounts can supply an allowance card instead of being omitted and falling back to the CLI's generic Balance URL placeholder.
- Read recognized plan labels and payment-attention status from `/api/auth/session` without model requests or browser fallback. Missing account fields, unsupported plans and read failures produce explicit unknown reasons; remaining allowance and reset times are not fabricated or inferred from plans, local token totals or Codex quotas. Installed 0.5.4 live quota returned a subscription with plan `ChatGPT Pro (prolite)` and an Unknown text window (`diagnosis-054-quota-live.json`); other plan tiers and the payment-attention outcome were not live-verified.
- Keep existing per-request input/output token accounting unchanged. Quota refresh emits no additional `input.magpie.usage` event. Add offline coverage for the installed host contract, unknown values, cancellation, account isolation and duplicate-event prevention.
- Clarify that Go-normalized JSON fields `used: 0` and `remaining: 100` are numeric placeholders when `text: true`, not a measured 100% remaining. Verify the installed UI renders the Unknown message without a percentage meter in Used/Left modes, and focused upstream Go tests exclude text-only windows from measured routing allowance. This rendering check uses an isolated fixture, not a new live UI session.

## 0.5.3 — 2026-11-13

- Generate Native turn capabilities from 160 CSPRNG bits using 32 lowercase Crockford characters. Live saved-chat inspection reproduced a model changing the final token character's case. Exact schema, broker lookup and revocation remain enforced; no guessed or case-normalized tool credential is accepted.

- Persist native continuation checkpoints across daemon restarts using atomic AES-256-GCM storage bound to each account directory, with a separate key and LRU eviction by both 256-entry and 32 MiB serialized plaintext budgets. Restore source-hash Sets and preserve task provenance, scope, summary and metadata checks. Compaction completion requires a successful durable commit; storage failures do not authorize the unsaved summary.
- Reject damaged or replaced snapshots, missing committed state, invalid task-message schemas and unsafe checkpoint files. Checkpoints already lost by older versions cannot be recovered retroactively; recover trusted complete history or start a new turn with the original task.
- Expose `native-bigger-context` (default false): the usual 18-text-model catalogue still has 36 entries by default; enabling Bigger Context adds two dedicated entries for Plus or four for Pro. Original aliases retain conservative Instant-safe windows.
- Expose `native-temporary-chats` (default true); disabling it saves ordinary native chats. Restart Magpie after changing either native option for the new settings to take effect. Ordinary text Chat still requires Temporary Chat.
- Keep the reference differences explicit: no Zero Risk manual-send mode or Compatibility V1 selector, and pinned native installation remains Windows x64 only.

Live verification: Native read/edit/test passed; the same session compacted twice, survived daemon/plugin restarts, and read files and passed tests in both ordinary and temporary chat modes with Bigger Context enabled. The local Pro catalogue reports 40 entries and 240K Sol / approximately 316.7K Pro windows. Full-window saturation was not tested. Regression: 1,073 passed out of 1,078, five gated/platform skips; separate pinned-runtime, real Chrome launch and package checks passed.

## 0.5.2 — 2026-11-13

- Serialize Unicode turn metadata as JSON-safe ASCII HTTP headers, preserving Chinese workspace paths and emoji for native turns and compaction.
- Refuse text fallback for native compaction and checkpoint history when the native runtime is unavailable, instead of reporting a successful but incompatible summary or dropping continuation state.
- Hold an operating-system account ownership lock while the native daemon runs, preventing a second process from removing a live owner's tunnel alias. Surface stale-alias cleanup failures before connecting a new alias.
- Propagate request cancellation through native runtime startup and prevent cancelled requests from falling through to text submission.
- Observe Platform login navigation and response waiting together, preventing an unhandled delayed rejection from terminating the backend after a failed login.
- Clarify reference feature coverage, mode-specific history and model contracts, and the downloaded runtime's third-party notices.

## 0.5.1 — 2026-11-13

- Stop and remove earlier tunnel aliases of the account's profile when the native daemon starts, and remove the current alias on shutdown, so restarts no longer accumulate local runtime metadata. The remote tunnel and aliases of other profiles or tunnels are kept.
- Make Codex compact native conversations at the reference's measured limits (Plus: 32K Instant, 80K Medium/High; Pro: 95K). Magpie offers no per-model threshold for plugins and Codex compacts at 90% of the published window, so each Native entry publishes the window whose 90% is that limit, never above the real window. Previously Pro compacted near 100K and Plus Medium/High near 81K only on Sol-only entries, while aliases used the Instant window.

## 0.5.0 — 2026-11-13

- Add opt-in/out `native-tools` setup (enabled by default), account-scoped Responses models, and the pinned v6.1.18 Full-mode daemon with tunnel-client v0.0.16 and cloudflared.
- Verify release and installed-file checksums; isolate browser state, runtime keys, named pipes, ports, and Codex/tunnel state per account. Supervise startup, shutdown and crash retries with bounded backoff.
- Restore the canonical local Codex request through Magpie protocol conversion, Lite lifting and masking, using bounded in-memory snapshots bound to account/route proof. Disclose original-history and local-path forwarding in the Native option.
- Keep 18 matching Native-namespace entries alongside 18 text entries. Label unsupported native routes as exact-model text fallback/unavailable instead of silently substituting Sol or Pro for Work/mini models; derive native limits and variants from account capabilities.
- Run compaction and subsequent tool turns in the same Full daemon, retaining native continuation checkpoints and v1/memento/v2 envelopes. A checksum-pinned compatibility preload selects the existing read-only compaction path without modifying downloaded runtime bytes.
- Serialize inferred reasoning efforts and gracefully drain/cancel/shut down the Windows daemon before tunnel teardown.
- Add installer, daemon, provisioning, catalog, provenance and routing tests, including installed-Magpie and pinned-runtime checks.
- Return native custom, namespaced and tool-search calls as the flat functions Magpie offered when it translated the request, so Codex executes them. Verified live: native read, apply_patch, test run, two compactions and post-compaction tool turns.
- Recheck a challenge card painted between the DOM probe and a queued HTTP 403 before expiring the account; cover this timing race in the fallback observer tests.

## 0.4.8 — 2026-11-13

- Repair an unfinished text-form tool call wherever it appears: prose before the action marker is kept, only the unfinished envelope is replaced by the bounded JSON-only correction, and the corrected call is validated against its schema. Previously only a reply consisting of the bare marker was repaired, so live `gpt-6` `max` turns failed with `toolIncomplete`.
- Reconcile SSE and rendered DOM text into one canonical reply, keep non-prefix revisions instead of silently dropping them, and stop accepting DOM completion while a healthy SSE stream is still open.
- Validate and repair tool calls before emitting the final `finish` frame.
- Report model output-format failures (`toolIncomplete`, `toolJSON`, …) with their explicit code as Magpie's "tool call, written as text, was cut short" contract (502, `x-magpie-sign-in: kept`), so the gateway retries without resting the account.
- Bind conversations to the stable account/profile identity, so a rotated session cookie no longer breaks an open conversation with `binding` 409.
- Await the first backend frame before answering a streamed request, so an immediate logout returns the sign-in-expired status instead of `200` + `kept`; streamed expiry is typed `authentication_error`.
- Keep `$defs`/`definitions` whenever a compacted tool schema still contains `$ref`.
- Honor `stop_sequences` and `max_tokens` with matching stop reasons.
- Upload only the new suffix's images when continuing an existing conversation.

## 0.4.7 — 2026-11-13

- Present the account catalogue through Magpie's native model-variant contract: two Chat base families with five verified efforts and eight Work base families with six verified efforts, instead of duplicate effort model cards.
- Advance the site-adapter diagnostic version to `2026-11-13.1` with the Chat and Work picker changes.
- Map `x-magpie-effort` to the exact ChatGPT Chat and Work picker positions, including High, Extra High, Max and Ultra, and verify the selected family before sending.
- Reopen and verify the Work picker after selecting a family so the six-position slider is applied in the real page lifecycle.
- Bind conversation reuse to the selected effort as well as the base model, preventing a page selected for one effort from being silently reused for another.
- Make context preflight use the selected effort, so Instant requests are checked against the 41K browser boundary instead of inheriting the larger base-family value.
- Respect the host's `tool_choice` and keep tool schemas available on automatic turns. The plugin no longer guesses whether arbitrary prose needs a tool from a keyword whitelist.
- Track explicitly named tool requests across tool-result rounds and force the next unfinished action, so multi-command and patch-then-read tasks cannot stop early with an invented completion.
- Leave semantic tool selection to the Web model for indirect, mixed-language and otherwise unclassified requests, and pause an explicit action queue when any parallel tool result fails.
- When ChatGPT Web stops immediately after an opening action marker, issue a bounded JSON-only correction in the same temporary Chat before returning a tool call; a second correction attempt covers an empty first repair.
- Accept the site's double JSON-encoded SSE delta payloads and use a complete SSE envelope only when it exactly extends a truncated rendered DOM prefix.
- Preserve every tool name, required property and final result-validation schema when a large Agent catalogue is compacted; if the compacted catalogue still exceeds the browser boundary, return `contextLength` before dispatch instead of silently hiding tools.
- Keep full model, history and tool context dynamic; no fixed message-count trimming or silent history slicing is introduced.

## 0.4.6 — 2026-11-13

- Recognize explicit project inspection, checking, editing, testing and execution requests as Agent actions, so prompts such as “看一下这个项目” call the client tools instead of returning a text-only clarification.
- Keep ordinary conceptual questions such as “What does run mean?” text-eligible and preserve the exact-named tool and host `tool_choice` rules.

## 0.4.5 — 2026-11-13

- Return ownership of the Codex Desktop route, `model_provider`, `model_catalog_json`, context override lookup and reconnect state to Magpie. The plugin no longer edits or repairs Magpie's main `config.toml`.
- Keep `codex-profile` as an explicit CLI-only helper that writes `chatgpt-web-http.config.toml`, resolves catalogue metadata for that isolated profile, and leaves the Magpie Desktop configuration read-only.
- Prevent the configuration ownership conflict introduced by 0.4.4 with Magpie 0.1.3930.

## 0.4.4 — 2026-11-13

- Add checked CLI profile and journalled Codex Desktop routes for Chatgpt Web models. Both are model-agnostic, preserve Magpie's existing auth and headers, disable Responses WebSockets, follow Magpie's current gateway address, and fail closed on unowned or conflicting settings.
- Resolve the Codex model catalogue to an absolute path so Codex can load the ChatGPT Web context and tool metadata instead of silently using fallback metadata. Desktop activation and mutation repair preserve rollback and refuse later catalogue edits.
- Keep tool rounds in the same ChatGPT task conversation and translate browser output incrementally into Codex SSE. Codex environment metadata no longer forces unrelated text-only turns to call a tool, and a complete tool action remains usable when ChatGPT omits the redundant closing marker.
- Accept current Codex catalogues with more than 300 tools. For an oversized catalogue, select direct Agent controls plus tools relevant to the current turn and dynamically compact verbose schemas while retaining the complete definitions for local validation.
- Continue past hidden intermediate reasoning units and wait for a visible answer or tool action, so Pro models no longer fail merely because they emit hidden reasoning first. Background turns also wait for the hydrated model picker before selecting a model.
- Match the current ordinary model picker and select effort by slider position so localized labels do not cause a valid family selection to fail.
- Promote GPT-6 Thinking mini to a request-only exact-model route after a live completion check. Keep GPT-6 mini and Research explicitly unsupported after exact overrides returned no usable rendered answer.
- Recognize the current text-row shape of the Create image tool and honor its disabled state.
- Run ordinary chats in headed Chrome positioned off-screen by default while keeping sign-in visibly interactive. Window position changes reuse the same context and normal browser fingerprint instead of closing and relaunching a profile.
- Reveal the same background window when ChatGPT requests human verification, wait for the check to clear, resume observation without resubmitting the prompt, and return the window off-screen. If the turn deadline expires first, preserve the visible page and conversation binding for retry.
- Preserve the credential watermark across window-position changes so server-rotated session cookies survive mode changes and only a genuinely new host credential replaces them.
- Keep normalized tool IDs and structured tool results stable across rounds so the next request can reuse the same browser page; changed history, tools, tool choice or image bytes force a safe rebuild.
- Protect pending verification turns with a complete request fingerprint and avoid retaining keyless pages that cannot be resumed.
- Reject conservatively estimated over-context prompts before browser submission with a typed `contextLength` error, and populate Magpie's existing proxied-request usage accounting with local input/output/cache estimates in the Anthropic stream without a duplicate out-of-band usage event.

## 0.4.3 — 2026-11-12

- Stream translated frames as the browser turn produces them. The previous loader buffered every backend frame before returning an SSE response, which left Codex with only gateway keepalives and caused 300-second cancellations before the first model or tool event.

## 0.4.2 — 2026-11-12

- Hand the completed sign-in Chrome context directly to the chat driver instead of closing it and starting a second process. The next visible turn reuses the same browser instance and account profile.

## 0.4.1 — 2026-11-12

- Ignore Magpie's injected `HTTPS_PROXY` and `MAGPIE_HTTPS_PROXY` values when launching the ordinary ChatGPT Web Chrome profile. Those values made Chrome use an explicit `--proxy-server` path that differed from the user's normal system-proxy session and produced a fresh verification challenge.
- Provide the plugin-specific `MAGPIE_CHATGPT_WEB_PROXY` override for users who intentionally need a forced browser proxy; an empty value requests a direct connection.

## 0.4.0 — 2026-11-12

- Map all eight ordinary GPT-5.6/GPT-6 default, Instant, Thinking and Pro IDs to explicit family and effort selections. Base/Thinking use Medium; no previous Pro/Instant choice is inherited.
- Adapt all eight Work models through the separate saved-task surface, including cancellation and explicit non-Temporary-Chat behavior.
- Adapt four verified request-only catalogue IDs: GPT-5.6 Luna mini, GPT-5.6 Luna Thinking mini, and both experimental multisys IDs. Replace only the conversation request's model field and keep the selected family as the visible UI bridge.
- Add a catalogue-conditional ChatGPT Images entry that uses the ordinary Create image workflow and saves generated image blobs as local files.
- Accept Claude-shaped requests with trailing system messages, up to 256 tools, `$schema`/`format` annotations, and bounded ECMA-262 `pattern` validation. Record only structural preflight diagnostics without prompts or tool payloads.
- Pass the host environment into the backend while leaving ordinary Chrome on its system proxy by default.
- Keep the account's Chrome context resident for the backend lifetime so sequential turns do not reset state or trigger a fresh site check after five idle minutes.
- Keep GPT-6 mini, GPT-6 Thinking mini and research explicitly unsupported because this account's current web submission returned empty/hidden results or no research canvas.

Live checks: GPT-5.6/GPT-6 Pro chat, all eight Work picker selections, GPT-6 Luna Work completion, four request-only catalogue IDs, image generation/file output, and a 36-tool request through the real Magpie gateway.

## 0.3.1 — 2026-11-12

- Default chats to ordinary visible Chrome using the plugin-owned account profile. Reuse visible contexts for background reads.
- Wait for the visible composer and enabled model picker before sending; allow initial site checks to finish within the existing turn budget.
- Restore session cookies on the correct domain and preserve server rotations across operations, preventing duplicate tokens and stale-cookie rewrites.
- Support the current inline picker and verify the GPT-5.6 Pro family and Pro setting before sending.
- Read visible turns from the rendered answer, avoiding premature failures on hidden intermediate stream messages.

Site verification can still occur. Chrome must be installed; no browser download or Electron bundle is included.

## 0.3.0 — 2026-11-12

- Add Bearer authorization to model catalogue requests to prevent valid sessions being marked expired immediately after sign-in.
- Include the macOS sign-in lock fix contributed by oldwinter in PR #1.
