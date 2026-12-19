# Verification — 2026-10-07

Status: DONE_WITH_CONCERNS — all local gates passed; live provider/Discord/browser proof remains open.

## Isolated integration proof

`node --test tests/ai-integration.test.js`: **20 passed, 0 failed, 0 skipped**.

The suite applies the complete SQL migration chain to a new temporary SQLite database. Immediately before the additive AI/moderation migration it inserts existing OpenRouter config, a pending candidate, an older vote and support conversation/message. Production modules are imported only after test DATABASE_URL, bot/API/JWT/encryption credentials, guild ID and NODE_ENV are set. No operational dotenv, database, provider or Discord connection is used. Express runs on a random localhost port; fetch/Axios external transports have controlled provider/Discord boundaries and reject unexpected destinations.

Covered through actual SQLite and production services/routes:

- Migration preserves saved OpenRouter selection/model, pending candidates, legacy votes and support history; added public features normalize disabled with empty channel scope.
- Real config/credential middleware checks current database staff on every request: missing/deleted staff produces 401 and viewer/demoted staff produces 403.
- Legacy OpenRouter and explicit MiniMax encrypted credential upsert, rotation, deletion and cache refresh; status/audit omit full plaintext keys and credentials remain independent.
- Connection test stores success only for actual OK output; rejected provider output is safely omitted. Invalid provider/model/thinking/token-budget/JSON config returns 400 and preserves saved OpenRouter model.
- Support/chat purposes and actual thread channel IDs isolate persistence, scoped clearing and expiry through database disconnect/reconnect.
- Aggregate AI counters persist success, invalid JSON and HTTP 401; exact request/failure/input/output/reasoning arithmetic remains available through the authenticated status route after reconnect. Counters omit prompts, answers and provider error bodies.
- Pending private candidate/source provenance survives reconnect without publication. Real current source access and explicit confirmation govern private publication; private questions do not become public aliases.
- Blank legacy vote fingerprints cannot count. Three controlled concurrent schedules exercise source merging during authorization, replacement-answer edits during stale review and source merging after voting but before publication.
- Actual ticket/moderation worker routes lease and acknowledge only their own kinds; case/outbox persists across reconnect and successful reminder ACK stores delivery proof.
- Manual warning completion atomically creates one notice; replay does not duplicate it. Exhausting notification delivery leaves the completed warning visible through the warnings API.
- Case list/detail checks every merged evidence source and rechecks changed Discord access. Intelligence listing excludes inaccessible source context.
- Thirty-day evidence cleanup removes text/hash/reason while preserving all channel/message/time metadata for ACL checks; ninety-day metadata cleanup deletes the case.
- Provider 401 in queued public chat preserves real ChatGames winner/XP and normal message XP. Provider failure during ticket assistance preserves actual message persistence and ticket message count.

## Final gates

All commands exited 0 after the implementation owners finished:

| Command | Result |
|---|---|
| `node --test tests/ai-integration.test.js` | 20/20 passed; 0 failed, cancelled or skipped; 9.83 seconds |
| `node --test tests/ai-provider.test.js tests/ai-support-learning.test.js tests/moderation-policy.test.js tests/moderation-delivery.test.js tests/ai-integration.test.js tests/ticket-learning-worker.test.js` | 88/88 passed; 0 failed, cancelled or skipped; 29.41 seconds |
| `npm test` | 169/169 passed; 0 failed, cancelled or skipped; unit suite 25.64 seconds. All 19 migrations passed; 45/45 expected tables and `FK_CHECK []`. |
| `npm run check` | Syntax passed for 214 JavaScript files and 32 Vue components. |
| `npm run db:validate` | Prisma schema valid. Executed the unchanged package script from an isolated temporary directory containing copies of package.json and prisma/schema.prisma, with the project Prisma binary on PATH and a temporary DATABASE_URL. Operational dotenv was not loaded and no database was opened. |
| `npm run security:scan` | Existing source scanner passed for its configured src/scripts patterns. This is scoped static scanning, not proof against every security defect. |
| `npm run build` | Vue/Vite production build passed; 165 modules transformed; 17.70 seconds. |

Full tests ran with explicitly assigned fake test bot/API/JWT/encryption/guild environment values and a non-operational DATABASE_URL. Individual database suites use their own temporary databases. No Prisma migration deployment command ran.

## Findings and limits

An integration test demonstrated that the config API accepted moderation JSON arrays. The controller owner repaired strict config object validation; the regression now passes. The reviewer/controller repaired approval/source races and evidence retention; the new database schedules confirm those repairs locally.

Real Discord permissions/actions, actual MiniMax/OpenRouter responses and rendered browser workflows remain unverified. No operational migration, bot/API startup, deployment, commit or package release was performed. The SQLite experimental warning and deliberate provider rejection/validation logs are expected test output. No coverage percentage is claimed.
