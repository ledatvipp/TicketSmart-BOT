# Standalone role-reset tool

Status: DONE. Reviewed against source and local tests on 10/10/2026; controller's independent review pending.

## Deliverables

- `scripts/reset-member-roles.js`: independent Discord client with Guilds/GuildMembers intents; environment BOT_TOKEN/GUILD_ID; default preview; explicit operator/default/keep-role policy; apply/restore require same snapshot/operator/guild and exact confirmation. Does not load normal bot handlers, Prisma, schedulers or slash commands.
- `src/services/member-role-reset.js`: all-member preview; full before/after roles and reasons; private atomic exclusive snapshot; one guild lock; per-role add-before-remove; permission/hierarchy/source-role rechecks; durable fsynced JSONL intent/done/error records. Apply is single-shot, restore resumable and completed members remain untouched on later restore runs.
- `tests/member-role-reset.test.js`: 15 meaningful offline tests with injected Discord transport, real filesystem snapshots/locks/journals and native Windows ACL assertion.
- `docs/role-reset-usage.md`: Vietnamese operator workflow and limits.

## Safety and acceptance

Bots, owner, operator and members holding any explicit keep-role are exempt. Managed and bot-hierarchy-uneditable roles are retained/reported. Default must be an ordinary editable role without privileged permissions, or explicit `everyone`. No hidden staff exemption, mass role-array PATCH, auto-run, role deletion, database reset or network execution.

Member role drift skips work; individual idempotent PUT/DELETE calls preserve concurrent unrelated new roles. Restore reverses only roles actually attempted according to journal, accepts before/after of an ambiguous interrupted request, preserves new roles outside the saved tracked set, and rejects changes to tracked source/role permissions. Deleted/high/managed roles cannot be recreated or forcibly restored. Permissions/auth failures abort with durable records; other member failures remain visible. Discord has no atomic role-reset CAS, so operators must pause auto/self/level role grants and avoid concurrent edits.

Snapshot and journals reside under the existing ignored `logs/role-reset/`. POSIX directory/file modes are 0700/0600; Windows directory ACL grants only current account, SYSTEM and local Administrators with inherited ACL disabled. Exclusive hard-link publication prevents overwriting a snapshot. Stale lock removal is a deliberate operator recovery step; locks cover one checkout, not multiple hosts.

## Validation

- `node --test tests/member-role-reset.test.js`: **15/15 passed**, including current Windows ACL inspection, snapshot overwrite refusal, lock exclusion/release, source drift before/during apply, preserved managed/high roles, explicit keep-role/everyone, permission loss, default-add failure, ambiguous request recovery, restore source drift/permission drift and partial restore resume.
- `node --check scripts/reset-member-roles.js` and `node --check src/services/member-role-reset.js`: passed.
- `node scripts/reset-member-roles.js --help`: passed without logging in or contacting Discord.
- An initial Windows ACL implementation depended on a PowerShell module unavailable in this environment; replaced with .NET Directory.SetAccessControl and verified with Directory.GetAccessControl. No relaxed security fallback.
- Parent runs shared syntax/security/full tests/build and independent review. No guild login/fetch, live reset, restart or deployment occurred.

## Official references checked

- [Discord permissions and role hierarchy](https://docs.discord.com/developers/topics/permissions): MANAGE_ROLES and roles below the bot's highest role.
- [discord.js GuildMemberRoleManager](https://discord.js.org/docs/packages/discord.js/14.20.0/GuildMemberRoleManager:Class): single-role add/remove use idempotent PUT/DELETE; arrays use PATCH. Tool uses single-role operations only.
- [discord.js GuildMemberManager](https://discord.js.org/docs/packages/discord.js/14.26.4/GuildMemberManager:Class): fetch-all and force single-member retrieval. Installed manager source also verified; guild role serialization uses the fresh collection returned by role fetch to exclude deleted stale cache entries.
