import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits } from 'discord.js';
import {
  createRoleResetPreview, executeRoleReset, saveRoleResetSnapshot,
  validateRoleResetOptions, withRoleResetLock,
} from '../src/services/member-role-reset.js';

const GUILD = '100000000000000001';
const OPERATOR = '100000000000000002';
const BOT = '100000000000000003';
const OWNER = '100000000000000004';
const MEMBER = '100000000000000005';
const OLD = '100000000000000010';
const DEFAULT = '100000000000000011';
const MANAGED = '100000000000000012';
const HIGH = '100000000000000013';
const STAFF = '100000000000000014';
const NEW = '100000000000000015';
const options = { guildId: GUILD, operatorId: OPERATOR, defaultRoleId: DEFAULT, keepRoleIds: [] };

function fixture() {
  const roles = [GUILD, OLD, DEFAULT, MANAGED, HIGH, STAFF, NEW].map((id) => ({
    id, name: id, permissions: '0', managed: id === MANAGED, editable: ![GUILD, MANAGED, HIGH].includes(id), position: 1,
  }));
  const context = { guildId: GUILD, operatorId: OPERATOR, botId: BOT, ownerId: OWNER,
    botCanManageRoles: true, operatorCanManageRoles: true, roles };
  const members = new Map([
    [MEMBER, { id: MEMBER, bot: false, roleIds: [GUILD, OLD, MANAGED, HIGH] }],
    [BOT, { id: BOT, bot: true, roleIds: [GUILD, OLD] }],
    [OWNER, { id: OWNER, bot: false, roleIds: [GUILD, OLD] }],
    [OPERATOR, { id: OPERATOR, bot: false, roleIds: [GUILD, OLD] }],
  ]);
  const mutations = [];
  let fetches = 0;
  const transport = {
    async fetchContext() { return structuredClone(context); },
    async fetchAllMembers() { return structuredClone([...members.values()]); },
    async fetchMember(id) { fetches++; return members.has(id) ? structuredClone(members.get(id)) : null; },
    async addRole(id, roleId) { mutations.push(['add', id, roleId]); members.get(id).roleIds.push(roleId); },
    async removeRole(id, roleId) { mutations.push(['remove', id, roleId]); members.get(id).roleIds = members.get(id).roleIds.filter((value) => value !== roleId); },
  };
  return { context, members, mutations, transport, fetches: () => fetches };
}

async function workspace(t, fixtureValue, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'role-reset-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const snapshot = await createRoleResetPreview(fixtureValue.transport, { ...options, ...overrides });
  const snapshotPath = await saveRoleResetSnapshot(snapshot, directory);
  const run = (mode = 'apply', extra = {}) => executeRoleReset({ transport: fixtureValue.transport, snapshot, snapshotPath,
    mode, guildId: GUILD, operatorId: OPERATOR, confirmGuildId: GUILD, ...extra });
  return { snapshot, snapshotPath, run, directory };
}

test('preview captures everyone and retains managed/high roles, never changes Discord', async (t) => {
  const f = fixture();
  const { snapshot, snapshotPath } = await workspace(t, f);
  assert.equal(snapshot.counts.members, 4);
  assert.equal(snapshot.counts.changing, 1);
  assert.deepEqual(snapshot.counts.skipped, { bot: 1, owner: 1, operator: 1 });
  assert.deepEqual(snapshot.members[0].afterRoleIds, [GUILD, DEFAULT, MANAGED, HIGH].sort());
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(JSON.parse(await readFile(snapshotPath, 'utf8')), snapshot);
  await assert.rejects(saveRoleResetSnapshot(snapshot, join(snapshotPath, '..')), { code: 'EEXIST' });
});

test('explicit keep role exempts the whole staff member; everyone means no default add', async (t) => {
  const f = fixture();
  f.members.get(MEMBER).roleIds.push(STAFF);
  const { snapshot } = await workspace(t, f, { keepRoleIds: [STAFF] });
  assert.equal(snapshot.members[0].skip, 'keep-role-member');
  assert.deepEqual(snapshot.members[0].afterRoleIds, snapshot.members[0].beforeRoleIds);
  const preview = await createRoleResetPreview(f.transport, validateRoleResetOptions({ ...options, defaultRoleId: 'everyone' }));
  assert.equal(preview.members[0].afterRoleIds.includes(DEFAULT), false);
});

