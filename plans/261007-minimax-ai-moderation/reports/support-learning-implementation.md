# Support and learning implementation

Status: DONE

## Interfaces

- `src/intelligence/support-config.js`: exports requested defaults and `normalizeAiChatConfig` / `normalizeConversationLearningConfig` accepting JSON or objects.
- `src/bot/handlers/ai-support-handler.js`: exports `queueAiSupportMessage(message, cfg)` and asynchronous `stopAiSupportRuntime()`; replaces outer legacy SmartMessage invocation.
- Conversation API now defaults to purpose `support`, isolates `chat`, and uses schema composite guild/channel/user/purpose. Actual thread channel IDs naturally isolate threads.
- Private Discord review confirmation uses modal custom ID `smartlearn_publication:<id>`; root added routing. Dashboard sends `publicationConfirmed: true` only from explicit public form confirmation.

## Behavior and safeguards

- Selected public channel gate executes before content/context collection. Empty list disables each capability even on mentions. Private threads and ticket channel names are excluded.
- FAQ routing includes catalog support questions and sufficient lexical knowledge evidence for questions outside the catalog. Casual chat requires a bot mention in selected chat channels. One background job per guild/channel/user drops overlap; support takes priority over chat.
- Chat uses only that user's persisted chat purpose history, six messages / fifteen minutes / thirty second cooldown by default; answers capped at 1800 characters. Prompts and style are editable and provider failure gives a brief Vietnamese fallback.
- Selected learning channel buffers are capped at fifty messages and flush after thirty idle seconds. Helper membership is fetched fresh and staff API uses force mode; revoked helpers cannot supply evidence.
- Public conversation and resolved ticket extraction uses strict AI selection of real question/answer IDs; generated prose is ignored. Questions must precede actual authorized helper answers. Credentials and common PII are redacted before provider/storage.
- Every source example/provenance/message ID is retained through merge. Ticket candidates carry PRIVATE/confirmation flags; their original questions are excluded from public aliases/keyword token generation.
- Candidates remain pending until human review policy passes. Current Discord member/role permissions, staff policy, and ViewChannel/ReadMessageHistory on all merged sources are checked for every review and again before publishing. Stale stored role grants never count as approvals.
- SmartLearn dashboard list/detail/overview use current view permission and all-source access, independently of review permission. Private candidate payloads are not broadcast through shared realtime events.
- Private candidate delivery uses authorized DMs. Channel delivery requires all sources to remain publicly readable; inaccessible delivery messages are removed when refreshed.
- Stale PUBLISHING claims recover to PENDING on a later authorized review after five minutes. No automatic publication on restart.
- Changed replacement answers invalidate earlier votes. LINK_EXISTING requires a published public article in the correct cluster. Unmet FAQ questions queue without a bot-generated answer proposal.

## Validation

- `node --test tests/ai-support-learning.test.js`: 12 tests passed.
- Focused Node syntax checks passed for runtime, service, reviewer access, bot review handler and conversation controller.
- Coverage includes gates before content access, empty selection, exclusive support/chat purpose, provider failure/malformed extraction, helper provenance and revoked membership, redaction, expired context, Discord overwrite precedence, all-source access, distinct view/review permission, pending candidate creation and revoked stored votes.

## Limits

- No Discord/provider live run, migration deployment or production restart was performed by this worker.
- Source channels deleted after ticket closure cannot be verified; those candidates remain pending/inaccessible until source access is restored. Dashboard overview uses a request-local Discord permission snapshot and avoids sharing cached authorization across requests.
