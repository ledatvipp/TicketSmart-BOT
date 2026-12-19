// Scheduler: chạy mỗi 60s
// - API performs atomic state transitions and leases durable outbox deliveries.
// - Bot executes Discord side effects and ACK/NACKs each delivery for retry.
import { EmbedBuilder } from 'discord.js';
import { getConfig } from '../utils/api.js';
import logger from '../utils/logger.js';
import axios from 'axios';
import { executeAdminReply } from './admin-reply.js';

const API_URL = process.env.API_URL || `http://localhost:${process.env.PORT || 3001}`;
const SECRET = process.env.BOT_API_SECRET;
const HEADERS = SECRET ? { 'X-Bot-Secret': SECRET } : {};

let timer = null;
let initialTimer = null;
let running = false;

async function acknowledge(action, success, error = null, result = {}) {
  if (!action?.deliveryId) throw new Error('Auto-action thiếu deliveryId');
  await axios.post(`${API_URL}/api/auto-actions/${encodeURIComponent(action.deliveryId)}/ack`, {
    success,
    attempt: Number(action.attempt),
    ...result,
    ...(success ? {} : { error: String(error?.message || error || 'Discord action failed').slice(0, 1_000) }),
  }, { headers: HEADERS, timeout: 10_000 });
}

async function tick(client) {
  if (running) return;
  running = true;
  try {
    const config = await getConfig().catch(() => null);
    const cfg = config?.data || config || {};

    const { data } = await axios.post(`${API_URL}/api/auto-actions/run`, {}, {
      headers: HEADERS,
      timeout: 20_000,
    });

    const actions = data?.data?.actions;
    if (data?.success !== true || !Array.isArray(actions)) {
      throw new Error('API auto-actions trả về dữ liệu không hợp lệ');
    }

    if (actions.length) logger.info(`[AutoActions] nhận ${actions.length} durable action(s)`);
    for (const action of actions) {
      try {
        const result = await executeAction(client, action, cfg);
        await acknowledge(action, true, null, result || {});
      } catch (error) {
        logger.warn(`[AutoActions] delivery ${action.deliveryId || '?'} lỗi:`, error.message);
        try {
          await acknowledge(action, false, error);
        } catch (ackError) {
          // Không ACK được: lease sẽ hết hạn và delivery được cấp lại ở tick sau.
          logger.warn(`[AutoActions] không thể NACK delivery ${action.deliveryId || '?'}:`, ackError.message);
        }
      }
    }
  } catch (err) {
    logger.warn('[AutoActions] tick lỗi:', err.message);
  } finally {
    running = false;
  }
}

function roleMentionPayload(action, cfg) {
  const raw = action.allowedStaffRoles
    ? String(action.allowedStaffRoles).split(',')
    : (cfg.staffRoleId ? [String(cfg.staffRoleId)] : []);
  const roleIds = [...new Set(raw.map((id) => id.trim()).filter((id) => /^\d{15,22}$/.test(id)))].slice(0, 10);
  return {
    content: roleIds.map((id) => `<@&${id}>`).join(' '),
    allowedMentions: { parse: [], roles: roleIds },
  };
}

async function resolveChannel(client, channelId, { allowMissing = false } = {}) {
  const cached = client.channels?.cache?.get?.(String(channelId));
  if (cached) return cached;
  const fetched = await client.channels?.fetch?.(String(channelId)).catch(() => null);
  if (!fetched && allowMissing) return null;
  if (!fetched) throw new Error(`Không tìm thấy Discord channel ${channelId}`);
  return fetched;
}

// Auto Cleanup: chỉ xóa khi ticket vẫn "closed". Lỗi mạng/API được ném ra để delivery retry,
// không bao giờ xóa mù; ticket không tồn tại hoặc đã mở lại → giữ nguyên kênh.
async function isTicketChannelClosed(channelId) {
  try {
    const { data } = await axios.get(`${API_URL}/api/tickets/by-channel/${encodeURIComponent(channelId)}`, { headers: HEADERS, timeout: 10_000 });
    return data?.data?.status === 'closed';
  } catch (error) {
    if (error.response?.status === 404) return false;
    throw error;
  }
}

