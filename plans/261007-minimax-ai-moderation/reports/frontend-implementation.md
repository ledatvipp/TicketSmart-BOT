# Knowledge and Moderation dashboard

Status: DONE_WITH_CONCERNS
Date: 2026-10-07

## Files

- `src/web/src/views/KnowledgeView.vue`
- `src/web/src/views/ModerationView.vue`

## Implemented

Knowledge articles have search/status filters, pagination, API-loaded details and scoped editing. Article and SmartLearn tabs and API reads respect their respective effective `auth.can` permissions. Candidate details show proposed content, source metadata/provenance, individual votes and aggregate counts. Approve/reject/alternative reviews require a reason; a positive review of a private ticket candidate also requires an explicit publication checkbox. The private-source inference mirrors backend `requiresPublicConfirmation`. Untrusted content uses escaped Vue interpolation/text controls.

Learning configuration is loaded and rendered only for `config.manage`. Configuration uses normalized conversation-learning fields, selected source channels/helper roles, review/admin roles, delivery settings, vote thresholds and source requirements. Save payloads are limited to the owned configuration fields.

Moderation includes status/user-ID filters, offset pagination, source-protected case details, evidence and Discord source links, provider/model/confidence, reviewer decisions and outbox delivery/error information. Review buttons require `moderation.manage`; backend current native permission checks remain authoritative. Configuration is restricted to `config.manage` and uses the existing normalized moderation object, with validated blocked-domain input and defaults preserved. Fixed gentle thresholds and no automatic kick/ban are explained in Vietnamese.

Both views include loading/error/empty states, save locks, existing components/theme tokens and responsive layouts.

## Validation

`npm run build` from `src/web` passed twice; final run transformed 165 modules and completed successfully. No operational database or Discord write was made. No fake data or additional dependencies were introduced.

## Concerns

- Browser rendering and real Discord permission/review/delivery behavior were not exercised by this subtask.
- Moderation page consumes an additive `hasMore` response requested from the backend owner because visible page length cannot determine whether more raw source-filtered rows remain. While connecting to an older response without `hasMore`, next-page remains available so later accessible rows can still be reached.
- Root owns route/sidebar permission integration and overall code/UI review.
