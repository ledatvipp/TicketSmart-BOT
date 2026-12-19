import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, link, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PermissionFlagsBits } from 'discord.js';

const privilegedPermissions = [
  'Administrator', 'ManageRoles', 'ManageGuild', 'ManageChannels', 'ManageWebhooks',
  'KickMembers', 'BanMembers', 'ModerateMembers', 'ManageMessages', 'ManageThreads',
  'ManageEvents', 'ManageNicknames', 'MentionEveryone',
  'ManageGuildExpressions', 'PinMessages', 'ViewAuditLog',
].map((name) => PermissionFlagsBits[name]).filter((bit) => typeof bit === 'bigint');
const sorted = (ids) => [...new Set(ids)].sort();
const same = (left, right) => JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
const digest = (snapshot) => createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
const fail = (message) => { throw new Error(message); };
const validId = (id) => typeof id === 'string' && /^\d{17,20}$/.test(id);
const errorCode = (error) => String(error?.code ?? error?.status ?? 'UNKNOWN');
const fatal = (error) => [401, 403, 10004, 10007, 40001, 50001, 50013, 50014, 'TokenInvalid', 'ROLE_RESET_PERMISSION'].includes(error?.code)
  || [401, 403].includes(error?.status);

export function validateRoleResetOptions({ guildId, operatorId, defaultRoleId, keepRoleIds = [], removeRoleId, policyMode }) {
  if (!validId(guildId) || !validId(operatorId)) fail('GUILD_ID và --operator phải là Discord ID hợp lệ.');
  if (policyMode && !['full-reset', 'remove-role'].includes(policyMode)) fail('Policy reset không hợp lệ.');
  if (removeRoleId !== undefined || policyMode === 'remove-role') {
    if (!validId(removeRoleId) || removeRoleId === guildId) fail('--remove-role phải là role ID hợp lệ, không phải @everyone.');
    if (defaultRoleId !== undefined || !Array.isArray(keepRoleIds) || keepRoleIds.length) fail('--remove-role không dùng chung --default-role/--keep-role.');
    if (policyMode === 'full-reset') fail('Policy không khớp --remove-role.');
    return { guildId, operatorId, policyMode: 'remove-role', removeRoleId, keepRoleIds: [] };
  }
  if (defaultRoleId !== 'everyone' && !validId(defaultRoleId)) fail('Cần --default-role ROLE_ID hoặc everyone.');
  if (!Array.isArray(keepRoleIds) || keepRoleIds.some((id) => !validId(id))) fail('--keep-role phải chứa Discord role ID.');
  return { guildId, operatorId, defaultRoleId: defaultRoleId === 'everyone' ? guildId : defaultRoleId, keepRoleIds: sorted(keepRoleIds) };
}

function permissionFailure(message) {
  const error = new Error(message);
  error.code = 'ROLE_RESET_PERMISSION';
  throw error;
}

function checkContext(context, options, { restoring = false } = {}) {
  if (context.guildId !== options.guildId || context.operatorId !== options.operatorId) fail('Guild/operator không khớp.');
  if (!context.botCanManageRoles || !context.operatorCanManageRoles) permissionFailure('Bot và operator cần Manage Roles (owner được phép).');
  const roles = new Map(context.roles.map((role) => [role.id, role]));
  for (const id of options.keepRoleIds) if (!roles.has(id)) fail(`Role cần giữ không tồn tại: ${id}`);
  if (!restoring) {
    const targeted = options.policyMode === 'remove-role';
    const role = roles.get(targeted ? options.removeRoleId : options.defaultRoleId);
    if (targeted) {
      if (!role || role.managed || !role.editable) permissionFailure('Role cần gỡ phải tồn tại, không managed và thấp hơn bot.');
      return roles;
    }
    if (!role) fail('Role mặc định không tồn tại.');
    if (role.id !== options.guildId && (role.managed || !role.editable)) permissionFailure('Role mặc định phải không managed và thấp hơn role cao nhất của bot.');
    if (privilegedPermissions.some((bit) => (BigInt(role.permissions) & bit) !== 0n)) fail('Role mặc định có quyền quản trị/kiểm duyệt; chọn role thành viên an toàn.');
  }
  return roles;
}

function skipReason(member, context, options) {
  if (member.bot) return 'bot';
  if (options.policyMode === 'remove-role') return null;
  if (member.id === context.ownerId) return 'owner';
  if (member.id === options.operatorId) return 'operator';
  if (member.roleIds.some((id) => options.keepRoleIds.includes(id))) return 'keep-role-member';
  return null;
}