test('reject privileged, managed or above-bot default and missing permission before snapshot', async () => {
  for (const change of [
    (f) => { f.context.roles.find((role) => role.id === DEFAULT).permissions = PermissionFlagsBits.Administrator.toString(); },
    (f) => { f.context.roles.find((role) => role.id === DEFAULT).managed = true; },
    (f) => { f.context.roles.find((role) => role.id === DEFAULT).editable = false; },
    (f) => { f.context.botCanManageRoles = false; },
    (f) => { f.context.operatorCanManageRoles = false; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(createRoleResetPreview(f.transport, options));
    assert.deepEqual(f.mutations, []);
  }
});

test('wrong guild confirmation/operator and snapshot policy cannot change roles', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  await assert.rejects(w.run('apply', { confirmGuildId: 'other' }));
  await assert.rejects(w.run('apply', { operatorId: OWNER }));
  const tampered = structuredClone(w.snapshot);
  tampered.members[0].afterRoleIds.push(NEW);
  await assert.rejects(w.run('apply', { snapshot: tampered }));
  assert.deepEqual(f.mutations, []);
});

test('apply skips role source drift and does not remove a newly assigned role', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  f.members.get(MEMBER).roleIds.push(NEW);
  const result = await w.run();
  assert.equal(result.skipped['source-drift'], 1);
  assert.deepEqual(f.mutations, []);
});

test('apply uses individual add then remove; journal can restore while preserving a new role', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  assert.equal((await w.run()).completed, 1);
  assert.deepEqual(f.mutations.map((entry) => entry[0]), ['add', 'remove']);
  const journal = (await readFile(`${w.snapshotPath}.apply.jsonl`, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(journal.filter((event) => event.type === 'intent').length, 2);
  assert.equal(journal.filter((event) => event.type === 'done').length, 2);
  await assert.rejects(w.run(), { code: 'EEXIST' });
  f.members.get(MEMBER).roleIds.push(NEW);
  assert.equal((await w.run('restore')).completed, 1);
  assert.deepEqual(f.members.get(MEMBER).roleIds.sort(), [GUILD, OLD, MANAGED, HIGH, NEW].sort());
  const repeat = await w.run('restore');
  assert.equal(repeat.completed, 0);
  assert.equal(repeat.skipped['already-restored'], 1);
  assert.equal(f.mutations.length, 4);
});

test('role changed between operations stops removal; restore handles partial work', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  const add = f.transport.addRole;
  f.transport.addRole = async (...args) => { await add(...args); f.members.get(MEMBER).roleIds.push(NEW); };
  const result = await w.run();
  assert.equal(result.skipped['source-drift'], 1);
  assert.equal(f.members.get(MEMBER).roleIds.includes(OLD), true);
  assert.equal(f.members.get(MEMBER).roleIds.includes(NEW), true);
  assert.equal(f.mutations.length, 1);
  assert.equal((await w.run('restore')).completed, 1);
  assert.equal(f.members.get(MEMBER).roleIds.includes(DEFAULT), false);
  assert.equal(f.members.get(MEMBER).roleIds.includes(NEW), true);
});

test('failed default addition leaves original roles; fatal permission abort is durable', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  f.transport.addRole = async () => { throw Object.assign(new Error('Discord permission'), { code: 50013, status: 403 }); };
  await assert.rejects(w.run(), { code: 50013 });
  assert.equal(f.members.get(MEMBER).roleIds.includes(OLD), true);
  const journal = await readFile(`${w.snapshotPath}.apply.jsonl`, 'utf8');
  assert.match(journal, /"fatal":true/);
  assert.deepEqual(f.mutations, []);
  assert.equal((await w.run('restore')).completed, 1);
});

