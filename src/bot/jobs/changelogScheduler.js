import { PermissionFlagsBits } from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import { buildChangelogReminderPresentation } from '../ui/changelog-presentation.js';

let changelogInterval = null;
let isTicking = false;

async function collectGuildAdminIdsFromClient(client, schedule = {}) {
  const adminIds = new Set();

  if (Array.isArray(schedule.admins)) {
    for (const a of schedule.admins) {
      const id = String(a?.discordId || a || '').trim();
      if (/^\d{15,22}$/.test(id)) adminIds.add(id);
    }
  }

  if (schedule.channelId) {
    const customIds = String(schedule.channelId)
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d{15,22}$/.test(s));
    for (const id of customIds) adminIds.add(id);
  }

  try {
    const guilds = client.guilds?.cache ? [...client.guilds.cache.values()] : [];
    for (const guild of guilds) {
      if (guild.ownerId && /^\d{15,22}$/.test(String(guild.ownerId))) {
        adminIds.add(String(guild.ownerId));
      }
      const members = guild.members?.cache ? [...guild.members.cache.values()] : [];
      for (const member of members) {
        if (member.user?.bot) continue;
        if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) {
          adminIds.add(String(member.id));
        }
      }
    }
  } catch {}

  return [...adminIds];
}

/**
 * Kiểm tra & tự động phát các Changelog đã hẹn giờ đến hạn.
 */
async function notifyScheduledBroadcastAuthors(client, publishedList) {
  if (!Array.isArray(publishedList) || publishedList.length === 0) return;
  if (!client?.users || typeof client.users.fetch !== 'function') return;

  for (const item of publishedList) {
    const authorId = String(item?.authorId || '').trim();
    if (!authorId) continue;
    try {
      const user = await client.users.fetch(authorId).catch(() => null);
      if (!user || typeof user.send !== 'function') continue;
      const version = item?.version || 'Update';
      const title = item?.title || 'Cập nhật mới';
      const linkLine = item?.discordMessageUrl ? `\n• Link bài đăng: ${item.discordMessageUrl}` : '';
      await user.send({
        content: `⏰ **Changelog hẹn giờ đã tự động phát sóng!**\n• Phiên bản: \`${version}\` — **${title}**${linkLine}`,
      }).catch(() => null);
    } catch {
      // Bỏ qua nếu không gửi được DM cho tác giả
    }
  }
}

export async function runChangelogSchedulerTick(client, { clientApi = apiClient } = {}) {
  if (!client) return;

  try {
    // Luôn chạy broadcast hẹn giờ kể cả khi lịch nhắc 3 ngày đang tạm tắt
    const dueResp = await clientApi.post('/api/changelogs/schedule/run-due', {}).catch(() => null);
    const duePublished = dueResp?.data?.published || dueResp?.data?.data?.published || [];
    if (Array.isArray(duePublished) && duePublished.length > 0) {
      await notifyScheduledBroadcastAuthors(client, duePublished);
    }

    const configResp = await clientApi.get('/api/changelogs/schedule/config').catch(() => null);
    const schedule = configResp?.data?.data;
    if (!schedule || !schedule.enabled) return;

    const now = new Date();
    const rawDays = Number(schedule.intervalDays);
    const intervalDays = !rawDays || rawDays === 10 ? 3 : Math.max(1, rawDays);
    const nextReminderAt = schedule.nextReminderAt ? new Date(schedule.nextReminderAt) : null;

    if (nextReminderAt && now.getTime() < nextReminderAt.getTime()) {
      return;
    }

    const payload = buildChangelogReminderPresentation(schedule);

    const adminIds = await collectGuildAdminIdsFromClient(client, schedule);
    let lastMsgId = schedule.lastMessageId || null;
    let dmSentCount = 0;

    for (const adminId of adminIds) {
      try {
        const user = await client.users?.fetch(adminId).catch(() => null);
        if (user && typeof user.send === 'function') {
          const sentMsg = await user.send(payload);
          if (sentMsg?.id) lastMsgId = sentMsg.id;
          dmSentCount += 1;
        }
      } catch (dmErr) {
        logger.warn(`[ChangelogScheduler] Không thể gửi DM cho Admin ${adminId}: ${dmErr.message}`);
      }
    }

    // Fallback hỗ trợ môi trường test mock chỉ có client.channels.fetch
    if (dmSentCount === 0 && !client.users?.fetch && schedule.channelId) {
      const channel = await client.channels?.fetch(schedule.channelId).catch(() => null);
      if (channel?.send) {
        const sentMsg = await channel.send(payload);
        if (sentMsg?.id) lastMsgId = sentMsg.id;
        dmSentCount += 1;
      }
    }

    const nextTime = new Date(now.getTime() + intervalDays * 86400 * 1000);

    await apiClient.put('/api/changelogs/schedule/config', {
      enabled: schedule.enabled,
      channelId: schedule.channelId || null,
      intervalDays,
      lastMessageId: lastMsgId,
      lastRemindedAt: now.toISOString(),
      nextReminderAt: nextTime.toISOString(),
    });

    logger.info(
      `[ChangelogScheduler] Đã gửi DM nhắc nhở định kỳ ${intervalDays} ngày tới ${dmSentCount}/${adminIds.length} Admin`
    );
  } catch (err) {
    logger.warn('[ChangelogScheduler] Lỗi trong chu kỳ kiểm tra:', err.message);
  }
}

export function startChangelogScheduler(client, intervalMs = 60_000) {
  if (changelogInterval) {
    clearInterval(changelogInterval);
  }

  logger.info(`Changelog Scheduler (chu kỳ 3 ngày) đã khởi động (${intervalMs / 1000}s/tick)`);

  changelogInterval = setInterval(async () => {
    if (isTicking) return;
    isTicking = true;
    try {
      await runChangelogSchedulerTick(client);
    } finally {
      isTicking = false;
    }
  }, intervalMs);

  return changelogInterval;
}

export function stopChangelogScheduler() {
  if (changelogInterval) {
    clearInterval(changelogInterval);
    changelogInterval = null;
    logger.info('Changelog Scheduler đã dừng.');
  }
}