export async function createRoleResetPreview(transport, options) {
  const context = await transport.fetchContext(options.operatorId);
  const roles = checkContext(context, options);
  const members = await transport.fetchAllMembers();
  const rows = members.map((member) => {
    const beforeRoleIds = sorted([...member.roleIds, options.guildId]);
    const skip = skipReason(member, context, options);
    const retained = beforeRoleIds.filter((id) => id === options.guildId || !roles.get(id)?.editable || roles.get(id)?.managed);
    const afterRoleIds = skip ? beforeRoleIds : options.policyMode === 'remove-role'
      ? beforeRoleIds.filter((id) => id !== options.removeRoleId)
      : sorted([...retained, options.defaultRoleId]);
    return {
      memberId: member.id, beforeRoleIds, afterRoleIds,
      skip: skip ?? (same(beforeRoleIds, afterRoleIds) ? 'unchanged' : null),
      retained: retained.filter((id) => id !== options.guildId).map((id) => ({
        roleId: id, reason: roles.get(id)?.managed ? 'managed' : 'hierarchy-or-missing',
      })),
    };
  });
  const reasons = {};
  for (const row of rows) if (row.skip) reasons[row.skip] = (reasons[row.skip] ?? 0) + 1;
  const snapshotRows = options.policyMode === 'remove-role' ? rows.filter((row) => !row.skip) : rows;
  return {
    version: 1, id: randomUUID(), createdAt: new Date().toISOString(), ...options,
    botId: context.botId, roles: context.roles, members: snapshotRows,
    counts: { members: rows.length, changing: rows.filter((row) => !row.skip).length, skipped: reasons,
      retainedUneditableRoles: snapshotRows.reduce((total, row) => total + row.retained.length, 0) },
  };
}

export function validateRoleResetSnapshot(snapshot) {
  if (snapshot?.version !== 1 || typeof snapshot.id !== 'string'
    || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(snapshot.id)
    || !validId(snapshot.botId)) fail('Snapshot không hợp lệ.');
  const options = validateRoleResetOptions(snapshot);
  if (!Array.isArray(snapshot.roles) || !Array.isArray(snapshot.members)) fail('Snapshot thiếu roles/members.');
  const roles = new Map();
  for (const role of snapshot.roles) {
    if (!validId(role.id) || roles.has(role.id) || !/^\d+$/.test(role.permissions)
      || typeof role.managed !== 'boolean' || typeof role.editable !== 'boolean') fail('Role snapshot không hợp lệ.');
    roles.set(role.id, role);
  }
  const memberIds = new Set();
  for (const row of snapshot.members) {
    if (!validId(row.memberId) || memberIds.has(row.memberId)
      || !Array.isArray(row.beforeRoleIds) || !Array.isArray(row.afterRoleIds)
      || [...row.beforeRoleIds, ...row.afterRoleIds].some((id) => !validId(id))
      || !row.beforeRoleIds.includes(options.guildId) || !row.afterRoleIds.includes(options.guildId)) fail('Member snapshot không hợp lệ.');
    memberIds.add(row.memberId);
    const expected = row.skip ? row.beforeRoleIds : options.policyMode === 'remove-role'
      ? row.beforeRoleIds.filter((id) => id !== options.removeRoleId)
      : [...row.beforeRoleIds.filter((id) => id === options.guildId || roles.get(id)?.managed || !roles.get(id)?.editable), options.defaultRoleId];
    if (!same(row.afterRoleIds, expected)) fail('Snapshot có danh sách role đích không khớp policy.');
  }
  return options;
}

async function privateDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    // Node's chmod modes do not restrict Windows ACLs. Grant only the current user,
    // SYSTEM and machine administrators; pass the path as data, never shell code.
    const script = `$ErrorActionPreference = 'Stop'
      $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl = [System.Security.AccessControl.DirectorySecurity]::new()
      $acl.SetAccessRuleProtection($true, $false)
      $acl.SetOwner($sid)
      foreach ($principal in @($sid, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'), [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($principal, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
      }
      [System.IO.Directory]::SetAccessControl($env:ROLE_RESET_PRIVATE_DIRECTORY, $acl)`;
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, env: { ...process.env, ROLE_RESET_PRIVATE_DIRECTORY: directory },
    });
  } else {
    const { chmod } = await import('node:fs/promises');
    await chmod(directory, 0o700);
  }
}

// Publish a fully written file with an exclusive hard link: existing snapshots are never replaced.
export async function saveRoleResetSnapshot(snapshot, directory) {
  validateRoleResetSnapshot(snapshot);
  await privateDirectory(directory);
  const path = join(directory, `${snapshot.id}.json`);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(`${JSON.stringify(snapshot, null, 2)}\n`);
    await file.sync();
  } finally { await file.close(); }
  try { await link(temporary, path); } finally { await unlink(temporary); }
  return path;
}