test('lost bot permission immediately before a write aborts without mutation', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  const original = f.transport.fetchContext;
  let calls = 0;
  f.transport.fetchContext = async (...args) => { if (++calls === 3) f.context.botCanManageRoles = false; return original(...args); };
  await assert.rejects(w.run(), { code: 'ROLE_RESET_PERMISSION' });
  assert.deepEqual(f.mutations, []);
});

test('restore recovers an ambiguous successful write after network failure without granting untouched roles', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  const add = f.transport.addRole;
  f.transport.addRole = async (...args) => { await add(...args); throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }); };
  const result = await w.run();
  assert.equal(result.failed, 1);
  f.transport.addRole = add;
  assert.equal((await w.run('restore')).completed, 1);
  assert.deepEqual(f.members.get(MEMBER).roleIds.sort(), [GUILD, OLD, MANAGED, HIGH].sort());
});

test('restore skips concurrent removal and rejects changed role permission', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  await w.run();
  f.members.get(MEMBER).roleIds = f.members.get(MEMBER).roleIds.filter((id) => id !== HIGH);
  assert.equal((await w.run('restore')).skipped['source-drift'], 1);
  f.members.get(MEMBER).roleIds.push(HIGH);
  f.context.roles.find((role) => role.id === OLD).permissions = PermissionFlagsBits.Administrator.toString();
  assert.equal((await w.run('restore')).skipped['role-changed-or-uneditable'], 1);
  assert.equal(f.members.get(MEMBER).roleIds.includes(OLD), false);
});

test('restore requires a matching intact apply journal and snapshot', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  await assert.rejects(w.run('restore'));
  await w.run();
  const edited = structuredClone(w.snapshot); edited.createdAt = 'changed';
  await assert.rejects(w.run('restore', { snapshot: edited }));
  await writeFile(`${w.snapshotPath}.apply.jsonl`, '{"type":');
  await assert.rejects(w.run('restore'));
});

test('restore resumes its partial journal and leaves later changes on completed members alone', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  await w.run();
  const remove = f.transport.removeRole;
  f.transport.removeRole = async () => { throw Object.assign(new Error('permission'), { code: 50013 }); };
  await assert.rejects(w.run('restore'), { code: 50013 });
  assert.equal(f.members.get(MEMBER).roleIds.includes(OLD), true);
  assert.equal(f.members.get(MEMBER).roleIds.includes(DEFAULT), true);
  f.transport.removeRole = remove;
  assert.equal((await w.run('restore')).completed, 1);
  f.members.get(MEMBER).roleIds.push(DEFAULT);
  assert.equal((await w.run('restore')).skipped['already-restored'], 1);
  assert.equal(f.members.get(MEMBER).roleIds.includes(DEFAULT), true);
});

test('guild lock prevents overlapping work and is released after failure', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  await withRoleResetLock(w.directory, GUILD, async () => {
    await assert.rejects(withRoleResetLock(w.directory, GUILD, async () => assert.fail('must not run')));
  });
  await assert.rejects(withRoleResetLock(w.directory, GUILD, async () => { throw new Error('stop'); }));
  assert.equal(await withRoleResetLock(w.directory, GUILD, async () => 'released'), 'released');
});

test('saved backups have a private directory on the current operating system', async (t) => {
  const f = fixture(); const w = await workspace(t, f);
  if (process.platform === 'win32') {
    const script = `$acl = [System.IO.Directory]::GetAccessControl($env:ROLE_RESET_TEST_DIRECTORY)
      $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
      @{ protected = $acl.AreAccessRulesProtected; principals = @($rules | ForEach-Object { $_.IdentityReference.Value }); user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value } | ConvertTo-Json -Compress`;
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, env: { ...process.env, ROLE_RESET_TEST_DIRECTORY: w.directory },
    });
    const acl = JSON.parse(stdout);
    assert.equal(acl.protected, true);
    assert.deepEqual(acl.principals.sort(), [acl.user, 'S-1-5-18', 'S-1-5-32-544'].sort());
  } else {
    assert.equal((await stat(w.directory)).mode & 0o777, 0o700);
    assert.equal((await stat(w.snapshotPath)).mode & 0o777, 0o600);
  }
});

const targetOptions = { defaultRoleId: undefined, policyMode: 'remove-role', removeRoleId: OLD };

