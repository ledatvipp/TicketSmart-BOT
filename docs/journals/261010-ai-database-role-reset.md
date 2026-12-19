# Database assistance, ticket summaries and role reset

Date: 10/10/2026. Status: local implementation and final review complete. Scope: local source and validation, no operational execution.

## Decisions

The AI database surface now uses explicit Prisma field projections and existing option scope instead of raw SQL/schema discovery. Credential/authentication tables and arbitrary audit payloads are unavailable. Statistics use actual counts; table totals describe only the authorized catalog and filesystem metrics remain unavailable. A prompt gets only the relevant data category; a general conversation gets no private database context. Concurrent tickets are evidence to inspect, not a spam verdict.

Assistance is bounded at 16,000 serialized UTF-8 input bytes, 6,500 context bytes, the last six history messages and at most 900 completion tokens. Structured compaction keeps JSON valid and newest ticket evidence when escaping increases size. These calls explicitly disable MiniMax/OpenRouter reasoning; a model that requires reasoning may reject the request. The selected model is not silently changed or given a reasoning override. Byte-based token estimates and provider usage are separate, with no claimed savings percentage.

Per-process actor/guild cooldown and hourly caps, one in-flight job per actor and a two-minute cache control repeated provider work. Cache identity includes the actor, current ACL, selected provider/model/key and source data. Sources are read before cache lookup. Browser cancellation stops waiting, so an already submitted provider request can still bill. Playground sessions use sessionStorage per actor/ACL and discard stale asynchronous responses after identity changes.

Ticket summary generation is a read-only preview using the first and newest bounded messages. Saving requires explicit approval, private/workflow permissions, a ten-minute signed token and an unchanged source. Summary and audit commit together. Public realtime/mutation payloads exclude private summary/notes, while authorized internal viewers receive the update. Full-value JSON credential redaction was repaired; pattern filtering still cannot guarantee removal of arbitrary personal data.

The separate role-reset CLI defaults to preview, with private snapshots, exact guild/operator confirmation, add-before-remove, current permission/hierarchy checks, per-role idempotent operations and fsynced intent/done journals. Restore reverses attempted changes recorded in the journal and preserves unrelated new roles. Discord offers no atomic role-reset CAS; operators must pause competing role automation. No XP/config/database reset is bundled with this operation. See [operator guide](../role-reset-usage.md).

## Validation and limits

The [tester report](../../plans/261010-ai-database-role-reset/reports/ai-assistance-test-report.md) records 39 focused assistance/summary tests, 343 full tests, syntax checks of 246 JavaScript files/34 Vue components, security scan and Vue production build passing after the final repairs. The existing migration check applied 20 migrations to an isolated temporary database, verified 49 expected tables and found no foreign-key violations. Role tests verify real local snapshot/journal/lock and Windows ACL behavior with injected Discord transport. The [independent review](../../plans/261010-ai-database-role-reset/reports/review.md) records 82 focused and 21 compatibility tests passing and zero open critical/important findings. Local Socket.IO delivery and safe Vue response rendering were verified; the local implementation plan is complete.

No operational database query/migration, provider call, Discord login/reset, runtime restart, deployment or live browser/client validation occurred. No Git repository is present; no commit or PR was attempted. Provider compatibility, real guild permissions, OAuth/account transitions and realtime privacy still need operational sandbox checks before release.
