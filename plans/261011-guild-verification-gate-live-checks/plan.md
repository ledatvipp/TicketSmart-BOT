# Guild verification gate and remaining live checks

Date: 2026-10-11 (Asia/Saigon)
Status: guild setup and runtime checks complete; authenticated browser/OAuth proof pending

User authorized inspecting remaining dashboard/OAuth/ticket delivery checks and gating categories 1390328557695143950, 1391381175708418180, 1390342102163918960 in guild 1390328557040828569 with verification role 1543196526946291783.

- [x] Inspect current category/child permissions; save private snapshot before mutation.
- [x] Apply View Channel gate without changing other permission bits, unrelated channels, roles or XP. Verify all actual non-admin human members and role combinations; document Discord owner/Administrator bypass.
- [x] Check browser login redirect and OAuth authorization/login page; real API cookie refresh/logout and invalid-state rejection verified. Repair proven cookie-contract/account-race bugs; nine focused tests and independent review pass.
- [x] Verify ticket panel and approved reply delivery in an isolated private operational test ticket, without notifying players; retain audit/evidence and clean owned test resources safely.
- [x] Record outcome, limits and rollback paths in [rollout report](reports/rollout.md).
- [ ] Complete authenticated browser Playground/Discord interactions and end-to-end OAuth: current browser has no authenticated user; configured callback origin did not respond within 8 seconds from this host. User login handoff requested; no response yet. Do not change OAuth registration or unrelated secrets to bypass this limit.

Verification: 413/413 full isolated tests; 21 SQLite migrations/50 tables/FK clean; syntax 260 JS/34 Vue; security and 169-module web build pass. New built asset served byte-identically by operational API.

Private backup/journal: logs/upgrade/261011-guild-verification-gate/. Previous upgrade evidence: ../261010-2052-admin-ai-moderation-and-targeted-verification-role-reset/reports/rollout.md.
