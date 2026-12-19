# Database inspection and ticket diagnostics

Status: DONE. Source and local tests verified on 10/10/2026.

Changed `src/intelligence/database-inspector.js`, `src/intelligence/system-diagnostics.js` and `tests/database-diagnostics.test.js`.

- Inspector uses nine explicit Prisma projections. Credential/authentication and unknown tables are rejected before any database access; this includes Staff because it contains authentication fields. Raw SQL, runtime schema discovery and filesystem metadata have been removed from this AI inspection surface.
- Missing users fail closed. Ticket, Message and Rating need both `ticket.view` and `ticket.viewInternal`, and every count/sample uses the existing option scope. Other catalog entries require the ADMIN wildcard permission. GuildConfig is selected explicitly and its snapshot requires the requested guild ID.
- Overview table totals describe the authorized catalog, not all physical SQLite tables. File path, existence and size remain null, with an explicit unavailable marker. No fabricated storage metrics are returned.
- Audits count unclaimed tickets and low ratings separately from capped samples. Duplicate-user groups are described as concurrent tickets and do not establish spam, duplication or misconduct. The compatibility health score is explicitly marked as a heuristic.
- Individual ticket diagnostics fetch the latest 30 messages using timestamp and ID descending, then display them chronologically. Actual message/history totals are queried separately. Cross-option ticket lookup and player history are scoped. Free text uses the existing learning redactor; arbitrary form data, attachment payloads, notes and audit metadata are excluded.
- Suggestions require verification and do not produce monetary/console commands, compensation promises or claims that staff have already acted. Authorization failures expose HTTP 403; denied tables and invalid ticket numbers expose HTTP 400.

Validation: `node --test tests/database-diagnostics.test.js` passed 7/7; `npm run db:validate` passed; syntax checks of both changed modules passed. Tests use isolated in-memory records injected through `db`; no operational database is queried or modified. Projection names and nested fields are checked against generated Prisma model metadata.

Limits: Ticket has no guild ID in the schema and is scoped by installation and allowed options. GuildConfig supports guild filtering; global admin catalog tables follow the installation-level contract. Local checks do not prove live Discord permissions or runtime deployment. No schema changes, migration, restart or operational writes were performed.
