# Level Chat polish and safe guild setup

Date: 2026-10-23. Status: DONE_WITH_CONCERNS. Scoped implementation/review/setup are complete. See [completion report](reports/completion.md) for exact artifacts, role IDs, backup/read-back and broad-suite timing failure.

## Context

Node25, discord.js14, Prisma SQLite, original Minecraft SVG cards rasterized by bounded workers. Existing XP/reward/anti-repeat/role contracts stay intact. Relevant files: chatLevelService.js, messageCreate.js, rank-card.js/worker, chat-level-upgrade.test.js and chatLevel.test.js. No local generic AGENTS; historical .agents/teamwork instructions belong to earlier scoped tasks and are not active ownership.

## Phases and acceptance

1. Improve repeated normalized-config reads and failed-avatar sharing without changing raw-input validation, XP/reward or concurrency/drop contracts. Focused real service/worker tests must pass.
2. Refine rank/level-up card text fitting, Vietnamese hierarchy and original tier artwork; produce before/after PNGs from the actual renderer, inspect at normal size and high-level/long-name extremes. Preserve fixed1000x360/420 dimensions and CDN/avatar safety.
3. Reusable setup CLI: read-only dry-run default, exact target guild, role/channel permission verification, explicit apply, consistent SQLite backup and config fingerprint, reuse existing safe tier roles before creating permission-zero roles. Only local GuildConfig field initialization; no member edits, messages, XP/reward grants or role reorder. Financial spins0 until service authority exists.
4. Focused tests, syntax, complete isolated unit/migration tests and dashboard build. Controller owns independent review; no commit/push or runtime startup.

Effective DATABASE_URL resolves via Prisma to prisma/data.db. Initially config/profile counts0, root data.db also empty. Authorized setup created six zero-permission tier roles and one local GuildConfig; XP/message/grant tables remain0. Post-apply dry-run preserves all six roles and creates none. REST confirms intended IS7MC guild, verified role and main chat. Bot/API is offline. Runtime activation and real Discord card/role delivery remain separate.
