# ChatGames reliability and Vietnamese UX

Date: 2026-10-04. Scope: local source and documentation; no deployment or production data changes.

Missing declarations for two exported recovery/presentation queries caused a module `SyntaxError`, preventing ChatGames from loading. Restoring those queries repairs the scheduler's import contract.

The scheduler previously persisted `OPEN` before Discord acknowledged delivery, consuming answer time before a visible question existed. It now creates durable `PENDING`, sends once, then persists the message ID and Discord creation time together when opening the round.

Discord delivery and database persistence cannot share a transaction. An uncertain send or post-send database failure therefore leaves `PENDING` for history reconciliation rather than resending. Definite delivery rejection cancels and reschedules; transient config/history failures preserve retry state.

Recovery accepts only the current bot, rejects webhooks, and matches the exact round footer marker with its delimiter. Each round scans at most five 100-message pages per tick, retaining an in-memory cursor for later ticks; this prevents older unresolved rows from repeatedly scanning only the newest 500 messages. A restart resets cursors, while database round state survives.

Numeric-shaped answers retain signs, decimal punctuation, and formatting instead of falling through punctuation-stripping text normalization: `-16`, `1.6`, and `**-16**` cannot become `16`. Vietnamese text matching remains compatible.

Question rotation prefers unseen static questions across enabled categories, then the globally oldest recent question. Arithmetic has a deterministic unused-key fallback when random generation repeatedly collides. Vietnamese wording avoids ambiguous origin and administrative-boundary assumptions; persisted answer specs remain usable.

Disable/channel-switch cancellation now releases the one-day scheduling hold in the same transaction as cancellation. The conditional single-winner transition, XP/stat transaction, reward defaults, existing schema, and saved configuration remain intact.

Vietnamese help, existing-setting options, and result embeds improve player/admin clarity; [usage documentation](../chatgames-usage.md) owns the command manual. [Source review](../../plans/261004-chatgames-improvements/reports/code-review.md) verified focused tests and direct edge-case assertions; broader checks are reported separately when complete.

Local checks do not prove Discord-live delivery, slash-command registration, restart recovery, or multi-process database contention. No bot restart, publishing, or external sharing was performed for this journal.
