# Independent permission and lifecycle review

Date: 2026-10-10

Status: DONE

Independent source review and fresh local verification found no unresolved important findings after the corrections below. This report covers implementation readiness; it does not confirm deployment, a production migration, supervisor readiness, a live Discord send, or the authorized guild role reset.

## Acceptance and regression coverage

| Contract | Evidence and result |
|---|---|
| Targeted removal includes all human holders, including owner/operator/staff | `member-role-reset.js` makes bot status the only targeted exemption. Each write removes only the selected role; target permissions and bot/operator authorization are freshly checked. Unrelated role changes are preserved during apply and restore. Targeted and legacy snapshot policies remain separate and validated. |
| Preview, durable journal and restore | CLI defaults to preview, rejects mixed policy flags, binds apply/restore to the saved guild/operator and private snapshot directory. Journal intent is synced before a write; restore replays recorded selected-role attempts, including ambiguous accepted writes. Unattempted holders and already-restored members remain untouched. Guild locking and private Windows ACLs remain active. |
| Zero player/background completion and embeddings | Public FAQ/chat, ticket AI and legacy controls check missing/default admin-only policy before provider work. The central completion function rejects player purposes; the embedding function returns null before runtime/credential lookup. Closed-ticket and direct-reply extraction use deterministic routines. Explicit false retains the deliberate legacy policy contract. |
| Config bypass resistance | Provider request configuration accepts model/provider choices without accepting an `aiAdminOnly` body override. Both ordinary config update and setup autosave require ADMIN to change that policy. Approved configuration drafts allow selected FAQ/learning/moderation fields only, enforce safe thresholds and reject automatic AI/timeout/slowmode enablement. Provider credentials and unrelated nested settings are preserved. |
| FAQ confidence and cooldown | Selector requires public published knowledge, score >=0.85 and runner-up gap >=0.15. API now accepts explicit threshold zero so the handler can inspect the runner-up. Handler rechecks configuration and source-channel ACL before replying; concurrent checks enforce per-user 60s and per-channel 30s cooldowns. |
| Learning scope and publication privacy | Only explicit staff replies to actual questions are buffered in selected sources. Messages, helper membership, channel permissions and enabled configuration are rechecked before candidate persistence. Member-gated provenance remains PRIVATE with publication confirmation even if the channel later becomes public. Ticket extraction preserves current option/source restrictions. Admin knowledge revision creates NEEDS_ADMIN, never a published article. |
| Gentle deterministic moderation | Five similar messages/15s or identical messages across three selected channels/30s authorize spam evidence. Removed channels cannot contribute retained history. Exact domain/invite host boundaries are enforced; unknown invites create review only. Confirmed external invites and blocked domains are freshly rechecked before deletion. Target author, webhook status and content hash are checked immediately before each delete. Admin-only runtime suppresses automatic timeout and slowmode. |
| Moderation privacy and dedupe | Read/list/analysis checks cover every evidence channel, including cross-channel cases. Source changes and lost permissions after provider completion reject the result. Delete deliveries are distinct by channel; reminders retain the shared stable key used by staff review. Staff logs enforce restricted visibility. |
| Admin draft lifecycle | Fresh database ADMIN + config.manage and task permissions are required. Owner/guild/source fingerprint/revision/expiry are bound; edits use revision guards; expiry is 10 minutes. Approval claim, write/outbox and audit share a transaction. Concurrent approval applies once. Source/role changes while provider work runs reject generation. |
| Reply delivery and ACK | The first attempt reads current approved edited text through the bot-secret-only API and checks draft/ticket/guild/channel/actor identity plus fresh native actor access. Stable nonce and bot-authored exact markers support reconciliation. SENT requires a supported delivery outcome and Discord message ID; ACK, draft state and audit commit atomically. A lost ACK does not resend. |
| Ticket/XP/ChatGames boundaries | New panel has Gọi staff and Đóng plus required cluster selection when applicable. Existing IDs still authorize before redirects. Ticket creation/closure/transcript/rating and durable learning leases retain existing contracts. AI/moderation work starts without blocking the existing ChatGames and XP paths; role reset does not touch XP or external verification records. |

## Findings corrected during this review

