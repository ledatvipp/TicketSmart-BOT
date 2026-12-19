# Discord leveling and card polish

Date: 2026-10-23. Status: DONE_WITH_CONCERNS. Implementation, scoped independent review and authorized guild/local setup are complete; runtime remains offline and broad tests retain one unrelated timing failure.

Work context: `C:\Users\hp\IdeaProjects\Discord\discord-bot-production`.

## Changes

- `src/services/chatLevelService.js`: recognizes only internally prepared immutable configs for an O(1) normalization fast path. Raw config still validates; non-finite/non-JSON values cannot collide with JSON-null/default cache entries. A regression primes null then rejects Infinity/-Infinity/NaN, and1000 prepared reads perform0 serializations.
- `src/bot/utils/api.js`: prepares the chat config once per existing API config-cache refresh. Ticket/other config fields keep their shape; existing stale-generation/retry protections remain.
- `src/bot/utils/rank-card.js`: consistent shared avatar failure fallback/retry for synchronous or async failures, without increasing worker concurrency. Vietnamese headings, tier-color shield artwork, no invented reward panel for zero-grant level-ups, bounded wide/Unicode names, and large-number text sizing preserve card dimensions1000x360/420 and existing rank/reward data.
- `src/services/chatLevelSetup.js`, `scripts/setup-chat-levels.js`: pure dry-run planner and explicit-guild CLI, guild/channel/bot/hierarchy proof, role reuse before creation, permission-zero new roles, reject unsafe channel-overwrite grants, distinguish null saved policy from unrelated GuildConfig rows, consistent SQLite backup, config fingerprint/CAS and read-back. No Gateway connection, member edits, messages, XP reset or grants.
- `tests/chat-level-upgrade.test.js`, `tests/chat-level-setup.test.js`, `tests/level-card-polish.test.js`: real isolated SQLite service checks, config collision, queue/capacity, avatar failure sharing, typed identity/reward safety and actual worker PNG regression.
- `docs/level-chat-usage.md`, `README.md`: setup commands, bounds, reward-authority boundary and runtime limits.

The rank-card worker itself remains unchanged: existing font files, memory cap, timeout and awaited worker termination already provide the appropriate bound. XP, anti-repeat ledger, durable reward queue, service leases, role highest-only policy and database schema stay unchanged.

## Images

Actual renderer output with explicitly illustrative profiles, not guild analytics:

- Node repo `plans/20261023-level-polish/reports/samples/sample-rank-card.png`
- `sample-level-up-card.png`
- `sample-extreme-card.png` (48-wide-character name, level100000)
- `before-rank.png`, `before-level-up.png` retained for comparison.

All final samples were regenerated after the last renderer edit and visually inspected. No remote artwork/resource download or image-generator placeholder is used; original SVG art is rasterized by the production Resvg worker.

## Verification

- Initial focused33/33 and reviewed focused26/26 (including unit-runner isolation proof) passed.
- Initial full run:874 tests,873 passed, one existing isolation-runner ETIMEDOUT under heavy load. Log retained as `reports/full-tests.log`. Isolated rerun passes in7s with inherited DB checksum unchanged and failing-test exit propagation proved.
- Complete bounded unit suite:877 tests,876 passed, one existing MOVE-TX-1 ticket-move race assertion failed (expected1 success,observed2), zero skips. The same test passed in the initial full run and isolated rerun. Untouched ticketService reads each current ticket before its OCC transaction; the test launches four calls without a shared-read barrier, so late calls can legitimately read the first winning new option. No ticket behavior/test was changed. All files run using temporary migrated SQLite, operational credentials removed and test-concurrency2. No timeout/assertion/test selection was weakened. Reproducer: `reports/run-isolated-suite.mjs`; output: `reports/full-tests-bounded.log`.
- Syntax:363 JS files/67 Vue components passed (`reports/syntax-final.log`).
- Security source scan passed (`reports/security.log`).
- Migration chain:26 migrations,57 expected tables, no FK errors (`reports/migrations.log`). No operational migration applied.
- Vite production build passed (`reports/build.log`).

## Target and setup evidence

