# Implementation

Status: completed — local implementation, final verification, independent repair review and documentation (10/10/2026).

Context: `docs/ai-moderation-usage.md`, existing completion adapter and staff option-scope policy.

- [x] Replace database inspector with explicit safe projections; correct diagnostics counts and latest-message selection; require ticket scope.
- [x] Replace context router with intent-specific, redacted context; bounded history, completion, cooldown, cache and token reporting.
- [x] Add scoped ticket AI summary preview and explicitly approved save with source fingerprint, audit and dashboard control.
- [x] Add standalone role-reset preview/apply/restore tool with private backup, current hierarchy/permissions checks, failure journal and no implicit live operations.
- [x] Test touched contracts and run full useful checks; see [tester report](reports/ai-assistance-test-report.md).
- [x] Update operator documentation and concrete implementation journal; see [finalization](reports/finalization.md).
- [x] Verify all independent-review repairs against final source and close review concerns; see [review](reports/review.md).

Files: `src/intelligence/{database-inspector,system-diagnostics,system-context}.js`, AI controller/routes, ticket summary controller/routes and Vue view, new role-reset scripts/services/tests/docs.

Risks: private content sent to selected provider, stale summaries, mass role removal and automatic role re-grant. Mitigations: redaction, explicit permissions, bounded context, current-source comparison, approval, durable role snapshot and per-member rechecks. Rollback source/UI or disable use of new endpoints; restore roles only using verified snapshot and explicit operator command.

Operational validation is outside this local implementation gate: no deployment, process restart, operational database/provider access or real guild role changes. Later operator checks must use the documented workflows and a sandbox first. Models that require reasoning may reject these calls; no silent override. Local input-token estimates are not billing or a savings claim.