1. Confirmed external-invite deletes were queued but the worker rejected category `advertisement`; the category guard now permits it and the invite recheck is reachable.
2. Cross-channel deletion used one dedupe key for all source channels; deletion keys now include channel. Non-delete keys preserve existing review/reminder idempotency.
3. Retained server history from channels removed from the allowlist could still authorize spam; retained history now filters the current allowlist and time window.
4. Moderation AI analysis originally checked only the triggering channel while sending cross-channel evidence; list and pre/post analysis now check every evidence source via `canReadModerationCase`.
5. FAQ API treated explicit threshold zero as absent, hiding a close runner-up; the bot search endpoint now preserves a finite explicit zero.

## Verification performed

Fresh integrated command:

```text
node --test tests/member-role-reset.test.js tests/ticket-panel.test.js tests/direct-reply-learning-runtime.test.js tests/deterministic-faq.test.js tests/ai-support-learning.test.js tests/ticket-learning-worker.test.js tests/admin-ai-drafts.test.js tests/admin-reply-delivery.test.js tests/admin-ai-policy.test.js tests/deterministic-moderation.test.js tests/moderation-delivery.test.js tests/moderation-policy.test.js
```

Result: **142 tests passed, 0 failed**. Tests use local Discord transport fixtures and isolated temporary SQLite databases; none performed live Discord mutations or used the operational database.

After the final shared-reminder-key correction, reran `deterministic-moderation`, `moderation-delivery` and `moderation-policy`: **37 passed, 0 failed**. Re-read the changed dedupe condition and its review-controller counterpart. Source review also covered new schema/migration, API authentication/routes, the draft editor and safe text rendering.

## Accepted operational limits and remaining proof

- Reply attempts after the first reconcile bounded message history and never resend. Even a known pre-send transient failure can later finish UNCERTAIN. Operator must inspect Discord/outbox before deciding whether to create a new draft; a missing marker in the bounded history is not proof that nothing was sent. This conservative contract was explicitly accepted by the controller.
- Discord does not provide transactional role CAS. Run a fresh targeted preview, inspect the exact before/after role differences, execute the authorized apply promptly, then read back human holders. Per-write target checks and independent role endpoints preserve unrelated roles but cannot make the preview immutable.
- Full suite, syntax/security checks, web build and production backup/migration/supervisor validation remain the controller/tester's gates. Local tests are not live proof.
- Rollout still must record private source/consistent SQLite/encryption-environment backup evidence, additive migration readiness, actual API/bot readiness, selected-channel policy, and reset completed/skipped/error counts plus remaining human holders. Recovery must preserve new production writes and unrelated roles; restoring an old database is a separate recovery decision.

Summary: Reviewed accepted high-risk contracts and integration touchpoints; concrete findings were corrected and local review tests pass.

Concerns/Blockers: No unresolved important implementation finding. Live rollout and role-holder proof are pending the controller's operational phase.

## Final member-channel and internal-summary review

Re-reviewed the final scope correction after the controller's live channel inspection found that all six approved channels deny @everyone read access. The earlier public-channel FAQ guard prevented the approved deterministic FAQ from running there; it was a real availability defect.

- `queueAiSupportMessage` selects `isSelectedMemberChannel` only for missing/true admin-only deterministic support. Explicit false retains the existing public-only player-AI scope. Empty/nonselected channel lists, bot/webhook messages, private threads and ticket-like names continue to fail closed.
- Deterministic FAQ checks the selected channel and bot read access before search. After search it forces fresh bot and author member fetches, fresh role data and a fresh channel fetch. Missing membership, revoked ViewChannel/ReadMessageHistory, revoked bot SendMessages/EmbedLinks, changed allowlist/config or changed policy prevent a reply. The final helper receives the freshly fetched bot explicitly, so stale `guild.members.me` cannot authorize sending after its source-access role was removed.
- The article selector still requires PUBLIC + PUBLISHED + enabled and the existing score/gap checks. Search explicitly disables embeddings. Member-channel source visibility for collection remains a separate @everyone check; private provenance and explicit publication confirmation remain sticky. Learning freshness also refreshes bot membership.
- `ticketPanel.js` no longer reads or renders `ticket.aiSummary` under any AI policy or auto-summary setting. ADMIN summaries remain internal, including after reverting to explicit legacy AI configuration. Two-button and required-cluster behavior are retained.
- Draft and read-only moderation metadata now include processing elapsed milliseconds and bounded `dataScope` identifiers (guild, kind, target, limited=true). These fields add no raw source text or credentials and are displayed as Vue text. Existing approval/source/owner guards are unchanged.
- Configuration-draft instructions now spell out string Discord IDs, CSV support IDs and nested object patches. Validators still reject numeric IDs; a malformed provider response cannot persist or apply a configuration change.

