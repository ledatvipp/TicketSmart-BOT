# ChatGames documentation report

Status: DONE

## Summary

Created `docs/chatgames-usage.md` in Vietnamese, covering players, all slash command options, admin permissions, defaults, numeric matching (including formatted negative values), global static-question rotation fallback, answer disclosure, delivery recovery, stale-round cancellation and rescheduling, restart registration, and migration boundaries. Added references for the four clarified Vietnam questions.

## Validation

- Compared the guide against current command, scheduler, service, normalizer, API controller, `ready` flow, and existing ChatGames migration.
- Confirmed local reference targets and checked trailing whitespace: 0 broken links, 0 trailing-whitespace lines.
- Consulted Discord's official Message Resource documentation on 2026-10-04: Get Channel Messages supports `limit` 1–100 and `before` pagination; linked directly in the guide.
- Opened and checked all four Vietnam question references on 2026-10-04: rice noodles, Hội An lanterns/Chùa Cầu, Sóc Trăng pía fillings, and Bến Tre coconut candy. Each page supports its linked claim; the guide avoids using historical administrative divisions as current answers.
- Rechecked `normalizeChatGameAnswer` and transactional `cancelStaleChatGameRounds`: numeric punctuation survives formatting, and successful stale cancellation reschedules the channel instead of retaining the 24-hour hold.
- Repository has no Git metadata, so `git diff --check` was unavailable. `.claude/scripts/validate-docs.cjs` is absent; used the focused checks above.
- No deployment, restart, production write, or live Discord proof claimed.

## Concerns

No documentation blockers. Source owners may continue edits; recheck the recovery and rotation wording if those contracts change.
