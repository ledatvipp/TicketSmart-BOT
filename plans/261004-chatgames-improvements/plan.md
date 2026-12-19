---
title: ChatGames reliability and Vietnamese UX
status: completed
priority: P1
effort: medium
branch: unavailable-local-checkout
tags: [chatgames, discord]
created: 2026-10-04
---

# ChatGames improvements

Scope: repair broken service exports and question delivery lifecycle, improve question rotation and numeric answers, and expose existing settings with concise Vietnamese help/embeds. Preserve XP defaults, single-winner transactions, existing commands/API, and database schema. No deployment, bot restart, new game categories, or production data writes.

## Phases

- [x] [Implementation and verification](phase-01-chatgames.md)

## Acceptance

- ChatGames imports successfully; existing tests and syntax checks pass.
- Delivery opens only after Discord acknowledges the prompt, using its creation time. Failed sends cancel PENDING rounds; uncertain sends remain recoverable without resending. Recovery trusts only the current bot and exact round marker.
- Temporary config/history-fetch failures do not cancel rounds or mark presentation complete.
- Explicit disable/channel-switch cancellation reschedules atomically instead of leaving the active lifecycle's one-day scheduling hold.
- Static questions prefer available unseen questions across enabled categories, then the least recently used question. Arithmetic avoids recent keys even when RNG repeats.
- Numeric normalization preserves signs and decimal separators; Vietnamese matching remains compatible.
- Vietnamese questions avoid subjective city-of-origin wording and current province assumptions; existing persisted rounds keep their own answer specs.
- Existing `/chatgames` commands remain; help and admin options explain/expose existing validated settings. Question/result embeds retain the question and respect answer disclosure settings.
- No schema/env/default-reward changes. Document local verification separately from Discord-live proof.

Dependencies: installed Node dependencies and existing generated Prisma client. Review evidence and validation reports go in `reports/`.

Completion: all seven phase tasks complete. See [validation](reports/validation-report.md), [source review](reports/code-review.md), [change inventory](reports/change-inventory.md), and [usage](../../docs/chatgames-usage.md). Verification covers local sources and isolated SQLite; live Discord verification remains outside this task.
