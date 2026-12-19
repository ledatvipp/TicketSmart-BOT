// ============================================================================
// Anti-Nuke Protection Service
// Phát hiện và ngăn chặn theo thời gian thực khi có Admin hoặc Bot lạ
// xóa hàng loạt kênh, xóa hàng loạt role hoặc ban/kick thành viên liên tục.
// ============================================================================

import { PermissionFlagsBits, EmbedBuilder, ChannelType } from 'discord.js';
import logger from '../bot/utils/logger.js';

// Lưu bộ đếm cửa sổ trượt trên bộ nhớ theo từng (guildId, executorId, category)
// category: 'channel_delete' | 'role_delete' | 'ban_kick'
const actionBuckets = new Map();
const incidentCooldowns = new Map();

const DANGEROUS_PERMISSION_BITS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ManageWebhooks,
];

export function resetAntiNukeState() {
  actionBuckets.clear();
  incidentCooldowns.clear();
}

/**
 * Ghi nhận 1 thao tác nhạy cảm vào cửa sổ trượt và kiểm tra xem đã chạm ngưỡng Anti-Nuke chưa.
 * Hàm thuần (pure-compatible) có thể gọi trong cả Bot và Unit Tests.
 */
export function evaluateAntiNukeActivity({
  guildId,
  executorId,
  guildOwnerId = null,
  botUserId = null,
  category, // 'channel_delete' | 'role_delete' | 'ban_kick'
  policy = {},
  now = Date.now(),
}) {
  if (!guildId || !executorId || !category) {
    return { triggered: false, reason: 'invalid_input', count: 0, threshold: 0 };
  }
  if (policy.antiNukeEnabled === false) {
    return { triggered: false, reason: 'disabled', count: 0, threshold: 0 };
  }
  if (guildOwnerId && String(executorId) === String(guildOwnerId)) {
    return { triggered: false, reason: 'guild_owner', count: 0, threshold: 0 };
  }
  if (botUserId && String(executorId) === String(botUserId)) {
    return { triggered: false, reason: 'self_bot', count: 0, threshold: 0 };
  }

  const whitelist = Array.isArray(policy.whitelistedUserIds)
    ? policy.whitelistedUserIds.map(String)
    : [];
  if (whitelist.includes(String(executorId))) {
    return { triggered: false, reason: 'whitelisted', count: 0, threshold: 0 };
  }

  const windowMs = Math.max(5, Number(policy.antiNukeWindowSeconds || 30)) * 1000;
  let threshold = 3;
  if (category === 'channel_delete') threshold = Math.max(1, Number(policy.antiNukeMaxChannelDelete || 3));
  else if (category === 'role_delete') threshold = Math.max(1, Number(policy.antiNukeMaxRoleDelete || 3));
  else if (category === 'ban_kick') threshold = Math.max(1, Number(policy.antiNukeMaxBanKick || 5));

  const key = `${guildId}:${executorId}:${category}`;
  const history = (actionBuckets.get(key) || []).filter((ts) => now - ts <= windowMs);
  history.push(now);
  actionBuckets.set(key, history);

  const triggered = history.length >= threshold;
  return {
    triggered,
    category,
    count: history.length,
    threshold,
    windowSeconds: Math.round(windowMs / 1000),
    action: policy.antiNukeAction || 'QUARANTINE',
  };
}

/**
 * Kiểm tra xem một Role có chứa quyền quản trị nguy hiểm hay không.
 */
export function hasDangerousPermissions(permissionsBitfield) {
  if (!permissionsBitfield) return false;
  try {
    const bits = BigInt(permissionsBitfield.bitfield ?? permissionsBitfield);
    return DANGEROUS_PERMISSION_BITS.some((flag) => (bits & BigInt(flag)) === BigInt(flag));
  } catch {
    return false;
  }
}

/**
 * Cách ly thủ phạm trên Discord Guild:
 * - Gỡ bỏ tất cả các Role có quyền nguy hiểm (dưới quyền cao nhất của Bot)
 * - Nếu là tài khoản Bot lạ và Bot chính chủ có quyền Kick/Ban, tiến hành kick bot phá hoại.
 */
