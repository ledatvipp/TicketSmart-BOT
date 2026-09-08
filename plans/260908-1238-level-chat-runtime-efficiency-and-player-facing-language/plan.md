---
title: "Level Chat runtime efficiency and player-facing language"
description: "Reduce repeat work in the chat-XP hot path and replace internal reward terminology in player-facing Level Chat surfaces."
status: completed
priority: P2
effort: "2h"
tags: [performance, ux, backend, frontend]
created: 2026-09-08
---

# Level Chat runtime efficiency and player-facing language

## Overview

Keep the existing XP, ledger, reward, role and API contracts intact while making the active Level Chat configuration reusable for a cached bot configuration. Replace raw reward states, IDs and error text in Discord and the dashboard with clear Vietnamese guidance.

## Goals

| # | Goal | Priority |
|---|------|----------|
| 1 | Reuse prepared Level Chat configuration on the message hot path | P2 |
| 2 | Present reward progress without implementation terms or raw failures | P2 |

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Phase 1: Start](./phase-01-start.md) | Completed |

## Success Criteria

- [x] A normal message processed with a cached bot config does not revalidate or rebuild the Level Chat config.
- [x] Regexes for configured reduced-XP terms are compiled once per prepared config, while matching behaviour stays unchanged.
- [x] Discord reward responses and dashboard state badges use Vietnamese, user-facing language only; no raw state name, grant ID, lease, retry or backend exception is shown.
- [x] Existing XP and Level Chat UI tests pass, alongside syntax and dashboard build checks.

## Scope boundary

No migration, level formula, moderation policy, ticket workflow, API-schema change, deployment or commit. The unfinished phrase "thêm 1" is not treated as authorization for an unspecified new feature.

<!-- slug: level-chat-runtime-efficiency-and-player-facing-language -->
