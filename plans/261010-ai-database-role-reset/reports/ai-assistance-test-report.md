# AI assistance test report — 10/10/2026

Status: DONE. Final local verification passed.

## Results

| Check | Result |
| --- | --- |
| `node --test tests/ai-database-assistance.test.js tests/ticket-ai-summary.test.js` | PASS — 39 tests, 0 failed/skipped |
| `npm run check` | PASS — 246 JavaScript files, 34 Vue components |
| `npm run security:scan` | PASS |
| `npm test` | PASS — 343 tests, 0 failed/skipped; about 43 seconds |
| Migration verification included in `npm test` | PASS — 20 migrations, 49 expected tables, no foreign-key violations; isolated temporary database |
| `npm run build` | PASS — Vue production build; 21.82 seconds during parallel local verification |

Raw final output: [test-suite.log](test-suite.log), [web-build.log](web-build.log).

## Focused coverage

- UTF-8 and JSON-escaped input budgets; current prompt preserved once even after a trailing assistant answer; newest bounded history; redacted passwords, keys, email, long IDs, Bearer tokens and private-key PEM blocks.
- Serialized context compaction keeps valid JSON within 6,500 bytes, first/newest escaping-heavy evidence, accurate sampled counts and ISO dates without mutating source data.
- Whole, embedded and nested JSON credentials with spaces, escaped quotes, arrays or object values do not survive redaction.
- Generic requests query no private context; explicit ticket references alone interpret arbitrary numbers as ticket IDs.
- Internal permissions fail before querying. Ticket, message, rating, diagnostics and aggregate queries retain option scope. Disallowed tables, admin-only configuration and unrestricted selectors remain unavailable.
- Safe projections, bounded newest sample ordering, real aggregate counts, unavailable filesystem metrics and concurrent-ticket findings do not invent spam conclusions.
- Caller-supplied actor/ACL/credential/source identities separate cached answers; same request shares in-flight work; conflicting in-flight request, cooldown and hourly limits are enforced; cached usage is zero.
- Summary preview preserves first/latest evidence, strict output schema, 900 output tokens and disabled reasoning; provider absence/failure/empty output cannot write.
- Approval rejects tampering, another actor/guild/ticket, expiration, source/message-count changes, changed prior summary and revoked option access.
- Approved save rechecks source and records summary plus audit in one transaction. Audit failure aborts the transaction; duplicate approval becomes stale.
- Actual Express summary routes enforce authenticated staff permissions; controller validation errors fail without needing a provider or database.
- Current detail/channel/list controllers remove internal note/summary fields for viewer or revoked internal permission; staff and trusted bot retain authorized fields.
- Pure public ticket projection is nonmutating and also sanitizes nested move payloads. Real isolated Socket.IO handshake/subscription tests confirm that ticket updates, note-only updates and nested ticket moves omit private fields in public rooms while authorized internal rooms receive them. Approved internal summary updates reach the internal room only.
- Actual Vue response component renders provider HTML/event attributes as escaped text under server rendering, while safe bold/heading/code formatting remains usable.
- Both provider payloads explicitly disable reasoning and cap output at 900 even when provider runtime defaults enable reasoning; unrelated calls retain configured reasoning behavior.

## Earlier findings and limits

- Initial security scan failed on three existing HTML rendering sinks in `AiChatbox.vue`; after controller/UI work removed those sinks, the rerun passed. No failures were suppressed.
- Source implementation changed its input-budget behavior from rejecting large multibyte requests to trimming old history; the outdated rejection assertion was updated to verify byte bounds and preservation of the current question.
- The focused tests inject fixture database/provider adapters and transaction behavior. Socket tests use a temporary loopback HTTP server with real Socket.IO/JWT and fixture authorization storage; it is closed after the test. They never connect to the operational database, provider, or Discord. The existing migration check uses only an isolated temporary database.
- No live bot/API start, deployment, operational migration or real credential was used. No coverage percentage or live browser/client success is claimed.

## Resolved review findings

Regeneration after an assistant reply now includes the selected latest user prompt once, confirmed by a regression test. Nested ticket-move payloads and note-only realtime updates are covered by nonmutating projection assertions and real local Socket.IO delivery tests. No unresolved defect remains from these focused tests.
