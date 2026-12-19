# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 7.3.x   | :white_check_mark: |
| < 7.3.0 | :x:                |

## Reporting a Vulnerability

If you discover a security vulnerability within the Discord Smart Ticket System, please report it privately:

1. **Email / Private Contact**: Contact the administrator or security lead immediately.
2. **Do Not Open Public Issues**: Please avoid opening public issues on GitHub or public Discord channels regarding unpatched security vulnerabilities.
3. **Information to Include**:
   - Detailed description of the vulnerability.
   - Proof-of-concept steps or deterministic reproduction scenario.
   - Potential impact on the Discord bot, Express API, database, or Discord guilds.
4. **Response Timeline**:
   - Initial acknowledgement: within 24 hours.
   - Assessment and mitigation timeline: within 72 hours.
   - Security advisory and patch deployment: following validation.

## Security Architecture & Controls

The production platform incorporates strict multi-level security guardrails:
- **Role-Based Access Control (RBAC)**: Enforced via `src/api/security/policyCore.js` across 4 roles (`VIEWER`, `MOD`, `SENIOR`, `ADMIN`) and 36 permissions.
- **Sensitive Data & PII Scrubbing**: All logs, diagnostics, and AI SmartLearn ingestion paths execute `scrubSecretsAndPII` to remove private keys, tokens, JWTs, credit card numbers (Luhn checked), OTP codes, and personal contact info.
- **Bot REST & Interaction Resilience**: Bounded retries, exponential backoff, rate limiting, and circuit breakers protect against spam, raid spikes, and provider outages.
- **Secret Encryption**: All external webhooks and sensitive credentials stored at rest are encrypted with AES-256 via `WEBHOOK_ENCRYPTION_KEY`.
- **Database Migration Safety**: Strictly disciplined migrations with foreign key integrity checks; destructive `db:push` is blocked in production.
