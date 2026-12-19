# Provider implementation

Date: 2026-10-07. Status: DONE.

Implemented MiniMax/OpenRouter credential isolation, selected provider readiness and MiniMax-M3 default. Shared requestAiCompletion uses fixed official endpoints, documented text chat fields, thinking disabled by default and strict local JSON validation. Classifier, grounded answer and triage use the adapter; unknown intents, invalid fields and unsupported SOURCE IDs cannot become trusted AI output. Reasoning is excluded.

Transport limits: two concurrent requests, 32 queued requests, 30 second queue deadline, at most two transient retries per requested model. Existing OpenRouter free fallback is preserved and reports aggregate attempts. Errors never echo provider response bodies or transport details. Empty, truncated, malformed and schema-invalid output fails safely. Runtime includes output failure counts and API process session tokenUsage by provider/model.

Preserved legacy OpenRouter credential/test/playground routes and added explicit provider routes. Existing encrypted credential rows remain in use. Both provider readiness/hints/source/test statuses are returned without raw keys. Connection test requires real OK content. Discord resource route registered for the root-owned controller.

Embeddings remain independently OpenRouter. Missing OpenRouter credential uses lexical retrieval. Helpers honor explicit config, caches include provider/model/purpose/guild/key fingerprint and semantic search ignores mismatched embedding models. Root propagates config through external callers.

Validation: 16/16 focused Node tests passed; syntax passed on all 13 owned JS files. Tests use HTTP transport mocks only, checking real adapter and error handling, bounds/enums/IDs, fallback, key rotation, queue overflow, timeout safety, usage accounting and embeddings. No dotenv, archive secrets or operational database was opened.

Limitations: no real MiniMax/OpenRouter/Discord request executed. Credential endpoint integration requires isolated migrated Prisma testing by root. Usage statistics are process-local. Root handles full regression, frontend, docs and independent review.