- Intended env GUILD_ID resolves live to `1390328557040828569`, IS7MC COMMINITY; BOT_TOKEN authenticates the IS7MC NETWORK bot, ID1503783711815241748. No token/secret is in reports.
- Effective Prisma DATABASE_URL verified via PRAGMA: bot repo `prisma/data.db`, initially0 GuildConfig/XP/grant rows. Root `data.db` and `prisma/dev.db` also have no guild config. API localhost30023 unreachable; no running bot/API entrypoint was identified. No duplicate bot was started.
- Verified role1543196526946291783, main chat1509925929722445864. REST effective permission check confirms verified members can view/chat and bot can send images/manage roles. Bot has higher role Bot at position44 before setup.
- Reviewed pre-apply dry-run: `reports/guild-level-2026-10-23T15-21-20-721Z.json`; exact bot/top-role, verified-role and channel descriptors are included. Six safe role creations planned: Đồng1, Bạc5, Vàng15, Bạch Kim30, Kim Cương50, Huyền Thoại75. Existing matching safe roles were absent.
- New config keeps XP20/cooldown60 and existing anti-farm defaults, requires verification, permits only main chat and enables card presentation. Financial rewardSpins0/rewardMilestones[] until Minecraft/HMAC authority is configured and verified; env has no level service secrets. Role milestones are the configured rewards; no financial grants created.
- Authorized setup applied at2026-10-23T15:34:41Z (22:34 Asia/Saigon), after final independent scoped review PASS. Receipt: Node repo `plans/20261023-level-polish/reports/guild-level-applied-2026-10-23T15-34-41-159Z.json`. Only six new role creates and one local `GuildConfig.chatLevelConfig` initialization were performed. Permissions read-back is0 for every new role; no member/message/reorder/financial routes were called.
- Consistent backup: Node repo `backups/chat-level-setup/2026-10-23T15-34-41-159Z/before.sqlite`, SHA256 `66aca63fcabd88cf1b59d8701b1b67517c7948a5ce3d6a1dc92b0b8ae501b81d`; original config and created-role journal are alongside it. Backup and current DB integrity checks both return `ok`.
- Exact saved config SHA256 `5fdbb4dd7a6b7963a0a94db1d643b5efca1ec7f99b703bd3bd55e44618a2b951`. Database read-back `reports/setup-readback.json` confirms GuildConfig0→1; ChatLevelProfile/ChatLevelMessage/ChatLevelRewardGrant remain0. No operational migrations applied.
- Idempotent post-apply dry-run `reports/guild-level-2026-10-23T15-34-56-585Z.json` proposes six `preserve` actions and zero creates; rewardSpins remains0. Runtime was not started.

Created role mapping:

| Minimum level | Role | Discord role ID |
| --- | --- | --- |
| 1 | Level • Đồng | 1563214102480953545 |
| 5 | Level • Bạc | 1563214100379738262 |
| 15 | Level • Vàng | 1563214098458742804 |
| 30 | Level • Bạch Kim | 1563214095937835167 |
| 50 | Level • Kim Cương | 1563214093278777495 |
| 75 | Level • Huyền Thoại | 1563214090766393464 |

## Review and operational boundary

Independent review: parent `reports/discord-leveling-independent-review.md`. Four findings were fixed and regression-tested: non-finite cache collision, null-policy financial default, private-channel role reuse, and missing token identity/hierarchy proof. Final scoped source/evidence re-review PASS confirmed all four fixes and the all-create/spins0 proposal before apply. The unrelated broad-suite ticket timing failure remains visible above.

No commit/push, bot startup, message send, member-role assignment, XP/data deletion/reset, financial award or grant retry. Local changes and REST setup read-back do not prove Discord desktop/mobile presentation, slash/prefix delivery, role sync on a genuine level-up, bot hot-load or Minecraft payout. Runtime is offline and requires operator activation after review.

## Exact edited source and documentation

Paths below are relative to the Node bot work context. No package/dependency/schema/migration or ticket implementation was changed.

- `src/services/chatLevelService.js`
- `src/bot/utils/api.js`
- `src/bot/utils/rank-card.js`
- `src/services/chatLevelSetup.js` (new)
- `scripts/setup-chat-levels.js` (new)
- `tests/chat-level-upgrade.test.js`
- `tests/chat-level-setup.test.js` (new)
- `tests/level-card-polish.test.js` (new)
- `docs/level-chat-usage.md` (new)
- `README.md`
- `plans/20261023-level-polish/plan.md` and its reports/samples/evidence. `src/web/dist/` is the existing Vite build output, not edited web source.

Operational outputs are the six additive remote roles, intended local `prisma/data.db` chat config, consistent private backup and receipt. Do not include the SQLite backup or dotenv credentials in source control/releases.
