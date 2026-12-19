---
title: "Admin AI moderation and targeted verification role reset"
description: "Approved implementation: targeted verification reset, deterministic player services, admin AI drafts and operational rollout."
status: complete
priority: P1
effort: ""
tags: []
created: 2026-10-10
---

# Admin AI moderation and targeted verification role reset

## Overview

Implement the user-approved 10/10/2026 plan. Guild 1390328557040828569; remove only verification role 1543196526946291783 from all human holders, with operator 877921590573166693. Preserve other roles, XP and external verification records. Model calls are for authenticated admin work only. Player FAQ, moderation and Q&A collection use rules.

## Goals

| # | Goal | Priority |
|---|------|----------|
| 1 | Preview/apply/restore targeted role removal, including staff/operator | P1 |
| 2 | Zero player/background completion or embedding calls; reviewed deterministic Q&A/FAQ | P1 |
| 3 | Gentle deterministic spam/domain/invite protection in six selected channels | P1 |
| 4 | Two-button ticket panel; editable, expiring, authorized admin AI drafts | P1 |
| 5 | Verified backup, migrations, build, supervisor startup and actual role reset | P1 |

## Phases

| # | Phase | Status |
|---|-------|--------|
| 1 | [Phase 1: Start](./phase-01-start.md) | Complete |

## Success Criteria

- [x] Focused and full tests, syntax, security, isolated migrations and web build pass.
- [x] Independent permission/lifecycle review has no unresolved important findings.
- [x] New behavior is deployed and runtime verified; source/database/encryption environment backed up privately.
- [x] Fresh snapshot reviewed, targeted reset executed and remaining holders counted: 216 humans removed, including 4 staff; zero remaining holders and unresolved failures.

Operational evidence and remaining live-test limits: [rollout report](reports/rollout.md), [Discord role read-back](reports/role-final.json).

Selected channels: 1509925929722445864, 1412018905399951431, 1480113802761732187, 1493617706010935457, 1500489563477639208, 1502994644450152551. Exclude staff, logs, word games, image channels and private tickets from public collection/moderation. Retain ACL checks for member-gated source channels.

Reports are in `reports/`. No Git repository exists; do not invent commits or PRs. User authorized deployment, source/database additive migrations, supervisor start/restart and targeted live role removal. Do not change secrets, unrelated configs or external identity data.

<!-- slug: admin-ai-moderation-and-targeted-verification-role-reset -->
