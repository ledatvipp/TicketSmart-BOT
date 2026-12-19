# Moderation implementation report

Status: DONE

Implemented the disabled-by-default gentle moderation policy, explicit public channel scope, strict AI schema and deterministic spam gates, durable transactionally queued effects, continuously merged incidents, previous-reminder-gated third-incident absolute five-minute timeout, optional persisted slowmode with guarded restoration, redacted evidence, and scoped retention.

Native events, nine moderation commands, protected dashboard/API routes, current native actor/bot permissions and hierarchy checks, invoker-only destructive confirmation, selected-channel 24-hour purge preview capped at 500 scanned messages, 100-message delivery batches, and staff-only logs are present. Automatic exemptions do not prohibit otherwise authorized manual actions. Ticket workers lease/ACK only the four historical ticket kinds; moderation worker owns six moderation kinds.

API paths: GET /cases, GET /cases/:id, GET /overview, POST /cases/:id/review, POST /actions under /api/moderation. List returns items,total (visible count on this page),hasMore,offset,limit. Case detail includes parsed evidence/messageIds and associated delivery statuses/errors. All evidence channel sources must remain readable, including inherited thread parent permissions and private-thread membership. Internal routes require bot secret.

Verification: node --test tests/moderation-policy.test.js tests/moderation-delivery.test.js passes 20/20. Seven delivery tests apply the real migration chain to a temporary SQLite database only. The cases cover continuing burst merge, third-distinct spam escalation, no-reminder denial, enqueue rollback, independent leases/stale ACK, scoped retention, atomic ACK/case-state rollback, current source ACL, cross-channel evidence denial, private thread membership, current-role forced fetch, bounded purge, native command payloads, and staff log privacy. Syntax checks passed for owned new moderation modules and controller/job.

No production database writes, provider calls, Discord actions, dotenv changes, or runtime deployment occurred. Live guild role/log-channel permissions and real provider decisions still require operator verification.
