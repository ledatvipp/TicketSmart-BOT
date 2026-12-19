# Documentation update

Status: DONE
Date: 2026-10-10

## Summary

Updated Vietnamese README, AI/moderation usage, ticket usage and role-reset usage for the approved ADMIN-only AI/deterministic player services/targeted verification-role reset. Documentation describes selected-context durable editable ten-minute drafts, fresh actor/source authorization, revision/CAS approval, private SmartLearn provenance, deterministic FAQ thresholds/cooldowns, gentle rule-based moderation, two-button tickets/legacy redirects and exact-target preview/apply/restore.

## Verified claims and evidence

- Source read: src/intelligence/ai-policy.js; src/intelligence/support-config.js; src/bot/handlers/ai-support-handler.js; smartMessageHandler.js; ticketPanel.js; ticketInteractionHandler.js; src/services/admin-ai-drafts.js; member-role-reset.js; moderation-service.js; src/moderation/policy.js; invites.js; src/bot/jobs/admin-reply.js; autoActions.js; src/api/controllers/autoActionsController.js; src/services/ticket-ai-summary.js. Implementation/testing reports in this plan were read before drafting.
- UNCERTAIN delivery guidance explicitly requires staff to inspect Discord marker/content and audit/outbox before creating a replacement; no blind resend is promised.
- The controller supplied live evidence of private backups, operational migration20261010140000_admin_ai_drafts, supervisor/API/db health/bot ready at localhost25555, served web build, and real OpenRouter anthropic/claude-haiku-5.5 OK (22tokens, reasoning0). Docs now reflect those confirmed steps instead of the obsolete undeployed-schema statement. Existing ChatLevel/ChatGames disabled state remains described accurately.
- Targeted preview initially included all guild members. Latest source/report correction now stores only human target holders in snapshot.members while counts retain total/skip data; docs reflect corrected contract.
- Read role-final.json live proof: 3158 members read at 2026-10-10T14:58:41.590Z; 216 unique humans including 4 staff completed; zero apply skips, zero unresolved failures, zero human/bot holders remaining; only target removal journaled and original unrelated roles unchanged for all initial holders. First apply completed 119 with 97 transient failures; fresh remaining-holder snapshot completed 97/97. README/AI/role guide now mark reset complete. Actual ADMIN reply delivery, OAuth and ticket render remain unverified; provider OK does not imply those.

## Validation

Four touched docs have all local Markdown links resolving and an even number of fenced-code delimiters, rechecked after the source corrections and final reset evidence. All remain below skill defaults. Repo-specific .claude/scripts/validate-docs.cjs is absent, so a read-only Node check validated links/fences instead. No code/test/schema/secrets/deployment was changed by this slice. Controller reports final isolated verification: 404/404 tests plus 72 fixtures, 21 migrations, 50 expected tables, syntax 259 JS/34 Vue, security scan and build pass.

## Concerns and next step

The reported internal-summary exposure path was corrected: ticketPanel.js no longer renders aiSummary; reviewer confirmed 22 panel tests. FAQ was broadened to explicitly selected member-gated channels with fresh bot/author/role/channel access checks, PUBLIC/PUBLISHED article-only replies and zero embeddings. Controller reported 40 FAQ/learning integration tests proving restricted-channel HTTP queue/reply behavior; docs now reflect that source-verified contract while learned provenance remains PRIVATE.

Playground now displays elapsedMs/dataScope. Controller supplied live evidence of an unapplied configuration draft in DRAFT state, OpenRouter anthropic/claude-haiku-5.5, 1572 tokens, reasoning 0, 2841 input bytes, bound guild/source. AI guide records generation separately from approval/delivery. Final combined verification and targeted apply/read-back have completed under the controller.

No outstanding documentation blocker. Future live OAuth/render/ADMIN reply delivery proof should update only the corresponding limits when actually observed. No external verification, XP or game configuration reset is claimed.