Fresh independent checks on the corrected source: **39/39** FAQ/direct-learning/learning-worker tests, **1/1** member-channel queue-to-HTTP-API-to-reply transport test, and **34/34** ADMIN draft + ticket panel tests. The fresh-member regression supplies an allowed cached bot but a revoked fresh bot and covers read/send/embed and author access revocation. No reviewer-run test used production data or performed live Discord writes.

Controller-owned `provider-smoke.json` records a successful live OpenRouter OK request (22 tokens, reasoning 0). `admin-draft-smoke.json` records an unapplied configuration DRAFT (1,572 tokens, reasoning 0); it is proof of generation, not configuration application or Discord delivery. The tester report records 399/399 on the preceding source snapshot. Final full checks/build on the corrected member-channel source remain with the controller. Actual targeted role apply/read-back and ADMIN reply Discord delivery still require their separate operational evidence.

Final review outcome: **No unresolved important implementation findings** in the reviewed correction. Accepted uncertain-delivery and live-proof limits above still apply.

## Test isolation correction and superseding verification evidence

The controller discovered that earlier full-suite execution inherited the operational `.env`. Static auth imports in the original E2E fixtures initialized the Prisma singleton before their temporary DATABASE_URL was assigned. Those runs added fixture Meeting/Changelog rows and made actual admin-purpose provider requests. Therefore, the earlier full-suite counts must not be described as proof of operational isolation or zero live provider side effects. This is a test-harness defect, separate from the player/background provider guards reviewed above.

The corrected `scripts/run-unit-tests.js` migrates a fresh SQLite database under an owned realpath-checked temporary directory, then spawns the Node test runner with its DATABASE_URL established before any application imports. Guild/provider/bot credentials are explicitly blank; JWT/encryption values are test-only and API_URL points to localhost port 1. `.env` loading cannot replace those established environment values. Temporary database cleanup verifies its resolved directory before recursive removal, and failing test/runner exit status is preserved. E2E auth imports now occur after temporary database configuration.

Independent `node --test tests/unit-test-runner.test.js`: **1 passed, 0 failed**. Its real subprocess starts with an inherited sentinel SQLite database and nonempty fixture credentials, asserts the isolated environment, writes real usage counters only to the new migrated temporary database, checks the sentinel's byte hash is unchanged, verifies cleanup, and confirms an intentional assertion failure exits 1. No production connection or provider request is required by that regression.

Controller/tester-owned `final-isolated-tests.log` records **404 tests passed, 0 failed, 0 skipped**, followed by **21 migrations / 50 expected tables / empty foreign-key check** under the corrected runner. This supersedes the earlier 399/404 test evidence for isolation claims.

Controller-owned cleanup evidence in `test-isolation-cleanup.json` records original Meeting=44, Changelog=33 and MeetingAttendee=67 counts preserved, with ChatLevelProfile=0 and ChatGamePlayerStat=0. The controller reports making a consistent pre-cleanup backup and deleting only newly introduced row IDs absent from the earlier snapshot and matching exact fixture actor/title allowlists; actual usage/audit and preexisting records were retained. The reviewer inspected the artifact, not the production database or cleanup operation, and does not independently certify those writes. This was scoped cleanup, not database rollback.

The direct-fixture follow-up is resolved. Source review confirms that `meetings-api`, `changelogs-api`, `e2e-meetings`, `e2e-changelogs`, `e2e-ai-scheduler` and `adversarial-m2` establish their temporary DATABASE_URL and explicitly blank guild/provider/bot credentials plus replace API_URL before importing application auth/database/routes. The four formerly static auth imports are now dynamic after environment setup; E2E fixtures use and close the isolated shared singleton. Tester-owned standalone logs record **50/50** for the four E2E/adversarial fixtures and **22/22** for the two API fixtures, with zero skipped tests. These additive fixture safeguards change test setup only; the full isolated runner was not redundantly repeated after them.

Final isolation review outcome: **No unresolved important finding** in the corrected runner or six fixture entrypoints. Earlier actual test side effects and controller-owned cleanup evidence remain explicitly documented above; corrected tests cannot retroactively prove the earlier execution was isolated. Discord delivery and live targeted-role results remain separate controller-owned rollout evidence.
