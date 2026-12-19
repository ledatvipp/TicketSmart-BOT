Status: DONE_WITH_CONCERNS
Date: 2026-10-10

Summary: Implemented an admin-only, source-selected Playground and durable editable AI drafts. Summary/configuration saves and review-candidate creation apply in the same transaction as conditional draft claim and audit; ticket replies enqueue one durable delivery and show queued until the primary worker confirms Discord delivery.

Files: prisma/schema.prisma; prisma/migrations/20261010140000_admin_ai_drafts/migration.sql; src/services/admin-ai-drafts.js; src/api/controllers/admin-ai-draft-controller.js; src/api/routes/config.js; src/api/controllers/aiProviderController.js; src/web/src/views/AiProviderView.vue; src/web/src/components/AiChatbox.vue; src/web/src/api/endpoints.js; tests/admin-ai-drafts.test.js.

Behavior:
- GuildConfig.aiAdminOnly defaults true. Legacy provider test/playground calls reject non-ADMIN when enabled.
- Draft kinds: ticket-summary, ticket-reply, knowledge-revision, config-proposal. Moderation analysis is read-only, checks every evidence channel before and after the provider response, and creates no action.
- Draft owner, guild, actual target, fingerprint, payload, revision, ten-minute expiry, metadata, status and result survive process restarts. Generation rechecks source/actor after completion. Read/edit/approve refresh staff and source access. Edits do not extend expiry.
- Approvals require explicit confirmation and matching revision. An atomic status/revision/expiry compare-and-set prevents duplicate application. Source changes reject approval and worker delivery.
- Knowledge approval creates NEEDS_ADMIN/ADMIN_REQUIRED candidate preserving private provenance and target article; it creates no review vote and publishes nothing.
- Config patches permit selected FAQ/learning/moderation fields only, including verified invite policies. Validation rejects unknown/nested keys, invalid types, weakened FAQ thresholds, oversized payloads and automatic timeout/slowmode/AI. Existing nested log/exemption fields and provider/credentials remain untouched.
- UI has actual source selectors, source links, editable payload, review confirmation, durable recent draft restoration, expiry/source changes and delivery-state display. No conversational history is retained; in-flight results and state clear on actor/ACL identity change. Common assistance budgeting remains input <=16000 bytes, context <=6500 bytes, history <=6, output <=900 tokens, reasoning disabled. Cache binds actor/ACL/provider/source/task.

Integration:
- validateAdminReplyDelivery({draftId,guildId,ticketId,channelId,actorId}, db) returns fresh validated content and actorName only for QUEUED, unexpired, open, unchanged ticket.
- Outbox kind admin-ticket-reply, dedupeKey admin-ai-draft:<draftId>:reply; payload contains draftId/ticketId/guildId/channelId/actorId/actorName/content/sourceHash.
- Primary owns worker and ACK status transitions SENT/CANCELLED/UNCERTAIN/FAILED and completion/embedding policy.
- Config normalizer normalizeSmartConfig is exported by primary; drafts reuse it after strict validation and merge.

Validation:
- tests/admin-ai-drafts.test.js: 12/12 PASS against a freshly migrated, isolated real SQLite database and Prisma. Covers owner/guild/current-role denial, revision/expiry/source rejection, schema bounds, source changes during completion, replay and simultaneous approvals, audit rollback, queued delivery, private candidate preservation and all-channel moderation ACL revocation. Only model/Discord transports are injected; production paths use actual existing services.
- Production web build PASS, schema validation PASS, service/controller syntax checks PASS. Primary should include final combined build after review fixes.
- Adjacent ticket-ai-summary suite initially had 10 failing legacy SENIOR preview fixtures after primary's intentional admin-only default guard; primary/tester was informed to preserve legacy coverage under aiAdminOnly:false and add admin-only policy tests.
- Test setup uses Prisma CLI migrate deploy with DATABASE_URL explicitly pointing at a temporary isolated database, avoiding Node:sqlite test dependency and supporting package Node18+.

Migration: additive ALTER GuildConfig column plus CREATE AdminAiDraft table and two indexes. Prisma Client generated locally. No production migration, deployment, live provider request or Discord action performed by this slice.

Concerns: Independent combined review/test/build and live database migration/worker delivery proof remain with primary. UI lists the newest 50 ticket targets and 30 candidate/case targets; older records remain accessible through existing admin screens. A Discord send cannot be part of the database transaction; primary worker reconciliation and uncertain-state handling provide the delivery boundary.