test('targeted preview includes human owner/operator/staff, excludes bots/nonholders and removes only target', async (t) => {
  const f = fixture();
  f.members.get(MEMBER).roleIds.push(STAFF, DEFAULT);
  f.members.set(NEW, { id: NEW, bot: false, roleIds: [GUILD, STAFF] });
  const w = await workspace(t, f, targetOptions);
  assert.equal(w.snapshot.policyMode, 'remove-role');
  assert.equal(w.snapshot.removeRoleId, OLD);
  assert.equal(w.snapshot.defaultRoleId, undefined);
  assert.equal(w.snapshot.counts.members, 5);
  assert.deepEqual(w.snapshot.members.map((row) => row.memberId), [MEMBER, OWNER, OPERATOR]);
  assert.equal(w.snapshot.members.some((row) => row.memberId === BOT || row.memberId === NEW), false);
  assert.equal(w.snapshot.counts.changing, 3);
  assert.deepEqual(w.snapshot.counts.skipped, { bot: 1, unchanged: 1 });
  for (const row of w.snapshot.members.filter((row) => !row.skip)) {
    assert.deepEqual(row.afterRoleIds, row.beforeRoleIds.filter((id) => id !== OLD));
  }
  assert.deepEqual(f.mutations, []);
  assert.equal((await w.run()).completed, 3);
  assert.equal(f.members.get(BOT).roleIds.includes(OLD), true);
  assert.deepEqual(f.mutations, [MEMBER, OWNER, OPERATOR].map((id) => ['remove', id, OLD]));
});

test('targeted snapshot contains no member rows when only a bot holds the target role', async (t) => {
  const f = fixture();
  for (const member of f.members.values()) {
    if (!member.bot) member.roleIds = member.roleIds.filter((id) => id !== OLD);
  }
  const w = await workspace(t, f, targetOptions);
  assert.deepEqual(w.snapshot.members, []);
  assert.equal(w.snapshot.counts.members, 4);
  assert.equal(w.snapshot.counts.changing, 0);
  assert.deepEqual(w.snapshot.counts.skipped, { unchanged: 3, bot: 1 });
  assert.equal((await w.run()).completed, 0);
  assert.deepEqual(f.mutations, []);
});

test('targeted policy rejects conflicting flags and everyone before any transport request', () => {
  for (const bad of [
    { ...options, removeRoleId: OLD },
    { ...options, defaultRoleId: undefined, removeRoleId: OLD, keepRoleIds: [STAFF] },
    { ...options, defaultRoleId: undefined, removeRoleId: GUILD },
    { ...options, defaultRoleId: undefined, removeRoleId: 'bad' },
    { ...options, ...targetOptions, policyMode: 'full-reset' },
    { ...options, policyMode: 'invalid' },
  ]) assert.throws(() => validateRoleResetOptions(bad));
});

test('targeted apply and restore preserve concurrently added and removed unrelated roles', async (t) => {
  const f = fixture(); const w = await workspace(t, f, targetOptions);
  f.members.get(MEMBER).roleIds.push(NEW);
  f.members.get(MEMBER).roleIds = f.members.get(MEMBER).roleIds.filter((id) => id !== HIGH);
  const remove = f.transport.removeRole;
  f.transport.removeRole = async (...args) => {
    await remove(...args);
    if (args[0] === MEMBER) f.members.get(MEMBER).roleIds.push(STAFF);
  };
  assert.equal((await w.run()).completed, 3);
  f.members.get(MEMBER).roleIds = f.members.get(MEMBER).roleIds.filter((id) => id !== MANAGED);
  const add = f.transport.addRole;
  f.transport.addRole = async (...args) => {
    await add(...args);
    if (args[0] === MEMBER) f.members.get(MEMBER).roleIds.push(DEFAULT);
  };
  assert.equal((await w.run('restore')).completed, 3);
  assert.deepEqual(f.members.get(MEMBER).roleIds.sort(), [GUILD, OLD, NEW, STAFF, DEFAULT].sort());
  assert.equal((await w.run('restore')).skipped['already-restored'], 3);
  assert.equal(f.mutations.length, 6);
});