async function alreadyDelivered(channel, deliveryId) {
  if (!deliveryId || !channel?.messages?.fetch) return false;
  const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!messages) return false;
  const marker = `delivery ${deliveryId}`;
  return messages.some((message) => (message.embeds || []).some((embed) => String(embed.footer?.text || '').includes(marker)));
}

/**
 * Kiểm tra trực tiếp trên kênh Discord xem đã có Admin/Staff nào phản hồi trong kênh Ticket chưa.
 * Nếu đã có người phản hồi (author.id !== creatorId hoặc có quyền quản trị/staff & không phải bot),
 * đồng bộ ngay về API, dọn cảnh báo SLA thừa và chặn hoàn toàn cảnh báo SLA giả.
 */
async function hasLiveAdminReplyInChannel(channel, channelId) {
  if (!channel?.messages?.fetch) return false;
  try {
    const [ticketResp, messages] = await Promise.all([
      axios.get(`${API_URL}/api/tickets/by-channel/${encodeURIComponent(channelId)}`, { headers: HEADERS, timeout: 8_000 }).catch(() => null),
      channel.messages.fetch({ limit: 50 }).catch(() => null),
    ]);
    const ticket = ticketResp?.data?.data;
    if (!messages) return Boolean(ticket?.firstResponseAt || ticket?.lastStaffMessageAt || ticket?.claimerId);

    const creatorId = ticket?.creatorId || null;
    const staffMessages = [...messages.values()]
      .filter((m) => {
        if (m.author?.bot || m.webhookId || m.system || !m.author?.id) return false;
        if (creatorId && m.author.id !== creatorId) return true;
        const member = m.member || channel.guild?.members?.cache?.get?.(m.author.id);
        if (member?.permissions?.has?.(['Administrator', 'ManageGuild', 'ManageChannels', 'ManageMessages', 'ModerateMembers'], false)) {
          return true;
        }
        return false;
      })
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

    if (staffMessages.length > 0 || ticket?.firstResponseAt || ticket?.lastStaffMessageAt || ticket?.claimerId) {
      if (staffMessages.length > 0 && !ticket?.firstResponseAt) {
        const firstReply = staffMessages[0];
        await axios.post(`${API_URL}/api/messages`, {
          channelId: String(channelId),
          messages: [{
            discordMessageId: firstReply.id,
            authorId: firstReply.author.id,
            authorName: firstReply.author.displayName || firstReply.author.username || 'Staff',
            authorAvatar: firstReply.author.displayAvatarURL?.() || null,
            isBot: false,
            isStaff: true,
            content: firstReply.content || '',
            attachments: [],
            timestamp: firstReply.createdAt,
          }],
        }, { headers: HEADERS, timeout: 8_000 }).catch(() => {});
      }

      // Tự động dọn các tin nhắn cảnh báo SLA / Auto-Escalated thừa nếu trước đó đã lỡ gửi vào kênh
      for (const msg of messages.values()) {
        if (!msg.author?.bot) continue;
        const isSlaOrEscalateAlert = (msg.embeds || []).some((emb) => {
          const title = String(emb.title || '');
          return title.includes('Vi Phạm SLA') || title.includes('Auto-Escalated');
        });
        if (isSlaOrEscalateAlert) {
          await msg.delete().catch(() => {});
        }
      }

      logger.info(`[AutoActions] Đã xác nhận Admin/Staff phản hồi trong #${channel.name}, bỏ qua cảnh báo SLA/Escalate.`);
      return true;
    }
  } catch {}
  return false;
}

