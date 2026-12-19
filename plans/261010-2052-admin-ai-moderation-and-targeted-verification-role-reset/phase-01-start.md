---
title: "Phase 1: Start"
status: complete
---

# Phase 1: Start

## Overview

Deliver targeted role removal, deterministic player services and admin-reviewed AI assistance; integrate, verify and deploy.

## Requirements

- [x] Targeted CLI mode preserves legacy snapshots, removes only target and can restore recorded attempts safely.
- [x] Player/ticket/public learning/moderation has no model calls; FAQ requires score >=0.85, gap >=0.15, per-user 60s/per-channel 30s cooldown.
- [x] Public Q&A needs direct staff reply; ticket resolution uses deterministic extraction; private source publication still needs review.
- [x] Spam uses existing five/15s or three-channel/30s evidence; unknown invites/domain blacklist handled without automatic timeout/ban/slowmode.
- [x] Admin Playground drafts are editable, source-bound, actor/guild-bound, expire in 10 minutes and apply exactly once with fresh authorization.

## Implementation Steps

1. Back up source, consistent SQLite and encryption environment privately before editing.
2. Implement disjoint module slices, then integrate shared schema/config/policy contracts.
3. Run focused tests, full suite, isolated migration check, syntax/security/build and independent review.
4. Configure selected channels and admin-only policy, apply additive migrations, start supervisor and inspect actual readiness.
5. Create fresh targeted snapshot, inspect counts/role differences, apply and read back guild role-holder count.

## Todo

- [x] Implementation and integration.
- [x] Verification and independent review.
- [x] Documentation and rollback guidance.
- [x] Operational startup and targeted live reset: 216 humans, including 4 staff; zero remaining holders and unresolved failures. See [rollout](reports/rollout.md).

## Success Criteria

All accepted behaviors verified, runtime health reported truthfully, reset success/skips/errors and remaining-holder count recorded. Rollback uses private source/database backup and targeted role snapshot+journal; preserve new unrelated roles. Never restore an old database over new production writes without a deliberate recovery decision.
