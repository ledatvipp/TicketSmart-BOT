# ChatGames plan review

Date: 2026-10-04
Status: approved with concrete implementation safeguards

The plan matches the observed failures and existing configuration/API boundaries. Restoring the two missing declarations is required before imports and tests can run. No schema, reward-default, deployment, or new-category expansion is needed.

## Required safeguards

1. Distinguish send failure from persistence failure. Successful `channel.send` followed by an `openChatGameRound` database error must remain PENDING for recovery. Only definite send rejection may cancel; timeout or connection loss may have delivered the prompt.
2. Start the answer window at the acknowledged message creation time, passing its ID and timestamp together. Preserve the conditional OPEN-to-WON claim and award transaction.
3. Recovery must require the current bot user ID and an exact round-ID marker boundary. Existing `author.bot` accepts other bots, and `includes` confuses round 1 with round 10. Retain the existing footer prefix for compatibility.
4. Failed history reading must not become an empty successful result. Failed config loading must not become an empty disabled config that cancels active rounds. Mark a missing prompt settled only after a confirmed unknown-message response, rather than timeout, permission error, or rate limit.
5. A 30-message history page can omit a delivered prompt in a busy channel. Keep uncertain PENDING rounds durable and never resend automatically; document bounded recovery limitations if older-history recovery remains outside scope. Preserve legacy OPEN-without-ID recovery before expiry or explicitly handle newly EXPIRED rounds.
6. Numeric normalization must reject sign changes and decimal-value changes while preserving Vietnamese text matching. Numeric-shaped input must not fall back through punctuation-stripping text normalization. Existing unversioned answerSpec JSON must parse without a schema migration.
7. Use the most-recent-first history supplied by `createDueChatGameRound` for least-recent static fallback. Arithmetic needs a finite deterministic fallback after repeated RNG collisions.
8. Config settings/ranges are already validated by `normalizeChatGamesConfig` and allowlisted by the controller. Keep admin permission checks and partial patches. Command registration is separate from local builds; document pending Discord-live registration/proof.

## Focused verification

- Imports and restored query exports.
- Prompt acknowledgment before OPEN, with exact message creation timestamp.
- Definite failed send cancels once; ambiguous send or successful-send/open-error stays recoverable without another send.
- Config/history/edit failures retain state for retry; only confirmed missing messages settle presentation.
- Recovery rejects other bots and adjacent marker IDs and accepts the current bot's exact marker.
- Cross-category unseen selection, least-recent fallback, constant-RNG arithmetic collision fallback.
- Signed/decimal numeric non-equivalence, Vietnamese compatibility, legacy answerSpec fallback.
- Existing defaults, commands, admin authorization, and OPEN-to-WON single-winner invariant.

Run focused tests first, then the repository tests, syntax checks, and build required by the plan. Local tests cannot prove Discord delivery, command registration, or live multi-process transaction behavior.
