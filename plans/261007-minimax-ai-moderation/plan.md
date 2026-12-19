# MiniMax, AI hỗ trợ và kiểm duyệt nhẹ

Status: completed locally on 2026-10-07; scope approved by user. Operational deployment and real Discord/provider checks remain separate.

## Phases

1. Provider MiniMax/OpenRouter, encrypted credentials, strict output validation.
2. Public FAQ/chat isolation and reviewed conversation/ticket learning.
3. Gentle moderation, durable cases/outbox, native permission checks and commands.
4. Shared schema/config/runtime, Vue dashboard and Vietnamese setup documentation.
5. Focused tests, full regression, isolated SQLite migrations, syntax and web build; final review.

All five phases are complete locally. Final verification: **169/169 tests**, 19 migrations/45 tables with no foreign-key errors, schema validation, syntax (214 JS/32 Vue), security scan and Vue build (165 modules) passed. The focused integration run passed 88 tests.

## Handoff

- [Vietnamese setup and operation guide](../../docs/ai-moderation-usage.md)
- [Final verification and limits](reports/verification.md)
- [Source review and repairs](reports/final-review.md)
- [Resolved-ticket background learning](reports/ticket-learning-worker.md)

No operational database migration, process restart, live Discord/provider call or deployment was performed. Keep new features disabled until an administrator deploys the additive migration, verifies provider access and selects real channel/role scopes.

## Acceptance

- Preserve saved provider, current ticket behavior, ChatGames and XP contracts.
- New public features default disabled with empty channel lists.
- No private knowledge publication without current authorized review and explicit confirmation.
- No automatic kick/ban; spam requires deterministic evidence and strict AI confirmation.
- Case/action deduplication, fixed expiry/deadlines and current execution permissions.
- Separate local verification from real Discord/MiniMax checks.

## Dependencies and rollback

Additive SQLite migration must be deployed before starting new code. Validate migration only against temporary databases during development. Back up operational database before an administrator deploys. Disable affected features through dashboard before rolling back runtime; retain additive columns/tables and candidate/case records. Reports are stored in `reports/`.
