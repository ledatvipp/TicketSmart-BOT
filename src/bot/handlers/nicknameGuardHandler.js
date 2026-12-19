import { AuditLogEvent, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import { inspectMemberIdentity, resolveSafeFallbackNickname } from '../../moderation/nicknameGuard.js';
import { getConfig, getStaff } from '../utils/api.js';
import logger from '../utils/logger.js';
import { recordNativeEvent } from './moderation-native.js';

const DEFAULT_MOD_LOG_CHANNEL_ID = '1390328558102122558';

// Các Role thuộc đội ngũ quản trị / vận hành trên IS7MC (bao gồm cả role có guild perm = 0)
export const DEFAULT_STAFF_EXEMPT_ROLE_IDS = new Set([
  '1407756571966177500', // OWNER
  '1390328557066256464', // ADMIN
  '1479662812455239791', // DEV
  '1581972253514670130', // Mod
  '1424402088221212853', // Support
  '1393133150221107210', // Thư ký
  '1395054439974436898', // Police
  '1394968172003725395', // Helper
  '1390328557040828577', // Tickets Admin
  '1390328557040828578', // Tickets Support
  '1390355950438977577', // Tickets Support
]);

const ANTI_LOOP_TTL_MS = 15_000;
const DM_COOLDOWN_MS = 60_000;
const STAFF_CACHE_TTL_MS = 60_000;
const AUDIT_WINDOW_MS = 6_000;

const botAppliedNicknames = new Map();
const dmCooldowns = new Map();
const inFlightMembers = new Set();

let staffIdCache = new Set();
let staffCacheFetchedAt = 0;

function sweepState(now = Date.now()) {
  if (botAppliedNicknames.size > 200) {
    for (const [key, entry] of botAppliedNicknames.entries()) {
      if (now - entry.at > ANTI_LOOP_TTL_MS) botAppliedNicknames.delete(key);
    }
  }
  if (dmCooldowns.size > 300) {
    for (const [key, ts] of dmCooldowns.entries()) {
      if (now - ts > DM_COOLDOWN_MS) dmCooldowns.delete(key);
    }
  }
}

async function getActiveStaffIds() {
  const now = Date.now();
  if (now - staffCacheFetchedAt < STAFF_CACHE_TTL_MS && staffIdCache.size > 0) {
    return staffIdCache;
  }
  try {
    const rows = await getStaff({ force: true });
    staffIdCache = new Set(
      (Array.isArray(rows) ? rows : [])
        .filter((r) => r?.discordId && r.role !== 'VIEWER')
        .map((r) => String(r.discordId)),
    );
    staffCacheFetchedAt = now;
  } catch {
    // Giữ cache cũ nếu API tạm bận
  }
  return staffIdCache;
}

export function isExemptFromNicknameGuard(member, rawConfig = {}, modCfg = {}, activeStaffIds = new Set()) {
  if (!member || member.user?.bot) return true;
  if (member.id === member.guild?.ownerId) return true;
  if (member.permissions?.has?.([
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.ManageNicknames,
  ], false)) {
    return true;
  }
  if (activeStaffIds instanceof Set && activeStaffIds.has(String(member.id))) {
    return true;
  }

  const exemptRoleIds = new Set([
    ...DEFAULT_STAFF_EXEMPT_ROLE_IDS,
    ...(rawConfig?.staffRoleId ? [String(rawConfig.staffRoleId)] : []),
    ...(Array.isArray(modCfg?.exemptRoleIds) ? modCfg.exemptRoleIds.map(String) : []),
  ]);

  if (!member.roles?.cache) return false;
  return member.roles.cache.some((role) => exemptRoleIds.has(String(role.id)));
}

async function wasNicknameSetByAdminOrBot(guild, targetUserId, botUserId, now = Date.now()) {
  if (!guild?.fetchAuditLogs) return false;
  try {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberUpdate, limit: 5 });
    for (const entry of logs?.entries?.values?.() || []) {
      if (String(entry.targetId) !== String(targetUserId)) continue;
      const age = now - Number(entry.createdTimestamp || 0);
      if (age < 0 || age > AUDIT_WINDOW_MS) continue;
      const changedNick = Array.isArray(entry.changes) && entry.changes.some((c) => c?.key === 'nick');
      if (!changedNick) continue;
      if (botUserId && String(entry.executorId) === String(botUserId)) return true;
      if (entry.executorId && String(entry.executorId) !== String(targetUserId)) {
        if (String(entry.executorId) === String(guild.ownerId)) return true;
        const execMember = guild.members?.cache?.get(entry.executorId)
          || await guild.members?.fetch?.(entry.executorId).catch(() => null);
        if (execMember?.permissions?.has?.(PermissionFlagsBits.Administrator)) {
          return true;
        }
      }
      return false;
    }
  } catch {
    // Thiếu quyền ViewAuditLog hoặc lỗi mạng tạm thời -> vẫn xử lý bình thường
  }
  return false;
}

