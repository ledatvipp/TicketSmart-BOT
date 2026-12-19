# Implementation and verification

Context: `src/services/chatGameService.js`, `src/bot/jobs/chatGames.js`, `src/bot/commands/chatgames.js`, `tests/chatGame.test.js`, `src/services/chatLevelService.js`, `src/api/controllers/chatGameController.js`, `prisma/schema.prisma`.

## Tasks

- [x] Restore missing `getChatGameOpenRoundsNeedingMessage` and `getChatGameRoundsNeedingPresentation` exports.
- [x] Improve numeric answer normalization and question rotation without schema changes.
- [x] Repair send/open ordering and recoverable failure handling; preserve exact bot/round identity and transient retries.
- [x] Release stale-round scheduling holds atomically after disable/channel changes.
- [x] Improve embeds and expose help/existing settings without replacing command contracts.
- [x] Add meaningful regressions and run focused tests, full tests, syntax checks and frontend build.
- [x] Review touchpoints and document usage/verified limitations.

Files to modify: service, job, command and chatgame tests. New files: focused delivery tests and a small presentation module only if useful; `docs/chatgames-usage.md`; plan reports.

Risks: Discord delivery and DB updates cannot be one transaction; keep durable PENDING records for reconciliation after uncertain delivery. Question identity markers must remain compatible. Legacy answer specs require fallback. Live Discord testing is outside this local implementation.

Rollback: restore only changed ChatGames sources/docs from a task-local backup; no database migration or data rollback required. This checkout has no Git metadata.
