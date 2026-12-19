# ChatGames validation

Date: 2026-10-04

## Results

- Latest focused run: `node --test tests/chatGame.test.js tests/chatgames-delivery.test.js` — 29/29 passed.
- Earlier full run: `npm test` — 79/79 unit tests passed, before the final two terminal-message recovery tests were added. All 18 migrations passed; 42 expected tables were present and foreign-key checks were clean.
- `npm run check` — passed for 171 JavaScript files and 28 Vue components, before the final two test cases were added to the existing test file.
- `npm run build` — passed; Vite built 157 modules. Production source was unchanged after this build.

The final focused run includes both newly added cases. The full suite was not rerun after those test-only additions; 79 is the verified full-run count, not a claim that the current complete suite was rerun.

## Evidence and boundaries

The delivery tests apply the entire migration chain to an isolated temporary SQLite database and instantiate the generated Prisma client with an explicit datasource URL. Node SQLite is used when available; the existing Python fallback pattern supports Node 18. Production dotenv files and databases are untouched.

Coverage includes acknowledged send timestamps; definite and ambiguous send failures; a real SQLite trigger rejecting the OPEN update; exact bot/round identity; paginated history recovery beyond 500 messages; cancellation scheduling; transient presentation fetch/edit failures; Unknown Message handling; persisted attempt limits, cooldown and duplicates; exact expiry boundaries; and a duplicate winning-answer race that increments XP, crosses a level and creates a reward grant once.

Legacy OPEN rounds and terminal EXPIRED/WON rounds with a null question-message ID are queried from SQLite. Both terminal cases attach the recovered message ID, enter the presentation queue, complete presentation and leave both recovery queues.

Pure regressions also cover numeric punctuation and Vietnamese matching, question rotation with constant RNG, legacy answer-display fallback, slash command serialization, configured help/settings and answer disclosure. Temporary config-fetch failure behavior was inspected in source; it has no dedicated transport test.

Discord transport uses a local boundary harness. These checks do not constitute live Discord or production deployment proof.
