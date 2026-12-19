# AI/moderation documentation

Date: 2026-10-07. Status: DONE_WITH_CONCERNS.

## Summary

Updated README to actual npm/SQLite/Prisma/Vue/Vite setup and added Vietnamese AI/moderation operations guide and local decision journal. Owned only README.md, docs/ai-moderation-usage.md, docs/journals/261007-ai-moderation.md and this report; other agent edits preserved.

## Findings

Guide covers provider key isolation/encryption/testing, native MiniMax chat payload, thinking budget, separate OpenRouter embeddings, public allowlists, purpose context separation, helper learning and all-source review/current votes/private confirmation. Includes gentle moderation thresholds, nine manual commands, bounded purge preview/batches, current native permissions/hierarchy, GuildModeration intent, staff-only log, durable outbox statuses/errors, fixed deadline/retention, rollback and backup-before-migration deployment.

README removes obsolete PostgreSQL, pnpm, Next.js and root web directory claims; explains supervisor applies migrations before runtime and dev Vite uses 5173 while production Express serves built dashboard on PORT.

## Validation

Claims were checked against current package manifests, schema, config/controller, provider adapter, bot support handler, moderation policy/service/commands/worker/permissions and Vue views, plus implementation reports. No operational database, dotenv or runtime was opened/changed. All relative documentation links resolved; direct whitespace/conflict-marker checks passed. README is 90 lines, usage guide 134 lines and journal 23 lines. No application tests run by this documentation subtask. Git diff was unavailable because the checkout is not a Git repository; `.claude/scripts/validate-docs.cjs` is absent.

## Concerns and next steps

Final tester/reviewer results pending; docs and journal intentionally do not assert all gates passed. No real Discord/MiniMax/OAuth/browser or production migration/restart was verified. No AgentWiki publish attempted. Controller owns final plan completion and final verification summary.
