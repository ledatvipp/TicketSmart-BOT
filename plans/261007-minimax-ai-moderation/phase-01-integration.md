# Tích hợp

Context: [plan](plan.md), [ticket workflow](../../docs/ticket-usage.md).

## Files

- Provider/runtime/completion, classifier/answer/triage and OpenRouter embeddings.
- Public support/chat queue, conversation purpose, source-aware SmartLearn collection/review.
- Moderation cases/outbox, worker, native events and nine manual commands.
- Prisma additive migration, config/API/runtime hooks and three Vue dashboard pages.
- Vietnamese configuration guide and README setup corrections.

## Implementation and acceptance

Use existing encrypted credential store, knowledge lifecycle, candidate/revision/vote rules and ticket outbox. Keep saved OpenRouter settings. Validate structured output locally; recheck current configuration, source access and Discord authority at execution/publication. Public scopes start empty/disabled. Protect ticket access, XP and ChatGames flow from AI failures.

## Verification

Focused provider/support/moderation and real temporary SQLite persistence tests; full unit suite, migration chain, syntax, security scan and Vue production build. Review source-access boundaries, duplicate deliveries, fixed timeout expiry and old outbox kinds. Real Discord and MiniMax checks require an operational configuration and are reported separately.

## Rollback

Disable new features before reverting runtime. Back up operational database before migration deployment. Additive columns/tables can remain; retain pending candidates/cases. Development verification only uses temporary SQLite databases.