async function sendNicknameDmNotice(member, { oldName, newDisplayName, matchedLabel, reason }, now = Date.now()) {
  if (!member?.user || typeof member.user.send !== 'function') return;
  const key = `${member.guild.id}:${member.id}`;
  const lastSent = dmCooldowns.get(key) || 0;
  if (now - lastSent < DM_COOLDOWN_MS) return;
  dmCooldowns.set(key, now);

  try {
    const embed = new EmbedBuilder()
      .setColor(0xF59E0B)
      .setTitle('🛡️ Nhắc Nhở Tên Hiển Thị • iS7mc.net')
      .setDescription([
        `Tên hiển thị của bạn tại **${member.guild.name}** đã được hệ thống tự động đặt lại để tránh gây hiểu nhầm thành đội ngũ Staff/Quản trị.`,
        `• **Tên bị chặn:** \`${String(oldName || '').slice(0, 60)}\``,
        `• **Lý do:** ${reason} (\`${matchedLabel}\`)`,
        `• **Tên mới:** **${newDisplayName}**`,
        '• **Lưu ý:** Bạn vẫn có thể tự đổi nickname hợp lệ khác (không dùng các danh xưng như `ADMIN`, `HELPER`, `POLICE`, `QUẢN LÝ`, `OWNER`, `STAFF`, `BQT`...).',
      ].join('\n'))
      .setTimestamp();
    await member.user.send({ embeds: [embed] }).catch(() => {});
  } catch {}
}

async function sendNicknameLogEmbed(guild, modCfg, payload) {
  const logChannelId = modCfg?.logChannelId || DEFAULT_MOD_LOG_CHANNEL_ID;
  if (!logChannelId || !guild) return;
  try {
    const logChannel = guild.channels.cache.get(logChannelId)
      || await guild.channels.fetch(logChannelId).catch(() => null);
    if (!logChannel?.isTextBased?.()) return;

    const embed = new EmbedBuilder()
      .setColor(0xE67E22)
      .setTitle('🛡️ Nickname Guard • Chặn Tên Giả Danh Staff')
      .setDescription([
        `> **Thành viên:** <@${payload.userId}> (\`${payload.userTag || payload.userId}\`)`,
        `> **Nguồn phát hiện:** \`${payload.activeField}\``,
        `> **Tên vi phạm:** \`${String(payload.oldName || '').slice(0, 80)}\``,
        `> **Đã đổi thành:** **${payload.newDisplayName}**`,
        `> **Khớp quy tắc:** \`${payload.matchedLabel}\``,
        `> **Lý do:** ${payload.reason}`,
      ].join('\n'))
      .setTimestamp();

    await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    logger.warn(`[NicknameGuard] Không thể gửi log tới #log-chat: ${err.message}`);
  }
}

