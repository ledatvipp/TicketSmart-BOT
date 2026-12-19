# Deterministic FAQ and learning implementation

Status: DONE

Default or missing `aiAdminOnly` stops public casual chat and ticket AI before context/provider work. Legacy Smart Assistant buttons check their owning user first, load fresh policy, and return a short disabled notice. Explicit `aiAdminOnly:false` preserves the existing player-support path for old configurations.

Public FAQ searches the existing approved public knowledge API with `embeddings:false`. It returns the article text directly only when top score is at least 0.85 and the runner-up gap is at least 0.15. Misses and ambiguity remain silent. Per-guild-user cooldown is 60 seconds; per-channel cooldown is 30 seconds. Current configuration and channel ACL are checked before replying; mentions are disabled.

Conversation learning fetches only direct staff replies to real nonbot questions in explicitly selected channels. Arbitrary chat is never buffered for learning. Both messages are redacted, refetched before extraction, bound into provenance, and sent through the existing pending-candidate pipeline. Helpers and source ACLs are freshly checked before persistence. Member-gated sources remain PRIVATE with explicit publication confirmation, including when the source later becomes public.

Closed-ticket extraction uses the existing deterministic `extractResolvedTicketKnowledge`, current staff option/source permissions, a second fresh ACL snapshot, fresh config and closed-state checks. Provider extraction was removed. Existing durable lease, retry, max-attempt, shutdown and lost-ACK behavior remains covered.

Validation: `node --test tests/direct-reply-learning-runtime.test.js tests/deterministic-faq.test.js tests/ai-support-learning.test.js tests/ticket-learning-worker.test.js` passed 37/37 tests. Local transport coverage exercises the real API client, reply collector, fresh source permission changes, candidate payload and legacy owner/policy guards. Closed-ticket tests use isolated temporary SQLite databases. No operational database, Discord guild, secrets or deployments were touched.

Files changed: `src/bot/handlers/ai-support-handler.js`, `smartMessageHandler.js`, `smartButtonHandler.js`, `ticketSmartHandler.js`; `src/intelligence/support-config.js`; `src/smartlearn/conversation-learning.js`, `resolvedTicketLearning.js`; the four test files named above. `ticket-learning-worker.js` needed no production changes because its existing outbox behavior already works with deterministic capture.

Integration note: imports rely on controller-owned `src/intelligence/ai-policy.js`. Broader central provider/embedding guards, config persistence and ticket-specific legacy button permissions are owned by the other workers/controller.
