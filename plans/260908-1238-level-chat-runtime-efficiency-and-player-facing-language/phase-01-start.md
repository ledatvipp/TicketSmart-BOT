---
title: "Prepared config and refined reward language"
status: completed
---

# Phase 1: Prepared config and refined reward language

## Overview

Prepare and reuse immutable Level Chat runtime configuration for cached Discord config objects, then standardize the messages seen by members and dashboard operators.

## Requirements

- [x] Preserve existing config validation for API/admin calls and existing anti-repeat/profanity rules.
- [x] Avoid recalculating normalized configuration and per-term regular expressions for each message under the same cached config.
- [x] Keep operational states and retry eligibility intact, but render friendly Vietnamese labels and neutral guidance instead of internal names or raw error data.

## Implementation Steps

1. Add a bounded runtime preparation path in `src/services/chatLevelService.js`; reuse it from `src/bot/events/messageCreate.js` without changing direct service callers.
2. Update Level Chat Discord commands and dashboard reward presentation, preserving endpoint payloads.
3. Add focused tests for runtime preparation/cache reuse and user-facing status mapping; run targeted suite, syntax check, and dashboard build.

## Todo

- [x] Implement and test the service/runtime path.
- [x] Implement and test the presentation language.
- [x] Verify the affected project checks.

## Success Criteria

- [x] No changed user-visible Level Chat message exposes a raw backend state, ID, exception or internal workflow term.
- [x] Prepared configuration is safe to reuse until the bot config cache refreshes.
- [x] Tests prove behaviour and output; build completes.