async function enforceMemberNickname(member, {
  beforeNickname = null,
  rawConfig = {},
  modCfg = {},
  auditCheck = false,
  notifyUser = true,
  now = Date.now(),
} = {}) {
  const guild = member?.guild;
  if (!guild) return { acted: false, reason: 'no_guild' };
  sweepState(now);

  const lockKey = `${guild.id}:${member.id}`;
  if (inFlightMembers.has(lockKey)) return { acted: false, reason: 'in_flight' };
  inFlightMembers.add(lockKey);

  try {
    if (auditCheck) {
      const botEntry = botAppliedNicknames.get(lockKey);
      if (botEntry && now - botEntry.at <= ANTI_LOOP_TTL_MS && String(member.nickname || '') === botEntry.nick) {
        botAppliedNicknames.delete(lockKey);
        return { acted: false, reason: 'bot_loop_skip' };
      }
    }

    const activeStaffIds = await getActiveStaffIds();
    if (isExemptFromNicknameGuard(member, rawConfig, modCfg, activeStaffIds)) {
      return { acted: false, reason: 'exempt_staff' };
    }

    const identity = inspectMemberIdentity(
      {
        nickname: member.nickname,
        globalName: member.user?.globalName,
        username: member.user?.username,
      },
      modCfg,
    );
    if (!identity.blocked) {
      return { acted: false, reason: 'clean' };
    }

    const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (!me?.permissions?.has?.(PermissionFlagsBits.ManageNicknames)) {
      return { acted: false, reason: 'bot_missing_perm' };
    }
    if (me.roles?.highest && member.roles?.highest && me.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
      return { acted: false, reason: 'role_hierarchy' };
    }

    if (auditCheck && member.nickname !== beforeNickname) {
      const byAdmin = await wasNicknameSetByAdminOrBot(guild, member.id, me.id, now);
      if (byAdmin) return { acted: false, reason: 'admin_override' };
    }

    const fallbackNick = resolveSafeFallbackNickname(
      {
        userId: member.id,
        beforeNickname,
        globalName: member.user?.globalName,
        username: member.user?.username,
      },
      modCfg,
    );

    if ((member.nickname ?? null) === fallbackNick) {
      return { acted: false, reason: 'already_fallback' };
    }

    botAppliedNicknames.set(lockKey, { nick: String(fallbackNick || ''), at: now });
    try {
      await member.setNickname(fallbackNick, `Anti-Impersonation Nickname Guard (${identity.matchedLabel})`);
    } catch (err) {
      botAppliedNicknames.delete(lockKey);
      throw err;
    }

    const newDisplayName = fallbackNick || member.user?.globalName || member.user?.username || 'Tên gốc';
    const userTag = member.user?.tag || member.user?.username || member.id;

    logger.info(`[NicknameGuard] Đã xử lý tên "${identity.activeValue}" -> "${newDisplayName}" của ${userTag} (${member.id}) [${identity.matchedLabel}]`);

    if (notifyUser && modCfg.antiImpersonationNotifyUser !== false) {
      await sendNicknameDmNotice(member, {
        oldName: identity.activeValue,
        newDisplayName,
        matchedLabel: identity.matchedLabel,
        reason: identity.reason,
      }, now);
    }

    await sendNicknameLogEmbed(guild, modCfg, {
      userId: member.id,
      userTag,
      activeField: identity.activeField,
      oldName: identity.activeValue,
      newDisplayName,
      matchedLabel: identity.matchedLabel,
      reason: identity.reason,
    });

    await recordNativeEvent(guild, {
      eventId: `nickguard:${member.id}:${now}`,
      category: 'nickname-impersonation',
      channelId: modCfg.logChannelId || DEFAULT_MOD_LOG_CHANNEL_ID,
      userId: member.id,
      skipLog: true,
      reason: `Đổi tên giả danh ("${String(identity.activeValue).slice(0, 60)}" -> "${String(newDisplayName).slice(0, 60)}", khớp: ${identity.matchedLabel})`,
    });

    return {
      acted: true,
      userId: member.id,
      oldName: identity.activeValue,
      newDisplayName,
      matchedLabel: identity.matchedLabel,
    };
  } catch (err) {
    logger.warn(`[NicknameGuard] Lỗi xử lý đổi tên ${member?.id}: ${err.message}`);
    return { acted: false, reason: 'error', error: err.message };
  } finally {
    inFlightMembers.delete(lockKey);
  }
}

async function loadGuildModerationState() {
  const resp = await getConfig().catch(() => null);
  const rawConfig = resp?.data || resp || {};
  const modCfg = normalizeModerationConfig(rawConfig.moderationConfig || {});
  return { rawConfig, modCfg };
}