export async function withRoleResetLock(directory, guildId, action) {
  if (!validId(guildId)) fail('Guild ID khóa phiên không hợp lệ.');
  await privateDirectory(directory);
  const path = join(directory, `${guildId}.lock`);
  const file = await open(path, 'wx', 0o600).catch((error) => {
    if (error.code === 'EEXIST') fail(`Một phiên reset đang khóa guild; kiểm tra tiến trình trước khi xóa lock: ${path}`);
    throw error;
  });
  try {
    await file.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    await file.sync();
    return await action();
  } finally { await file.close(); await unlink(path); }
}

async function readJournal(path) {
  let raw;
  try { raw = await readFile(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  // A torn last line is ambiguous and must be inspected; never silently ignore it.
  return raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function lastIntent(events, memberId) {
  return events.filter((event) => event.type === 'intent' && event.memberId === memberId).at(-1);
}

function unchangedTracked(current, expected, tracked) {
  return same(current.filter((id) => tracked.includes(id)), expected.filter((id) => tracked.includes(id)));
}

export async function executeRoleReset({ transport, snapshot, snapshotPath, mode, guildId, operatorId, confirmGuildId, onProgress = () => {} }) {
  const options = validateRoleResetSnapshot(snapshot);
  const targeted = options.policyMode === 'remove-role';
  if (!['apply', 'restore'].includes(mode)) fail('Chế độ phải là apply hoặc restore.');
  if (guildId !== options.guildId || confirmGuildId !== options.guildId || operatorId !== options.operatorId) fail('Cần xác nhận đúng guild và cùng operator của snapshot.');
  const context = await transport.fetchContext(operatorId);
  if (context.botId !== snapshot.botId) fail('Bot hiện tại khác bot tạo snapshot.');
  checkContext(context, options, { restoring: mode === 'restore' });
  const applyPath = `${snapshotPath}.apply.jsonl`;
  const applyEvents = mode === 'restore' ? await readJournal(applyPath) : [];
  if (mode === 'restore' && (applyEvents[0]?.snapshotDigest !== digest(snapshot))) fail('Không có journal apply đúng snapshot để khôi phục.');
  const journalPath = `${snapshotPath}.${mode}.jsonl`;
  const previous = mode === 'restore' ? await readJournal(journalPath) : [];
  if (previous.length && previous[0]?.snapshotDigest !== digest(snapshot)) fail('Journal restore không khớp snapshot.');
  const journal = await open(journalPath, previous.length ? 'a' : 'wx', 0o600);
  const append = async (event) => {
    await journal.writeFile(`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
    await journal.sync();
  };
  const result = { mode, completed: 0, skipped: {}, failed: 0, journalPath };
  const skip = async (memberId, reason) => {
    result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
    await append({ type: 'skip', memberId, reason });
  };
  try {
    if (!previous.length) await append({ type: 'start', mode, snapshotDigest: digest(snapshot), operatorId, guildId });
    for (const row of snapshot.members) {
      if (row.skip) { await skip(row.memberId, row.skip); continue; }
      if (mode === 'restore' && previous.some((event) => event.type === 'member-complete' && event.memberId === row.memberId)) {
        await skip(row.memberId, 'already-restored'); continue;
      }
      let expected = row.beforeRoleIds;
      const applied = applyEvents.filter((event) => event.type === 'intent' && event.memberId === row.memberId
        && (!targeted || (event.action === 'remove' && event.roleId === options.removeRoleId)));
      if (mode === 'restore' && !applied.length) { await skip(row.memberId, 'not-applied'); continue; }
      try {
        let current = await transport.fetchMember(row.memberId);
        if (!current) { await skip(row.memberId, 'left-guild'); continue; }
        const liveContext = await transport.fetchContext(operatorId);
        checkContext(liveContext, options, { restoring: mode === 'restore' });
        const exemption = skipReason(current, liveContext, options);
        if (exemption) { await skip(row.memberId, exemption); continue; }
        if (targeted) {
          // Only the selected role belongs to this policy. Concurrent unrelated role changes are preserved.
          expected = sorted(current.roleIds);
          if (mode === 'apply' && !expected.includes(options.removeRoleId)) {
            await skip(row.memberId, 'already-removed'); continue;
          }
        } else if (mode === 'restore') {
          const tracked = sorted([...row.beforeRoleIds, ...row.afterRoleIds]);
          const last = lastIntent(previous, row.memberId) ?? lastIntent(applyEvents, row.memberId);
          const candidates = [last.beforeRoleIds, last.afterRoleIds, row.beforeRoleIds];
          if (!candidates.some((ids) => unchangedTracked(current.roleIds, ids, tracked))) { await skip(row.memberId, 'source-drift'); continue; }
          expected = sorted(current.roleIds);
        } else if (!same(current.roleIds, expected)) { await skip(row.memberId, 'source-drift'); continue; }
        const additions = mode === 'apply'
          ? row.afterRoleIds.filter((id) => !row.beforeRoleIds.includes(id))
          : sorted(applied.filter((event) => event.action === 'remove').map((event) => event.roleId)).filter((id) => !expected.includes(id));
        const removals = mode === 'apply'
          ? row.beforeRoleIds.filter((id) => !row.afterRoleIds.includes(id))
          : sorted(applied.filter((event) => event.action === 'add').map((event) => event.roleId)).filter((id) => expected.includes(id) && !row.beforeRoleIds.includes(id));
        // Add first: failure to grant the default cannot strip a member's original roles.
        let interrupted = false;
        for (const [action, roleId] of [...additions.map((id) => ['add', id]), ...removals.map((id) => ['remove', id])]) {
          const state = await transport.fetchContext(operatorId);
          const roles = checkContext(state, options, { restoring: mode === 'restore' });
          current = await transport.fetchMember(row.memberId);
          if (!current || skipReason(current, state, options) || !(targeted
            ? unchangedTracked(current.roleIds, expected, [options.removeRoleId])
            : same(current.roleIds, expected))) {
            await skip(row.memberId, 'source-drift'); interrupted = true; break;
          }
          if (targeted) expected = sorted(current.roleIds);
          const role = roles.get(roleId);
          const original = snapshot.roles.find((saved) => saved.id === roleId);
          if (!role || role.managed || !role.editable || role.permissions !== original?.permissions) {
            await skip(row.memberId, 'role-changed-or-uneditable'); interrupted = true; break;
          }
          const afterRoleIds = action === 'add' ? sorted([...expected, roleId]) : expected.filter((id) => id !== roleId);
          await append({ type: 'intent', memberId: row.memberId, action, roleId, beforeRoleIds: expected, afterRoleIds });
          await transport[`${action}Role`](row.memberId, roleId, `Role ${mode}; operator ${operatorId}; snapshot ${snapshot.id}`);
          await append({ type: 'done', memberId: row.memberId, action, roleId });
          expected = afterRoleIds;
        }
        if (!interrupted) {
          const verified = await transport.fetchMember(row.memberId);
          if (!verified || !(targeted ? unchangedTracked(verified.roleIds, expected, [options.removeRoleId])
            : same(verified.roleIds, expected))) await skip(row.memberId, 'post-write-drift');
          else { result.completed++; await append({ type: 'member-complete', memberId: row.memberId }); }
        }
      } catch (error) {
        result.failed++;
        await append({ type: 'error', memberId: row.memberId, code: errorCode(error), fatal: fatal(error) });
        if (fatal(error) || !error?.code) throw error;
      }
      onProgress({ completed: result.completed, failed: result.failed });
    }
    await append({ type: 'finish', result });
    return result;
  } finally { await journal.close(); }
}

export function createDiscordRoleResetTransport(client, guildId) {
  let guild;
  const serializeMember = (member) => ({ id: member.id, bot: member.user.bot, roleIds: sorted(member.roles.cache.keys()) });
  return {
    async fetchContext(operatorId) {
      guild = await client.guilds.fetch({ guild: guildId, force: true });
      const freshRoles = await guild.roles.fetch();
      const bot = await guild.members.fetch({ user: client.user.id, force: true });
      const operator = await guild.members.fetch({ user: operatorId, force: true });
      if (operator.user.bot) permissionFailure('Operator phải là thành viên người thật.');
      return {
        guildId: guild.id, ownerId: guild.ownerId, botId: bot.id, operatorId,
        botCanManageRoles: bot.permissions.has(PermissionFlagsBits.ManageRoles),
        operatorCanManageRoles: operator.id === guild.ownerId || operator.permissions.has(PermissionFlagsBits.ManageRoles),
        roles: [...freshRoles.values()].map((role) => ({
          id: role.id, name: role.name, managed: role.managed, position: role.position,
          permissions: role.permissions.bitfield.toString(), editable: role.id !== guild.id && !role.managed && bot.roles.highest.comparePositionTo(role) > 0,
        })),
      };
    },
    async fetchAllMembers() { return [...(await guild.members.fetch({ time: 120_000 })).values()].map(serializeMember); },
    async fetchMember(id) {
      try { return serializeMember(await guild.members.fetch({ user: id, force: true })); }
      catch (error) { if (error.code === 10007) return null; throw error; }
    },
    async addRole(id, roleId, reason) { await guild.members.cache.get(id).roles.add(roleId, reason); },
    async removeRole(id, roleId, reason) { await guild.members.cache.get(id).roles.remove(roleId, reason); },
  };
}
