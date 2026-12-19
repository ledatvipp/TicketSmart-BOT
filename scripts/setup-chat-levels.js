#!/usr/bin/env node
import { config as loadEnv } from 'dotenv';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { planChatLevelSetup, resolveSetupRoles, savedChatLevelPolicy } from '../src/services/chatLevelSetup.js';

const hash = (value) => createHash('sha256').update(value ?? '<absent>').digest('hex');
const id = (value) => /^\d{15,22}$/.test(value || '');

export async function runChatLevelSetup(args = process.argv.slice(2)) {
  loadEnv();
  const option = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : null;
  const guildId = process.env.GUILD_ID;
  const channelId = option('--channel-id');
  const verifiedRoleId = option('--verified-role-id');
  const apply = args.includes('--apply');
  if (!id(guildId) || !id(channelId) || !id(verifiedRoleId) || !process.env.BOT_TOKEN) {
    throw new Error('Require GUILD_ID/BOT_TOKEN and --channel-id/--verified-role-id');
  }
  if (apply && option('--confirm-guild') !== guildId) throw new Error('--confirm-guild must match GUILD_ID');
  const { PrismaClient } = await import('../src/generated/client/index.js');
  const { normalizeChatLevelConfig } = await import('../src/services/chatLevelService.js');
  const db = new PrismaClient();
  const request = async (path, body = null) => {
    const response = await fetch(`https://discord.com/api/v10${path}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bot ${process.env.BOT_TOKEN}`, 'Content-Type': 'application/json',
        ...(body ? { 'X-Audit-Log-Reason': 'Authorized%20Level%20Chat%20milestone%20setup' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`Discord ${body ? 'role creation' : 'read'} returned HTTP ${response.status}`);
    return response.json();
  };
  try {
    const current = await db.guildConfig.findUnique({ where: { guildId }, select: { chatLevelConfig: true } });
    const raw = current?.chatLevelConfig ?? null;
    const policy = savedChatLevelPolicy(raw);
    const config = normalizeChatLevelConfig(policy.value);
    const bot = await request('/users/@me');
    const [guild, roles, channels, botMember] = await Promise.all([
      request(`/guilds/${guildId}`), request(`/guilds/${guildId}/roles`),
      request(`/guilds/${guildId}/channels`), request(`/guilds/${guildId}/members/${bot.id}`),
    ]);
    if (guild.id !== guildId || !bot.bot) throw new Error('Unexpected guild or bot identity');
    // Keep financial rewards off for a fresh setup; a secret's presence is not delivery proof.
    const plan = planChatLevelSetup({ guildId, roles, channels, botMember, verifiedRoleId, channelId,
      baseConfig: config, existing: policy.saved, financialServiceReady: false });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const directory = resolve(option('--report-dir') || 'logs/chat-level-setup');
    await mkdir(directory, { recursive: true });
    const databases = await db.$queryRawUnsafe('PRAGMA database_list');
    const databaseFile = databases.find((row) => row.name === 'main')?.file;
    const highestBotRole = roles.filter((role) => botMember.roles.includes(role.id)).sort((a, b) => b.position - a.position)[0];
    const proof = { bot: { id: bot.id, username: bot.username, memberId: botMember.user.id,
      highestRole: { id: highestBotRole.id, name: highestBotRole.name, position: highestBotRole.position } },
      verifiedRole: roles.filter((role) => role.id === verifiedRoleId).map(({ id, name, position }) => ({ id, name, position }))[0],
      channel: channels.filter((channel) => channel.id === channelId).map(({ id, name, type, parent_id }) => ({ id, name, type, parentId: parent_id }))[0] };
    const evidence = { mode: apply ? 'apply' : 'dry-run', at: new Date().toISOString(), guild: { id: guild.id, name: guild.name },
      databaseFile, previousConfigHash: hash(raw), proof, plan,
      forbiddenActions: ['member role assignment', 'messages', 'XP reset', 'reward grants', 'role reorder'] };
    const report = resolve(directory, `guild-level-${timestamp}.json`);
    await writeFile(report, JSON.stringify(evidence, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ mode: evidence.mode, guild: evidence.guild, report,
      roleActions: plan.tierRoles.map(({ name, minLevel, action }) => ({ name, minLevel, action })),
      financialRewards: plan.financialRewards }));
    if (!apply) return evidence;

    const backupDirectory = resolve('backups/chat-level-setup', timestamp);
    await mkdir(backupDirectory, { recursive: true });
    const backup = resolve(backupDirectory, 'before.sqlite');
    const copied = spawnSync(process.env.PYTHON || 'python', ['-c',
      'import pathlib,sqlite3,sys; s=sqlite3.connect(pathlib.Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True); t=sqlite3.connect(sys.argv[2]); s.backup(t); t.close(); s.close()', databaseFile, backup],
    { encoding: 'utf8', windowsHide: true });
    if (copied.status !== 0) throw new Error('Consistent SQLite backup failed; no role/config changes performed');
    await writeFile(resolve(backupDirectory, 'config-before.json'), JSON.stringify({ guildId, chatLevelConfig: raw, roles: plan.tierRoles }, null, 2), { flag: 'wx' });
    const check = await db.guildConfig.findUnique({ where: { guildId }, select: { chatLevelConfig: true } });
    if (hash(check?.chatLevelConfig ?? null) !== evidence.previousConfigHash) throw new Error('Guild config changed after preview');
    const created = [];
    const journal = resolve(backupDirectory, 'created-roles.json');
    await writeFile(journal, '[]', { flag: 'wx' });
    for (const tier of plan.tierRoles.filter((row) => row.action === 'create').sort((a, b) => b.minLevel - a.minLevel)) {
      const role = await request(`/guilds/${guildId}/roles`, { name: tier.name, permissions: '0',
        colors: { primary_color: tier.color, secondary_color: null, tertiary_color: null },
        hoist: false, mentionable: false });
      created.push({ id: role.id, name: role.name, permissions: role.permissions });
      await writeFile(journal, JSON.stringify(created, null, 2));
      if (role.permissions !== '0' || role.managed) throw new Error('Unexpected created-role permissions; review Discord before retry');
    }
    const after = JSON.stringify(normalizeChatLevelConfig(resolveSetupRoles(plan, created)));
    await db.$transaction(async (tx) => {
      if (current) {
        const changed = await tx.guildConfig.updateMany({ where: { guildId, chatLevelConfig: raw }, data: { chatLevelConfig: after } });
        if (changed.count !== 1) throw new Error('Guild config changed while roles were prepared');
      } else {
        await tx.guildConfig.create({ data: { guildId, chatLevelConfig: after } });
      }
    });
    const readback = await db.guildConfig.findUnique({ where: { guildId }, select: { chatLevelConfig: true } });
    if (readback.chatLevelConfig !== after) throw new Error('Config read-back mismatch');
    const liveRoles = await request(`/guilds/${guildId}/roles`);
    if (!created.every((role) => liveRoles.some((row) => row.id === role.id && row.permissions === '0' && !row.managed))) {
      throw new Error('Role read-back mismatch');
    }
    const receipt = { guildId, proof, backup, created, configHash: hash(after), config: JSON.parse(after),
      runtime: 'not started; activation unverified', messagesSent: 0, memberEdits: 0, financialGrants: 0 };
    await writeFile(resolve(directory, `guild-level-applied-${timestamp}.json`), JSON.stringify(receipt, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ status: 'configured', backup, rolesCreated: created.length,
      rolesReused: plan.tierRoles.filter((row) => row.action !== 'create').length, configHash: receipt.configHash,
      runtime: receipt.runtime, financialRewards: plan.financialRewards }));
    return receipt;
  } finally { await db.$disconnect(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runChatLevelSetup().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
