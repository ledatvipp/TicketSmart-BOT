# Resolved ticket learning worker

Date: 2026-10-07
Status: DONE

## Changes

- `closeTicketRecord` checks the exact previously observed ticket status, closes the ticket, and enqueues learning in one transaction. Queue failure rolls back closure. The close request never calls the AI provider.
- Learning is queued only when SmartLearn and resolved-ticket learning are enabled and the ticket has a source channel. The dedupe key binds guild and ticket. Payload contains guild/ticket IDs; no transcript or credentials.
- `smartlearn-ticket-extract` is consumed separately from ticket delivery and moderation delivery kinds. Worker leases one job and processes serially. Current attempt heartbeat renews the lease while work is active; stale attempts cannot renew or acknowledge a replacement lease.
- Capture checks current staff reply permission, current guild membership, transcript option access, and native channel access before extraction and rechecks with a fresh staff/Discord snapshot after provider completion before persistence. Current feature flags are also reread before persistence. Deleted channel fallback uses the reviewer-owned `currentReviewerAccess` read path and actual Discord unknown-channel proof plus persisted closed-ticket provenance.
- Capture redacts content before provider and candidate persistence. Current Discord reads share one snapshot and a 45-second verification budget. Default extraction uses a 15-second AI transport timeout and no immediate transport retries; durable outbox retries handle unavailable extraction.
- Candidate creation uses existing `createOrMergeCandidate`; private publication confirmation and pending review remain required. Disabled learning and absence of a verified resolution complete the job; provider failures retry and ultimately reach the existing outbox maximum. Errors persisted in the queue are sanitized to `extraction_unavailable`.

## API integration hooks

Import `startTicketLearningWorker` and `stopTicketLearningWorker` from `src/smartlearn/ticket-learning-worker.js`. Start after DB initialization; await stop before disconnecting the DB. API lifecycle wiring is owned by the controller.

`startTicketLearningWorker(options = {})` starts immediately and polls serially every five seconds by default. `stopTicketLearningWorker()` clears the poll and drains active processing. `runTicketLearningOnce({ db, capture })` supplies a focused temporary-database verification seam.

## Verification

- `node --test tests/ticket-learning-worker.test.js`: 14 passed.
- Final combined worker, learning, and ticket-access run: 35 passed (14 worker tests and 21 adjacent tests).
- `node --check` passed for ticket service, resolved learning capture, and new worker.
- Temporary SQLite fixtures verify close without provider, rollback, configuration gates, disjoint leases, stale lease recovery, pending private/redacted candidate, lost ACK candidate deduplication, retries/max attempts, current staff option/member/source access, serial shutdown, kind/current-attempt lease renewal, and config/option/native-source revocation during provider execution.
- No production migrations, operational database access, bot startup, or live network requests were performed.

## Operational notes

Deploy requires controller API startup/shutdown hooks and the existing additive schema migration. Local fixtures establish durability and authorization behavior; real Discord/MiniMax execution remains a separate operational check. Worker shutdown waits for its active bounded capture and ACK before DB disconnection.