export async function quarantineGuildOffender(guild, executorId, reason = 'Anti-Nuke: Phát hiện phá hoại máy chủ') {
  const result = {
    quarantined: false,
    removedRoleIds: [],
    removedRoleNames: [],
    kickedBot: false,
    error: null,
  };

  if (!guild || !executorId) return result;

  try {
    const member = await guild.members.fetch(String(executorId)).catch(() => null);
    if (!member) {
      result.error = 'Không tìm thấy thành viên trong Guild';
      return result;
    }

    const botMember = guild.members.me || (await guild.members.fetchMe().catch(() => null));
    const botHighestPos = botMember?.roles?.highest?.position ?? 0;

    const removableRoles = [];
    for (const role of member.roles.cache.values()) {
      if (role.id === guild.id) continue; // @everyone
      if (role.managed) continue;
      if (role.position >= botHighestPos) continue;
      if (hasDangerousPermissions(role.permissions)) {
        removableRoles.push(role);
      }
    }

    if (removableRoles.length > 0) {
      await member.roles.remove(removableRoles, reason);
      result.quarantined = true;
      result.removedRoleIds = removableRoles.map((r) => r.id);
      result.removedRoleNames = removableRoles.map((r) => r.name);
    }

    // Nếu thủ phạm là một Bot khác và có thể kick được
    if (member.user?.bot && member.kickable) {
      await member.kick(reason);
      result.quarantined = true;
      result.kickedBot = true;
    }
  } catch (error) {
    result.error = error.message;
    logger.warn(`[Anti-Nuke] Lỗi khi cách ly ${executorId}:`, error.message);
  }

  return result;
}

/**
 * Khóa khẩn cấp các kênh văn bản công khai khi chế độ QUARANTINE_AND_LOCKDOWN được kích hoạt.
 */
export async function emergencyLockdownPublicChannels(guild, reason = 'Anti-Nuke Emergency Lockdown') {
  let lockedCount = 0;
  if (!guild?.channels?.cache) return lockedCount;
  const everyoneRole = guild.roles.everyone;
  if (!everyoneRole) return lockedCount;

  const textChannels = [...guild.channels.cache.values()]
    .filter((ch) => ch.type === ChannelType.GuildText && !/^ticket-\d+/i.test(ch.name) && !/-\d{4}$/.test(ch.name))
    .slice(0, 10);

  for (const ch of textChannels) {
    try {
      await ch.permissionOverwrites.edit(
        everyoneRole,
        { SendMessages: false },
        { reason },
      );
      lockedCount += 1;
    } catch { /* ignore individual channel errors */ }
  }
  return lockedCount;
}

/**
 * Tạo Embed cảnh báo khẩn cấp gửi vào kênh Alert / Log của Discord.
 */
export function buildAntiNukeAlertEmbed({
  executorId,
  executorTag,
  category,
  count,
  threshold,
  windowSeconds,
  quarantineResult,
  pinnedBackup,
}) {
  const categoryLabels = {
    channel_delete: 'Xóa kênh hàng loạt (Mass Channel Delete)',
    role_delete: 'Xóa vai trò hàng loạt (Mass Role Delete)',
    ban_kick: 'Ban/Kick thành viên hàng loạt (Mass Ban/Kick)',
  };

  const fields = [
    { name: '👤 Thủ phạm', value: `<@${executorId}> (\`${executorTag || executorId}\`)`, inline: true },
    { name: '🚨 Hành vi', value: categoryLabels[category] || category, inline: true },
    { name: '📊 Tần suất', value: `**${count}/${threshold}** lần trong **${windowSeconds}s**`, inline: true },
    {
      name: '🛡️ Biện pháp tự động',
      value: quarantineResult?.quarantined
        ? (quarantineResult.kickedBot
          ? '✅ Đã **Kick Bot phá hoại** và gỡ các vai trò quản trị.'
          : `✅ Đã **gỡ ${quarantineResult.removedRoleNames.length} vai trò nguy hiểm**: ${quarantineResult.removedRoleNames.map((n) => `\`${n}\``).join(', ')}`)
        : `⚠️ Chưa thể gỡ tự động (${quarantineResult?.error || 'Chỉ cảnh báo hoặc Role cao hơn Bot'})`,
      inline: false,
    },
  ];

  if (pinnedBackup) {
    fields.push({
      name: '💾 Bản sao lưu an toàn đã ghim',
      value: `Đã tự động khóa bảo vệ bản sao lưu **${pinnedBackup.name}** (\`${pinnedBackup.id}\`).\nDùng lệnh \`/backup restore id:${pinnedBackup.id}\` hoặc mở **Web Dashboard → Sao lưu & Khôi phục** để khôi phục ngay!`,
      inline: false,
    });
  }

  return new EmbedBuilder()
    .setColor(0xE74C3C)
    .setTitle('🚨 CẢNH BÁO ANTI-NUKE: PHÁT HIỆN HÀNH VI PHÁ HOẠI GUILD!')
    .setDescription('Hệ thống phòng vệ **Anti-Nuke** vừa phát hiện chuỗi thao tác xóa/phá hoại bất thường vượt ngưỡng an toàn.')
    .addFields(fields)
    .setTimestamp();
}

export function shouldReportIncident(guildId, executorId, category, now = Date.now()) {
  const key = `${guildId}:${executorId}:${category}`;
  const expiresAt = incidentCooldowns.get(key) || 0;
  if (expiresAt > now) return false;
  incidentCooldowns.set(key, now + 30_000);
  return true;
}