test('targeted restore recovers attempted ambiguous removal and leaves unattempted members unchanged', async (t) => {
  const f = fixture(); const w = await workspace(t, f, targetOptions);
  const remove = f.transport.removeRole;
  f.transport.removeRole = async (...args) => { await remove(...args); throw Object.assign(new Error('fatal connection'), { code: 50013 }); };
  await assert.rejects(w.run(), { code: 50013 });
  f.transport.removeRole = remove;
  f.members.get(MEMBER).roleIds.push(NEW);
  f.members.get(OWNER).roleIds = f.members.get(OWNER).roleIds.filter((id) => id !== OLD);
  assert.equal((await w.run('restore')).completed, 1);
  assert.equal(f.members.get(OWNER).roleIds.includes(OLD), false);
  assert.deepEqual(f.mutations, [['remove', MEMBER, OLD], ['add', MEMBER, OLD]]);
});

test('targeted apply skips already removed role and refuses changed permissions before a write', async (t) => {
  const f = fixture(); const w = await workspace(t, f, targetOptions);
  f.members.get(MEMBER).roleIds = f.members.get(MEMBER).roleIds.filter((id) => id !== OLD);
  f.context.roles.find((role) => role.id === OLD).permissions = PermissionFlagsBits.Administrator.toString();
  const result = await w.run();
  assert.equal(result.skipped['already-removed'], 1);
  assert.equal(result.skipped['role-changed-or-uneditable'], 2);
  assert.deepEqual(f.mutations, []);
  assert.equal((await w.run('restore')).skipped['not-applied'], 3);
});

test('targeted snapshots cannot add, remove another role or be interpreted as full reset', async (t) => {
  const f = fixture(); const w = await workspace(t, f, targetOptions);
  for (const mutate of [
    (snapshot) => snapshot.members[0].afterRoleIds.push(DEFAULT),
    (snapshot) => { snapshot.members[0].afterRoleIds = [GUILD]; },
    (snapshot) => { snapshot.defaultRoleId = DEFAULT; },
    (snapshot) => { snapshot.policyMode = 'full-reset'; },
  ]) {
    const snapshot = structuredClone(w.snapshot); mutate(snapshot);
    await assert.rejects(w.run('apply', { snapshot }));
  }
  assert.deepEqual(f.mutations, []);
});

test('targeted source role changes immediately before write are skipped without touching other roles', async (t) => {
  const f = fixture(); const w = await workspace(t, f, targetOptions);
  const fetch = f.transport.fetchMember;
  let reads = 0;
  f.transport.fetchMember = async (id) => {
    if (id === MEMBER && ++reads === 2) {
      f.members.get(MEMBER).roleIds = [GUILD, NEW];
    }
    return fetch(id);
  };
  const result = await w.run();
  assert.equal(result.skipped['source-drift'], 1);
  assert.deepEqual(f.members.get(MEMBER).roleIds, [GUILD, NEW]);
  assert.equal(f.mutations.some((operation) => operation[1] === MEMBER), false);
  assert.equal((await w.run('restore')).skipped['not-applied'], 1);
  assert.deepEqual(f.members.get(MEMBER).roleIds, [GUILD, NEW]);
});

test('CLI rejects conflicting target flags without login or creating artifacts', async () => {
  for (const args of [
    ['--operator', OPERATOR, '--remove-role', OLD, '--default-role', DEFAULT],
    ['--operator', OPERATOR, '--remove-role', OLD, '--keep-role', STAFF],
    ['--operator', OPERATOR, '--remove-role', GUILD],
    ['--apply', '--snapshot', 'not-a-file', '--remove-role', OLD],
  ]) {
    const result = await promisify(execFile)(process.execPath, ['scripts/reset-member-roles.js', ...args], {
      env: { ...process.env, GUILD_ID: GUILD, BOT_TOKEN: 'never-login-test-token' }, windowsHide: true,
    }).then(() => assert.fail('invalid CLI arguments must fail'), (error) => error);
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stderr, /TokenInvalid|login/i);
  }
});
