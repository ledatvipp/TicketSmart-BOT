import { AuditLogEvent } from 'discord.js';
import { recordNativeEvent } from '../handlers/moderation-native.js';
import apiClient, { getConfig } from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  evaluateAntiNukeActivity,
  quarantineGuildOffender,
  emergencyLockdownPublicChannels,
  buildAntiNukeAlertEmbed,
  shouldReportIncident,
} from '../../services/antiNukeService.js';

export const name = 'guildAuditLogEntryCreate';
export const once = false;

const tracked = new Map([
  [AuditLogEvent.MemberKick, 'kick'],
  [AuditLogEvent.MemberBanAdd, 'ban'],
  [AuditLogEvent.MemberBanRemove, 'unban'],
  [AuditLogEvent.MemberUpdate, 'member-update'],
  [AuditLogEvent.MessageDelete, 'message-delete-audit'],
  [AuditLogEvent.MessageBulkDelete, 'bulk-delete-audit'],
]);

const antiNukeActionMap = new Map([
  [AuditLogEvent.ChannelDelete, 'channel_delete'],
  [AuditLogEvent.RoleDelete, 'role_delete'],
  [AuditLogEvent.MemberBanAdd, 'ban_kick'],
  [AuditLogEvent.MemberKick, 'ban_kick'],
]);

let policyCache = null;
let policyFetchedAt = 0;
const POLICY_TTL_MS = 30_000;

async function getAntiNukePolicy() {
  const now = Date.now();
  if (policyCache && now - policyFetchedAt < POLICY_TTL_MS) return policyCache;
  try {
    const res = await apiClient.get('/api/backups/policy');
    policyCache = res.data?.data || null;
    policyFetchedAt = now;
    return policyCache;
  } catch {
    return policyCache || {
      antiNukeEnabled: true,
      antiNukeMaxChannelDelete: 3,
      antiNukeMaxRoleDelete: 3,
      antiNukeMaxBanKick: 5,
      antiNukeWindowSeconds: 30,
      antiNukeAction: 'QUARANTINE',
      whitelistedUserIds: [],
    };
  }
}

export function clearAntiNukePolicyCache() {
  policyCache = null;
  policyFetchedAt = 0;
}

async function inspectAuditLogForAntiNuke(entry, guild) {
  const category = antiNukeActionMap.get(entry.action);
  if (!category || !entry.executorId || !guild) return;

  const policy = await getAntiNukePolicy();
  const evaluation = evaluateAntiNukeActivity({
    guildId: guild.id,
    executorId: entry.executorId,
    guildOwnerId: guild.ownerId,
    botUserId: guild.client?.user?.id,
    category,
    policy,
  });

  if (!evaluation.triggered) return;
  if (!shouldReportIncident(guild.id, entry.executorId, category)) return;

  const executorTag = entry.executor?.tag || entry.executor?.username || entry.executorId;
  logger.warn(`[ANTI-NUKE] Phát hiện hành vi ${category} vượt ngưỡng (${evaluation.count}/${evaluation.threshold}) từ ${executorTag} (${entry.executorId})!`);

  let quarantineResult = { quarantined: false, removedRoleNames: [], error: 'Chế độ chỉ cảnh báo' };
  if (evaluation.action === 'QUARANTINE' || evaluation.action === 'QUARANTINE_AND_LOCKDOWN') {
    quarantineResult = await quarantineGuildOffender(
      guild,
      entry.executorId,
      `Anti-Nuke: Thực hiện ${category} ${evaluation.count} lần trong ${evaluation.windowSeconds}s`,
    );
  }

  if (evaluation.action === 'QUARANTINE_AND_LOCKDOWN') {
    await emergencyLockdownPublicChannels(
      guild,
      `Anti-Nuke Lockdown: Chặn phá hoại từ ${executorTag}`,
    ).catch(() => {});
  }

  let pinnedBackup = null;
  try {
    const incRes = await apiClient.post('/api/backups/anti-nuke/incident', {
      guildId: guild.id,
      executorId: entry.executorId,
      executorTag,
      category,
      count: evaluation.count,
      threshold: evaluation.threshold,
      quarantined: quarantineResult.quarantined,
    });
    pinnedBackup = incRes.data?.data?.pinnedBackup || null;
  } catch (err) {
    logger.warn('[ANTI-NUKE] Không thể gửi báo cáo sự cố tới API:', err.message);
  }

  // Gửi Embed cảnh báo khẩn cấp tới kênh Alert hoặc kênh Log
  try {
    const cfgResp = await getConfig().catch(() => null);
    const cfg = cfgResp?.data || cfgResp || {};
    const targetChannelId = policy?.alertChannelId || cfg?.logChannelId;
    if (targetChannelId) {
      const channel = guild.channels.cache.get(targetChannelId)
        || (await guild.channels.fetch(targetChannelId).catch(() => null));
      if (channel?.isTextBased?.()) {
        const embed = buildAntiNukeAlertEmbed({
          executorId: entry.executorId,
          executorTag,
          category,
          count: evaluation.count,
          threshold: evaluation.threshold,
          windowSeconds: evaluation.windowSeconds,
          quarantineResult,
          pinnedBackup,
        });
        await channel.send({ embeds: [embed] });
      }
    }
  } catch (err) {
    logger.warn('[ANTI-NUKE] Không gửi được thông báo vào kênh Discord:', err.message);
  }
}

export async function execute(entry, guild) {
  await inspectAuditLogForAntiNuke(entry, guild).catch((err) => {
    logger.warn('[ANTI-NUKE] Lỗi kiểm tra AuditLog:', err.message);
  });

  if (!tracked.has(entry.action)) return;
  const userId = entry.targetId || entry.executorId;
  if (!userId) return;
  await recordNativeEvent(guild, {
    eventId: `audit:${entry.id}`,
    category: tracked.get(entry.action),
    userId,
    actorId: entry.executorId,
    channelId: entry.extra?.channel?.id,
    reason: entry.reason || tracked.get(entry.action),
  });
}
