// Kết thúc vòng đời kênh ticket sau khi đóng: xóa ngay (mặc định) hoặc giữ lại N giờ rồi để
// Auto Cleanup (API + outbox) xóa. Dùng chung cho nút "Đóng" và lệnh /ticket close.
import { EmbedBuilder } from 'discord.js';
import { getAllClusters, getAllOptions } from '../utils/api.js';
import { isConfiguredTicketCategory } from '../utils/ticketCategories.js';
import { normalizeRetentionHours } from '../../services/closedTicketCleanup.js';
import logger from '../utils/logger.js';

const DELETE_DELAY_MS = 5_000;

export function formatRetention(hours) {
  return hours >= 24 && hours % 24 === 0 ? `${hours / 24} ngày` : `${hours} giờ`;
}

/** Câu thông báo trong embed "Đang đóng ticket" khớp với hành vi thực tế. */
export function closingNotice(cfg) {
  const hours = normalizeRetentionHours(cfg?.closedTicketRetentionHours);
  return hours > 0
    ? `Channel được lưu trữ **${formatRetention(hours)}** rồi tự động xóa.`
    : 'Channel sẽ xóa sau **5 giây**.';
}

async function deleteEmptyCategory(category, channelId, ticket) {
  if (!category) return;
  const [options, clusters] = await Promise.all([getAllOptions().catch(() => []), getAllClusters().catch(() => [])]);
  // Category do người dùng tự cấu hình (discordCategoryId) không bao giờ bị tự xóa.
  if (isConfiguredTicketCategory(category.id, { options: [ticket.option, ...options], clusters })) return;
  const remaining = category.children.cache.filter((child) => child.id !== channelId);
  if (remaining.size > 0) return;
  try {
    await category.delete(`Category trống sau khi đóng ticket #${ticket.ticketNum}`);
    logger.info(`Đã xóa category trống: "${category.name}"`);
  } catch (error) {
    logger.warn(`Lỗi xóa category "${category.name}":`, error.message);
  }
}

async function archiveChannel(channel, ticket, hours) {
  // Khóa quyền gửi của người tạo (staff vẫn xem lại được); lỗi quyền không chặn việc đóng.
  if (ticket.creatorId) {
    await channel.permissionOverwrites?.edit?.(ticket.creatorId, {
      SendMessages: false, AddReactions: false, AttachFiles: false,
    }, { reason: `Ticket #${ticket.ticketNum} đã đóng (lưu trữ)` }).catch((error) => {
      logger.warn(`Không khóa được kênh lưu trữ #${ticket.ticketNum}:`, error.message);
    });
  }
  const embed = new EmbedBuilder()
    .setColor(0x95A5A6)
    .setTitle('📦 Kênh lưu trữ')
    .setDescription(`Ticket đã đóng. Kênh được giữ **${formatRetention(hours)}** để xem lại rồi sẽ tự động xóa.`)
    .setTimestamp();
  await channel.send({ embeds: [embed] }).catch(() => {});
}

/**
 * @param {object} p
 * @param {import('discord.js').TextChannel} p.channel
 * @param {object} p.ticket   ticket (có option, ticketNum, creatorId)
 * @param {object} p.cfg      GuildConfig từ API
 * @param {string} p.reason   lý do ghi vào audit log của Discord
 * @returns {Promise<'archived'|'scheduled-delete'>}
 */
export async function finalizeClosedTicketChannel({ channel, ticket, cfg, reason }) {
  const hours = normalizeRetentionHours(cfg?.closedTicketRetentionHours);
  if (hours > 0) {
    await archiveChannel(channel, ticket, hours);
    return 'archived';
  }

  // Snapshot category trước khi xóa channel (channel.parent biến mất sau khi xóa).
  const parentCategory = channel.parent;
  setTimeout(async () => {
    try {
      await channel.delete(reason);
    } catch (error) {
      logger.error('Lỗi xóa channel:', error.message);
      return;
    }
    await deleteEmptyCategory(parentCategory, channel.id, ticket);
  }, DELETE_DELAY_MS);
  return 'scheduled-delete';
}
