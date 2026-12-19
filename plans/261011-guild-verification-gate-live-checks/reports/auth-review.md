# Dashboard cookie-session review

Date: 2026-10-11 (Asia/Saigon)
Scope: new dashboard auth fix and its account-switching behavior, compared with the three saved source files under `logs/upgrade/261011-guild-verification-gate/source/`. Secondary read-only review of the private gate script and public aggregate preview/report. Reviewer modified only this report; no application, database, provider, browser or guild operations.

## Contract and scope

The backend issues refresh credentials only through its HttpOnly cookie and returns `{ token, user }` for login and refresh. The original frontend instead required `refreshToken` in JSON/sessionStorage, preventing refresh and skipping cookie logout. The fix is necessary for the authorized remaining dashboard/OAuth checks. `withCredentials`, empty-body refresh/logout, removal of legacy refresh storage and replacement of current user permissions match the existing backend contract. No backend auth weakening or schema change is required.

Backend access checks still reload staff from the database for every authenticated request; access tokens carry subject identity rather than trusted permission claims. Refresh rotation consumes tokens atomically and rejects reuse. Endpoint exclusions prevent recursive refresh of login/refresh/logout errors. The client shares a refresh promise within one bound store/session revision, clears only that session on failure, and retries each protected request at most once.

## Findings and verification

Two actionable account races were independently reproduced with the real Vite-loaded store/client and local transport adapter:

1. An old `/me` success after account B login left B's access token with A's ADMIN user; an old lookup failure could log B out. The application starts `/me` on mount even on its public OAuth callback route, so this overlap is reachable. Current `fetchMe` now checks its captured session revision and actor before updating or logging out.
2. An old account A protected POST's delayed TOKEN_EXPIRED after B login refreshed B and replayed A's body with B's token. Current request dispatch stamps binding/revision/actor, rejects stale errors before refresh, and revalidates retry dispatch. Fresh tokens for the same unchanged session can retry without a redundant cookie rotation.

Both were corrected by the controller. Independent `node --test tests/dashboard-auth.test.js` on the final corrected source: **9 passed, 0 failed, 0 skipped**. The added tests cover old protected PATCH errors and stale `/me` success/failure, alongside cookie-only login/logout, shared refresh, permission downgrade and cookie mutation ordering described below. Tests import frontend modules through a Vite middleware server with configuration discovery disabled, use adapter-bound fixture responses and localhost port 1 for Socket.IO, and import no backend Prisma/provider code. They do not prove actual browser HttpOnly cookie attributes or live OAuth completion.

## Corrected cookie-order finding

The intermediate store revision guards rejected stale JavaScript payloads while login, refresh and logout still ran independently. They could not prevent the browser from applying the same HttpOnly cookie on those responses. `src/api/controllers/authController.js` sets that cookie on login (lines 112/151) and refresh (195), and clears it on logout (211). Login B completing before delayed refresh A would let A's response overwrite B's cookie; B's next access expiry would refresh A and trigger the actor guard/logout. A delayed logout could likewise clear a newer login's cookie. This was an availability/account-session consistency finding, not a demonstrated backend privilege bypass.

The controller corrected it with `postAuthCookie` in `src/web/src/api/endpoints.js`: all same-page login/refresh/logout POSTs share a serial queue. Each request waits for the previous response, and the queue consumes success or failure independently so a rejection cannot poison later requests. Existing session/replay guards remain in place. The revised delayed-refresh test starts B login concurrently, asserts no login dispatch until A is released, and checks mutation order plus B's final cookie/token. The added delayed-logout test checks that B's cookie survives; the failed-refresh test also demonstrates rejection recovery by successfully dispatching its queued logout. These pass in the final nine-test run. Cross-tab shared-cookie changes remain an explicit normal session limitation outside this same-page fix; no cross-tab coordination system was introduced.

## Secondary guild-gate review

Read `gate.mjs`, `preview.json` and controller-owned `guild-gate.json`; did not read or emit the full private members snapshots or perform Discord requests. The gate changes only ViewChannel bits for exactly three categories and their current children (14 resources), removes alternate human ViewChannel grants, preserves bot-only grants and restores bot visibility, and leaves DEV without a new verification-role grant. Assertions preserve all other overwrite bits and evaluate actual unverified humans plus the union of non-admin human roles. Apply requires unchanged snapshot/current overwrite equivalence, writes/fsyncs intent and completion records, and reads back current roles/channels/members.

The controller aggregate report records 43,876 permission checks, zero unverified non-admin leaks, unchanged unrelated channel overwrites and role permission definitions, and four owner/Administrator human bypasses. These are controller-owned live evidence, independently reviewed for source consistency; reviewer did not re-run live checks. No additional actionable gate finding in this scoped review. Future resources/role changes require normal permission maintenance; Discord owner/Administrator bypass remains explicit.

Status: DONE.
Summary: Backend cookie contract mismatch, two independently reproduced state/replay races and the same-page cookie response-order race are corrected; nine focused tests pass. No unresolved important implementation finding in this scoped review.
Concerns: Cross-tab sessions share the browser cookie. Local tests and controller gate artifacts do not establish live browser/OAuth or ticket delivery completion; those remain controller-owned operational checks.
