# ChatGames code review

Date: 2026-10-04
Status: approved after verified fixes

Reviewed the current service, scheduler, and command against the task-local backups and plan acceptance. No source files were modified by the reviewer.

## Findings resolved during review

- Numeric punctuation initially still fell through text normalization for `- 16`, `.16`, `(-16)`, and `**-16**`, producing the positive answer `16`. The current guard preserves numeric-shaped tokens, including formatted/sign-bearing tokens whose text normalization would become digits (`src/services/chatGameService.js:52-58`). A direct Node assertion checked those cases and `--16`, Unicode minus, and an en dash; none now equal `16`.
- Exhausted static selection initially chose a category before determining its oldest question. Current selection restricts eligible exhausted categories to the globally oldest recent index (`src/services/chatGameService.js:110-113`). A direct assertion with all Minecraft keys newer than all Vietnam keys now selects the globally oldest Vietnam key.
- Three old terminal rounds without message IDs could monopolize the recovery query when markers were beyond the first 500 messages. Recovery now retains its pagination cursor across ticks and deletes it on match/completion (`src/bot/jobs/chatGames.js:103-124`), allowing those batches to progress through older history without falsely marking incomplete history settled.

## Verified contracts

- Send completes before OPEN persistence, and the acknowledged message ID/creation time are persisted together (`src/bot/jobs/chatGames.js:141-154`). The post-send database call is outside the send-error catch, so successful delivery followed by DB failure remains PENDING for reconciliation. Transport/429 failures similarly remain recoverable; definite 4xx rejection permits cancellation.
- Recovery requires the current bot ID, rejects webhooks, and matches the exact footer prefix with a delimiter (`src/bot/jobs/chatGames.js:93-99`). History errors propagate rather than becoming an empty page. Complete absence only permits PENDING cancellation after the grace period (`src/bot/jobs/chatGames.js:129-137`).
- Presentation errors retain retry state; only Discord Unknown Message settles a deleted prompt, and successful edits precede presentation marking (`src/bot/jobs/chatGames.js:76-90`). Terminal rounds without message IDs can be attached or settled after complete history inspection (`src/bot/jobs/chatGames.js:183-187`; `src/services/chatGameService.js:236-248`, `:443-454`).
- Failed config loading exits through the outer error handler before disabled cleanup (`src/bot/jobs/chatGames.js:161-168`). Explicit disable/channel-switch cleanup now releases channel scheduling transactionally when supplied config (`src/services/chatGameService.js:417-441`).
- Arithmetic collision fallback deterministically finds another valid key after repeated RNG collisions (`src/services/chatGameService.js:117-134`). Direct constant-RNG assertions passed. Legacy answer specs still parse their answers array; displayAnswer is optional (`src/services/chatGameService.js:147-155`, `:409-415`).
- OPEN-to-WON remains a conditional database update inside the win/stat/XP transaction (`src/services/chatGameService.js:340-373`). The expiry precheck now agrees with the existing strict deadline predicate (`:318`, `:342`). Reward defaults/schema were not changed by these edits.
- Existing leaderboard/me/config names and original admin options remain; help and additional options serialize successfully through the installed SlashCommandBuilder. Admin permission checks remain before patch writes, and patches still use existing validated configuration keys (`src/bot/commands/chatgames.js:39-42`, `:133-160`).

## Verification and remaining limits

Reviewer independently serialized the command definition and performed direct assertions for numeric sign/formatting, global oldest fallback, and constant-RNG fallback. Final test and broader verification evidence is recorded below and in [validation-report.md](validation-report.md).

No open source-review blocker remains. Local verification does not prove Discord-live delivery, slash-command registration, or multi-process database contention. Recovery cursors are intentionally in memory; restarting during a long history scan restarts scanning from the newest page while preserving durable round state.

## Final test inspection

Inspected the tester's expanded `tests/chatGame.test.js` and `tests/chatgames-delivery.test.js` without repeating passed checks. The tests use an isolated temporary SQLite file, execute the sorted real migration chain with foreign-key checking, and connect the generated Prisma client directly. SQL-trigger failure injection exercises actual OPEN-write failure. Stored attempts, winner/stat rows, XP, level progression, and one reward grant are asserted against the real database.

The regression set covers numeric signs/decimals/formatted tokens, 100 constant-RNG arithmetic selections, global static rotation, legacy answer specs, send-before-open ordering, definite/ambiguous send failures, failed OPEN persistence recovery, bot/marker identity, transient history/presentation failures, progressive history recovery past 500 messages, stale channel scheduling release, exact expiry, single winner/reward, serialized command compatibility, and question/answer disclosure in embeds. The final two cases directly cover legacy EXPIRED and WON rows without a message ID: each queries the real SQLite row, attaches its recovered ID, enters the presentation queue, completes presentation, and leaves both recovery queues (`tests/chatgames-delivery.test.js:229-254`).

Verified results in [validation-report.md](validation-report.md): latest focused run passed 29/29 tests, including both final terminal-message cases. The earlier full run passed 79/79 unit tests before those two test-only additions; all 18 migrations passed with a clean foreign-key check across 42 tables. Syntax checks passed for 171 JavaScript files and 28 Vue components before the test-only additions. Vite built 157 modules successfully, and production source remained unchanged after the broad checks. The complete current suite was not rerun after adding the final two tests; no rerun is claimed.

Config fetch failure before disabled cleanup has source-review evidence rather than a dedicated transport regression: `getConfig()` throws before the disabled branch can mutate rounds. Existing permission checks and patch validation were source-reviewed; slash registration remains a live-runtime limitation. These evidence limits do not introduce a source-review blocker.