export async function handleMemberNicknameGuard(before, after) {
  if (!after?.guild || after.user?.bot) return;
  const nickChanged = before?.nickname !== after.nickname;
  const displayChanged = before?.displayName !== after.displayName;
  const roleChanged = before?.roles?.cache?.size !== after.roles?.cache?.size;
  if (!nickChanged && !displayChanged && !roleChanged) return;

  const { rawConfig, modCfg } = await loadGuildModerationState();
  if (modCfg.antiImpersonationEnabled === false) return;

  await enforceMemberNickname(after, {
    beforeNickname: before?.nickname ?? null,
    rawConfig,
    modCfg,
    auditCheck: nickChanged,
  });
}

export async function handleMemberJoinNicknameGuard(member) {
  if (!member?.guild || member.user?.bot) return;
  const { rawConfig, modCfg } = await loadGuildModerationState();
  if (modCfg.antiImpersonationEnabled === false) return;

  await enforceMemberNickname(member, {
    beforeNickname: null,
    rawConfig,
    modCfg,
    auditCheck: false,
  });
}

export async function handleUserProfileNicknameGuard(client, beforeUser, afterUser) {
  if (!afterUser || afterUser.bot) return;
  if (beforeUser?.globalName === afterUser.globalName && beforeUser?.username === afterUser.username) return;

  const targetGuildId = process.env.GUILD_ID;
  const guild = (targetGuildId ? client.guilds.cache.get(targetGuildId) : null) || client.guilds.cache.first();
  if (!guild) return;

  const member = guild.members.cache.get(afterUser.id)
    || await guild.members.fetch(afterUser.id).catch(() => null);
  if (!member) return;

  const { rawConfig, modCfg } = await loadGuildModerationState();
  if (modCfg.antiImpersonationEnabled === false) return;

  await enforceMemberNickname(member, {
    beforeNickname: member.nickname,
    rawConfig,
    modCfg,
    auditCheck: false,
  });
}

export async function scanGuildMemberNicknames(guild, { apply = false, modCfg = null, rawConfig = null } = {}) {
  if (!guild) return { totalScanned: 0, matches: [], appliedCount: 0, failedCount: 0 };

  let cfgRaw = rawConfig;
  let cfgMod = modCfg;
  if (!cfgRaw || !cfgMod) {
    const loaded = await loadGuildModerationState();
    cfgRaw = loaded.rawConfig;
    cfgMod = loaded.modCfg;
  }

  const members = await guild.members.fetch().catch(() => guild.members.cache);
  const activeStaffIds = await getActiveStaffIds();
  const me = guild.members.me || await guild.members.fetchMe().catch(() => null);

  let totalScanned = 0;
  let appliedCount = 0;
  let failedCount = 0;
  const matches = [];

  for (const member of members.values()) {
    if (member.user?.bot) continue;
    totalScanned += 1;
    if (isExemptFromNicknameGuard(member, cfgRaw, cfgMod, activeStaffIds)) continue;

    const identity = inspectMemberIdentity(
      {
        nickname: member.nickname,
        globalName: member.user?.globalName,
        username: member.user?.username,
      },
      cfgMod,
    );
    if (!identity.blocked) continue;

    const canManage = Boolean(
      me?.permissions?.has?.(PermissionFlagsBits.ManageNicknames)
      && me?.roles?.highest?.comparePositionTo?.(member.roles.highest) > 0,
    );
    const fallbackNick = resolveSafeFallbackNickname(
      {
        userId: member.id,
        beforeNickname: null,
        globalName: member.user?.globalName,
        username: member.user?.username,
      },
      cfgMod,
    );

    const record = {
      userId: member.id,
      userTag: member.user?.tag || member.user?.username || member.id,
      activeField: identity.activeField,
      currentDisplayName: member.displayName,
      matchedLabel: identity.matchedLabel,
      proposedNick: fallbackNick || member.user?.globalName || member.user?.username || 'Tên gốc',
      canManage,
      applied: false,
    };

    if (apply && canManage) {
      const res = await enforceMemberNickname(member, {
        beforeNickname: null,
        rawConfig: cfgRaw,
        modCfg: cfgMod,
        auditCheck: false,
        notifyUser: cfgMod.antiImpersonationNotifyUser !== false,
      });
      if (res.acted) {
        record.applied = true;
        appliedCount += 1;
      } else {
        failedCount += 1;
      }
    }
    matches.push(record);
  }

  return { totalScanned, matches, appliedCount, failedCount };
}
