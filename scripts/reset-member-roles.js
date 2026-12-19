#!/usr/bin/env node
import 'dotenv/config';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import {
  createDiscordRoleResetTransport, createRoleResetPreview, executeRoleReset,
  saveRoleResetSnapshot, validateRoleResetOptions, validateRoleResetSnapshot, withRoleResetLock,
} from '../src/services/member-role-reset.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backupDirectory = resolve(root, 'logs', 'role-reset');
const help = `Reset role Discord: mặc định chỉ preview (không thay role).
  node scripts/reset-member-roles.js --operator USER_ID --default-role ROLE_ID|everyone [--keep-role ROLE_ID,ROLE_ID]
  node scripts/reset-member-roles.js --operator USER_ID --remove-role ROLE_ID
  node scripts/reset-member-roles.js --apply --snapshot PATH --operator USER_ID --confirm-guild GUILD_ID
  node scripts/reset-member-roles.js --restore --snapshot PATH --operator USER_ID --confirm-guild GUILD_ID
BOT_TOKEN và GUILD_ID lấy từ môi trường/.env. Xem docs/role-reset-usage.md.`;

function parseArguments(args) {
  const result = { mode: 'preview', keepRoleIds: [] };
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--help') return { help: true };
    if (['--preview', '--apply', '--restore'].includes(flag)) {
      if (seen.has('mode')) throw new Error('Chỉ chọn một chế độ.');
      seen.add('mode'); result.mode = flag.slice(2); continue;
    }
    const key = { '--operator': 'operatorId', '--default-role': 'defaultRoleId', '--remove-role': 'removeRoleId', '--snapshot': 'snapshotPath', '--confirm-guild': 'confirmGuildId', '--keep-role': 'keepRoleIds' }[flag];
    const value = args[++index];
    if (!key || !value || value.startsWith('--')) throw new Error(`Tham số không hợp lệ: ${flag}`);
    if (key === 'keepRoleIds') result.keepRoleIds.push(...value.split(',').map((id) => id.trim()));
    else {
      if (seen.has(key)) throw new Error(`Tham số lặp: ${flag}`);
      seen.add(key); result[key] = value;
    }
  }
  return result;
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.help) { console.log(help); return; }
  const guildId = process.env.GUILD_ID;
  let snapshot;
  let options;
  if (args.mode === 'preview') {
    if (args.snapshotPath || args.confirmGuildId) throw new Error('Preview không nhận snapshot/confirm.');
    options = validateRoleResetOptions({ ...args, guildId });
  } else {
    if (!args.snapshotPath || args.defaultRoleId || args.removeRoleId || args.keepRoleIds.length) throw new Error('Apply/restore cần --snapshot; policy lấy từ snapshot.');
    args.snapshotPath = resolve(args.snapshotPath);
    if (dirname(args.snapshotPath) !== backupDirectory) throw new Error('Snapshot phải nằm trong logs/role-reset của dự án.');
    snapshot = JSON.parse(await readFile(args.snapshotPath, 'utf8'));
    options = validateRoleResetSnapshot(snapshot);
    if (guildId !== options.guildId || args.confirmGuildId !== guildId || args.operatorId !== options.operatorId) throw new Error('GUILD_ID, --confirm-guild và operator phải khớp snapshot.');
  }
  if (!process.env.BOT_TOKEN) throw new Error('Thiếu BOT_TOKEN.');
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
  try {
    await withRoleResetLock(backupDirectory, guildId, async () => {
      const ready = once(client, Events.ClientReady, { signal: AbortSignal.timeout(30_000) });
      // Install readiness listener before login; never load normal bot handlers/jobs.
      await Promise.all([ready, client.login(process.env.BOT_TOKEN)]);
      const transport = createDiscordRoleResetTransport(client, guildId);
      if (args.mode === 'preview') {
        const preview = await createRoleResetPreview(transport, options);
        const path = await saveRoleResetSnapshot(preview, backupDirectory);
        console.log(JSON.stringify({ mode: 'preview', policy: preview.policyMode || 'full-reset', removeRoleId: preview.removeRoleId, snapshot: path, counts: preview.counts }, null, 2));
      } else {
        const result = await executeRoleReset({ transport, snapshot, snapshotPath: args.snapshotPath,
          mode: args.mode, guildId, operatorId: args.operatorId, confirmGuildId: args.confirmGuildId,
          onProgress: (progress) => console.log(JSON.stringify({ mode: args.mode, ...progress })),
        });
        console.log(JSON.stringify({ ...result, policy: options.policyMode || 'full-reset', removeRoleId: options.removeRoleId }, null, 2));
        if (result.failed || Object.keys(result.skipped).some((reason) => !['bot', 'owner', 'operator', 'keep-role-member', 'unchanged', 'already-removed', 'not-applied', 'already-restored'].includes(reason))) process.exitCode = 2;
      }
    });
  } finally { client.destroy(); }
}

main().catch((error) => {
  // Library error messages may include request metadata. Only print a safe code or our own validation text.
  console.error(error?.code ? `Reset dừng: ${String(error.code)}. Kiểm tra journal và tài liệu khôi phục.` : error.message);
  process.exitCode = 1;
});
