# Admin AI and deterministic moderation verification

Date: 2026-10-10, Asia/Saigon. Current verification scope: local source, migrated temporary SQLite databases, injected Discord/provider boundaries. Earlier broad test runs inherited production dotenv state and were unsafe; the controller confirmed live provider usage and fixture database writes. The isolated rerun and proof below supersede that isolation claim. This agent performed no production cleanup, migration, role mutation or deployment.

## Summary

Focused verification passed after source repairs. The initial full suite found four failing tests backed by three real defects; the primary agent fixed all three. An additional test isolation defect was discovered after an earlier 403-test run: import-time singleton initialization could bind production database and credentials before fixture setup. The final isolated full suite passes 404 tests, preserving the original 403 and adding one runner regression. Current full suite evidence is `final-isolated-tests.log`; earlier logs are historical and do not prove test isolation.

| Check | Result |
|---|---|
| Focused AI policy/moderation/reply delivery/summary/provider/outbox tests | 73 tests pass, zero failures/skips |
| Initial full suite | 395 tests; 391 pass, 4 fail; no skips/cancellations |
| Final isolated full suite | 404/404 tests pass; original 403 plus runner regression; zero failures/skips/cancellations; 5 suites; 35.3 seconds |
| Standalone fixture hardening | Four static-import fixtures pass 50/50 after blanking credentials; two remaining meeting/changelog API fixtures pass 22/22 after the same guard; zero skips |
| Migration chain | Pass; 21 migrations, 50/50 expected tables, empty foreign key check |
| Syntax check | Pass, 259 JavaScript files and 34 Vue components after isolation repair |
| Security source scan | Pass; repeated on final current source |
| Web build | Pass, 169 modules on previous source snapshot; web unchanged by latest source amendments, so no repeat required |

## Findings and regression coverage

- Missing/true/malformed `aiAdminOnly` fails closed for player completion purposes; embeddings return null with zero fetch calls.
- Clean selected chat produces no observation HTTP request. Selected member-gated channels remain eligible when the bot has current source permissions; outsiders, ticket-like names and unsupported channel types are excluded.
- Five repeats in 15 seconds and matching content across three channels in 30 seconds produce deterministic evidence; duplicate/edited events count once.
- Invite allowcodes and same-guild targets are permitted. External targets are confirmed; unknown or failed resolution stays in review without deletion or reminders. Deceptive domain/invite hosts are rejected.
- Retained server history now drops channels removed from the allowlist. Cross-channel deletion keys now include the destination channel so all three required deliveries persist.
- Admin-only configuration overrides legacy AI, timeout and slowmode toggles; reminder cooldown is shared per user across categories/channels.
- Moderation leases and retention preserve ticket/admin-reply deliveries and source ACL identifiers until metadata expiry.
- Reply delivery rechecks approved tuple/current bot+actor source access. Only approved edited text is sent with a stable nonce, staff identity, empty allowed mentions and marker. Retried deliveries reconcile trusted bot markers or become uncertain without resending.
- ACK requires explicit delivered proof, supported outcome and a valid Discord message ID for SENT. Audit failure rolls back draft, outbox and audit together. Mandatory audit actorName was missing and is now populated by the primary.
- Legacy summary tests explicitly opt into `aiAdminOnly:false`; new guard verifies SENIOR/MOD cannot invoke admin-only model summary despite explicit config permission. ADMIN retains its established universal permission behavior.
- Bot FAQ search with explicit threshold zero preserves a competing source despite configured retrieval threshold .85. Real lexical ranking plus configured quality yields .90/.80 sources in different categories; configured evidence gap .15 remains ambiguous and insufficient, with no model calls.

## Owned changes

New tests: `tests/admin-ai-policy.test.js`, `tests/deterministic-moderation.test.js`, `tests/admin-reply-delivery.test.js`.

Legacy fixture adjustments only: explicit `aiAdminOnly:false` in provider and existing provider-failure integration scenarios; explicit `autoTimeoutSpam:true` in legacy moderation timeout tests. `tests/ticket-ai-summary.test.js` has the explicit legacy setting plus a new admin-only guard test. Existing assertions were preserved.

Additional isolation ownership: `scripts/run-unit-tests.js`, new `tests/unit-test-runner.test.js`, and fixture initialization in `tests/adversarial-m2.test.js`, `tests/e2e-meetings.test.js`, `tests/e2e-changelogs.test.js`, `tests/e2e-ai-scheduler.test.js`, `tests/meetings-api.test.js`, `tests/changelogs-api.test.js`. Each affected fixture now imports JWT/auth after setting its own database and blanking provider/bot credentials; e2e fixture operations and HTTP controller/auth share the same isolated singleton and close it before deleting temporary files. All prior assertions remain. Bare `node --test` focused verification is recorded in `standalone-fixture-tests.log` and `standalone-api-fixture-tests.log`; no global repeat was needed for additive fixture-only guards.

## Test isolation defect and proof

`src/api/middleware/auth.js` statically imports `src/lib/db.js`, whose `new PrismaClient()` can load production dotenv defaults. The four fixture files imported auth at module scope, before `before()` assigned their temporary `DATABASE_URL`. Two e2e files then used a separate temporary PrismaClient while HTTP routes/auth retained the earlier singleton. This explained why isolation exposed HTTP 401 failures and why old fixture records could appear in production. The runner also inherited provider keys, so no-key fallback tests could make actual `meeting-summary`/`changelog-refine` provider calls.

Source-exposed model writes include `Staff` fixture upserts; `Meeting` and nested `MeetingAttendee` records; `Changelog`; controller `AuditLog`; and `AiUsageCounter`. This list describes reachable source paths, not a claim that every model changed in every old run. Production data reconciliation belongs to the controller. No metrics were deleted by this agent; actual provider usage must retain billing evidence.

The runner now migrates a new `discord-unit-tests-*` SQLite database, sets its absolute `DATABASE_URL`, blanks guild/provider/bot credentials, provides fixture JWT/encryption values and a loopback API address before spawning Node tests. Explicit fixture guilds still persist real counters. Cleanup resolves the absolute owned temporary directory, checks its direct parent/prefix and refuses a changed or redirected target.

`isolation-probe.log` records a real nested runner test: two `AiUsageCounter` rows for fixture `meeting-summary` and `changelog-refine` persisted in `file:C:/Users/hp/AppData/Local/Temp/discord-unit-tests-RazAjO/unit-tests.db`, then the owned directory was removed. The inherited sentinel SQLite SHA-256 was identical before and after: `dd49d1cf8b9a927d7f09a9b4174abe9158b43af46cdda4ca11760e416e98e9ac`. An actual failing assertion returned exit code 1. No metrics recording or test failures were suppressed.

Controller-reported cleanup evidence: after a private backup, only new fixture records selected by validated IDs, absence from the pre-upgrade backup, fixture owners and allowlisted titles were removed (25 meetings, 20 changelogs). Original meeting/changelog/attendee counts remained 44/33/67; XP/game statistics were unchanged. This agent did not independently access production to verify that cleanup; the evidence is from the controller.

## Limitations and next step

Test harnesses verify production functions using temporary databases and injected transport boundaries. They do not prove actual Discord rendering/delivery, live provider credentials, production restart, production ACL state or the requested role reset. Controller owns those operational steps. Expected SQL-trigger failure diagnostics and Node's experimental SQLite notice appear in passing tests.