async function executeAction(client, action, cfg) {
  if (action.kind === 'admin-ticket-reply') return executeAdminReply(client, action);
  if (action.kind === 'delete-channel') {
    const channel = await resolveChannel(client, action.channelId, { allowMissing: true });
    // Missing is success: channel deletion is idempotent and the desired final
    // state has already been reached, possibly by an earlier ACK-lost attempt.
    if (!channel) return;
    if (action.requireClosedTicket && !(await isTicketChannelClosed(action.channelId))) return;
    if (typeof channel.delete !== 'function') throw new Error('Discord channel không hỗ trợ delete');
    await channel.delete(action.reason || 'Auto-close inactive');
    return;
  }

  const channel = await resolveChannel(client, action.channelId);
  if (typeof channel.send !== 'function') throw new Error('Discord channel không hỗ trợ gửi message');
  // If Discord accepted the message but the previous ACK was lost, do not send
  // the same durable delivery twice. The footer marker is stable per outbox row.
  if (await alreadyDelivered(channel, action.deliveryId)) return;

  if (action.kind === 'auto-close') {
    const embed = new EmbedBuilder()
      .setColor(0xE74C3C)
      .setTitle('🔒 Tự Động Đóng Ticket')
      .setDescription(`Ticket này đã tự động đóng do không có hoạt động mới trong vòng **${action.inactiveHours} giờ**.`)
      .setFooter({ text: `Hệ thống tự động dọn dẹp • delivery ${action.deliveryId}` })
      .setTimestamp();
    await channel.send({ embeds: [embed] });
    return;
  }

  if (action.kind === 'auto-escalate') {
    if (await hasLiveAdminReplyInChannel(channel, action.channelId)) return;
    const embed = new EmbedBuilder()
      .setColor(0xE67E22)
      .setTitle('🚨 Cảnh Báo Khẩn Cấp — Auto-Escalated')
      .setDescription(`Ticket chưa được tiếp nhận (claimed) sau **${action.waitMinutes} phút** kể từ lúc mở.\nĐộ ưu tiên của ticket đã được tự động nâng cấp lên **Urgent (Khẩn cấp)**.`)
      .setFooter({ text: `delivery ${action.deliveryId}` })
      .setTimestamp();
    const mention = roleMentionPayload(action, cfg);
    await channel.send({ ...mention, embeds: [embed] });
    return;
  }

  if (action.kind === 'sla-breach') {
    const isResolution = action.breachType === 'resolution';
    if (await hasLiveAdminReplyInChannel(channel, action.channelId)) return;
    const embed = new EmbedBuilder()
      .setColor(isResolution ? 0xED4245 : 0xF1C40F)
      .setTitle(isResolution ? '🚨 Vi Phạm SLA Giải Quyết (Resolution Breached)' : '⚠️ Cảnh Báo Vi Phạm SLA Phản Hồi (First Response Breached)')
      .setDescription(isResolution
        ? `Ticket này đã vượt quá thời hạn giải quyết mục tiêu (SLA Resolution Target).\n\n• Thời gian giải quyết mục tiêu: **${action.targetMinutes} phút**\n• Thời gian đã trôi qua: **${action.elapsedMinutes} phút**\n• Độ ưu tiên: Đã tự động leo thang lên **Khẩn cấp (Urgent)**.`
        : `Ticket này đã vượt quá thời gian phản hồi mục tiêu (SLA First Response Target).\n\n• Thời gian phản hồi mục tiêu: **${action.targetMinutes} phút**\n• Thời gian đã trôi qua: **${action.elapsedMinutes} phút**\n• Độ ưu tiên: Đã tự động leo thang lên **Khẩn cấp (Urgent)**.`
      )
      .setFooter({ text: `delivery ${action.deliveryId}` })
      .setTimestamp();
    const mention = roleMentionPayload(action, cfg);
    await channel.send({ ...mention, embeds: [embed] });
    return;
  }

  throw new Error(`Auto-action kind không được hỗ trợ: ${action.kind}`);
}

export function startScheduler(client, intervalMs = 60_000) {
  stopScheduler();
  timer = setInterval(() => tick(client), intervalMs);
  logger.info(`✅ Auto-actions scheduler started (every ${intervalMs}ms)`);
  initialTimer = setTimeout(() => {
    initialTimer = null;
    tick(client);
  }, 10_000);
}

export function stopScheduler() {
  if (timer) { clearInterval(timer); timer = null; }
  if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
}
