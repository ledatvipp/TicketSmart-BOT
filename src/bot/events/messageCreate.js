// ========================
// Event: messageCreate
// 1. Realtime log mọi tin nhắn trong ticket channel vào DB
// 2. Auto-xóa tin nhắn trong setup channel
// ========================

import { getConfig, appendMessage } from '../utils/api.js';
import { lookupTicket } from '../utils/ticketCache.js';
import logger from '../utils/logger.js';
import { queueAiSupportMessage } from '../handlers/ai-support-handler.js';
import { observeModerationMessage } from '../../moderation/observer.js';
import { handleChatWatchdog } from '../handlers/chatWatchdogHandler.js';
import { handleTicketSmartMessage } from '../handlers/ticketSmartHandler.js';
import { handleServerIpMessage } from '../handlers/serverIpHandler.js';
import { PermissionFlagsBits } from 'discord.js';
import { awardChatMessage } from '../../services/chatLevelService.js';
import * as levelCommand from '../commands/level.js';
import * as rankCommand from '../commands/rank.js';
import * as leaderboardCommand from '../commands/leaderboard.js';
import { levelUpCardMeta, levelUpEmbed, sendLevelPayload, withRankCard } from '../ui/level-presentation.js';
import { claimChatGameAnswer } from '../../services/chatGameService.js';

function collectMessageMedia(message) {
  const attachments = [...message.attachments.values()].map((a) => ({
    kind: 'attachment',
    url: a.url,
    name: a.name,
    contentType: a.contentType,
  }));

  const embeds = message.embeds
    .map((e, index) => ({
      kind: 'embed',
      title: e.title || '',
      description: e.description || '',
      url: e.url || '',
      color: e.color || null,
      image: e.image?.url || '',
      thumbnail: e.thumbnail?.url || '',
      author: e.author?.name || '',
      provider: e.provider?.name || '',
      footer: e.footer?.text || '',
      index,
    }))
    .filter((e) => e.title || e.description || e.image || e.thumbnail || e.url);

  return [...attachments, ...embeds];
}

export const name = 'messageCreate';
export const once = false;

async function handleLevelPrefixCommand(message) {
  const [name, arg1, arg2] = String(message.content || '').trim().slice(1).split(/\s+/, 3);
  if (name === 'level') { await levelCommand.executePrefix(message); return true; }
  if (name === 'rank') { await rankCommand.executePrefix(message); return true; }
  if (name === 'leaderboard') {
    const parsed = Number.parseInt(arg1, 10);
    const period = [arg1, arg2].some((v) => /^(week|tuan|tuần)$/i.test(String(v || ''))) ? 'week' : 'all';
    await leaderboardCommand.executePrefix(message, Number.isFinite(parsed) ? parsed : 10, period);
    return true;
  }
  return false;
}

async function syncHighestLevelRole(message, config, profile) {
  const member = message.member;
  if (!member?.roles?.cache) return;
  const roles = [...(config.levelRoles || [])].sort((a, b) => a.minLevel - b.minLevel);
  const eligible = roles.filter((row) => row.minLevel <= profile.level);
  const highest = eligible.at(-1) || null;
  const managedRoleIds = [...new Set(roles.map((row) => row.roleId))];
  try {
    if (highest && !member.roles.cache.has(highest.roleId)) await member.roles.add(highest.roleId, 'Chat level role sync');
    const stale = managedRoleIds.filter((roleId) => roleId !== highest?.roleId && member.roles.cache.has(roleId));
    if (stale.length) await member.roles.remove(stale, 'Chat level role sync');
  } catch (error) {
    // XP is already committed; Discord hierarchy/permission failures must not roll it back.
    logger.warn(`Không thể đồng bộ level role cho ${message.author.id}: ${error.message}`);
  }
}

const LEVEL_UP_AUTO_DELETE_MS = 32_000; // Tự động thu hồi thông báo Level Up sau 32s (30–35s) để gọn kênh chat

async function announceLevelUp(message, config, result) {
  if (!config.announcementEnabled || !result.crossedLevels.length) return;
  const channelId = config.announcementChannelId || message.channelId;
  try {
    const channel = message.guild.channels.cache.get(channelId) || await message.guild.channels.fetch(channelId);
    if (!channel?.isTextBased?.()) return;
    const permissions = message.guild.members?.me ? channel.permissionsFor?.(message.guild.members.me) : null;
    const imageEnabled = config.imageEnabled !== false && (!permissions || permissions.has(PermissionFlagsBits.AttachFiles));
    const embed = levelUpEmbed(message.author, result, config);
    const payload = await withRankCard(embed, message.author, result.profile, {
      config: { ...config, imageEnabled }, guildName: message.guild.name, levelUp: true, levelUpMeta: levelUpCardMeta(result),
    });
    const sentMsg = await sendLevelPayload((body) => channel.send(body), payload);
    const isDedicatedAnnounceChannel = Boolean(config.announcementChannelId && channelId === config.announcementChannelId);
    if (!isDedicatedAnnounceChannel && sentMsg && typeof sentMsg.delete === 'function') {
      const timer = setTimeout(() => {
        sentMsg.delete().catch(() => {});
      }, LEVEL_UP_AUTO_DELETE_MS);
      if (typeof timer.unref === 'function') timer.unref();
    }
  } catch (error) {
    logger.warn(`Không thể gửi thông báo level-up: ${error.message}`);
  }
}

const MAX_XP_COOLDOWN_CACHE = 2000;
const userXpCooldownMap = new Map(); // key: `${guildId}:${userId}` -> nextEligibleAtMs

function isUserOnFastXpCooldown(guildId, userId, nowMs) {
  const key = `${guildId}:${userId}`;
  const until = userXpCooldownMap.get(key);
  if (until && until > nowMs) return true;
  if (until) userXpCooldownMap.delete(key);
  return false;
}

function setUserFastXpCooldown(guildId, userId, cooldownSeconds, nowMs) {
  if (!cooldownSeconds || cooldownSeconds <= 0) return;
  const key = `${guildId}:${userId}`;
  userXpCooldownMap.delete(key);
  userXpCooldownMap.set(key, nowMs + cooldownSeconds * 1000);
  while (userXpCooldownMap.size > MAX_XP_COOLDOWN_CACHE) {
    userXpCooldownMap.delete(userXpCooldownMap.keys().next().value);
  }
}

export async function processChatLevelMessage(message, config, {
  award = awardChatMessage, syncRoles = syncHighestLevelRole, announce = announceLevelUp,
} = {}) {
  if (message.author?.bot || !config?.enabled) return;
  const isDefaultRuntime = award === awardChatMessage && process.env.NODE_ENV !== 'test';
  const nowMs = Date.now();
  if (isDefaultRuntime) {
    const rawContent = String(message.content || '').trim();
    if (!rawContent || rawContent.startsWith('!')) return;
    if (Array.isArray(config.allowedChannelIds) && config.allowedChannelIds.length > 0 && !config.allowedChannelIds.includes(String(message.channelId))) {
      return;
    }
    if (rawContent.length < (Number(config.minContentLength) || 10)) return;
    if (isUserOnFastXpCooldown(message.guild.id, message.author.id, nowMs)) return;
  }
  try {
    const result = await award({
      guildId: message.guild.id, userId: message.author.id, messageId: message.id,
      channelId: message.channelId, content: message.content,
      memberRoleIds: [...(message.member?.roles?.cache?.keys?.() || [])],
      isReply: Boolean(message.reference?.messageId),
      config,
    });
    if (isDefaultRuntime && (result?.awarded || result?.reason === 'cooldown')) {
      setUserFastXpCooldown(message.guild.id, message.author.id, Number(config.cooldownSeconds) || 60, nowMs);
    }
    if (result.awarded && result.crossedLevels.length) {
      // Discord side effects happen only after the durable XP/reward transaction.
      // One side-effect failure must not suppress the other or ticket logging.
      await Promise.allSettled([
        Promise.resolve().then(() => syncRoles(message, config, result.profile)),
        Promise.resolve().then(() => announce(message, config, result)),
      ]);
    }
  } catch (error) {
    logger.warn('Level Chat tạm lỗi; vẫn tiếp tục xử lý ticket:', error?.message || 'Unknown error');
  }
}

async function processChatGameAnswer(message, config) {
  if (message.author?.bot || !config?.chatGames?.enabled) return null;
  if (process.env.GUILD_ID && message.guild?.id !== process.env.GUILD_ID) return null;
  const text = String(message.content || '').trim();
  if (!text || text.length > 64 || text.startsWith('!')) return null;
  const configuredChannelId = config.chatGames.channelId;
  const isAllowedChannel = configuredChannelId
    ? message.channelId === configuredChannelId
    : message.channel?.name === config.chatGames.fallbackChannelName;
  if (!isAllowedChannel) return null;
  try {
    const result = await claimChatGameAnswer({
      guildId: message.guild.id,
      channelId: message.channelId,
      userId: message.author.id,
      messageId: message.id,
      content: message.content,
      messageCreatedAt: message.createdAt,
      memberRoleIds: [...(message.member?.roles?.cache?.keys?.() || [])],
      config,
    });
    if (result?.won && result.reward?.crossedLevels?.length) {
      await Promise.allSettled([
        syncHighestLevelRole(message, config, result.reward.profile),
        announceLevelUp(message, config, result.reward),
      ]);
    }
    return result;
  } catch (error) {
    logger.warn('ChatGames answer tạm lỗi:', error.message);
    return null;
  }
}

export async function execute(message) {
  // Bỏ qua DM & tin nhắn hệ thống
  if (!message.guild || message.system) return;

  const isTicketChannelName = Boolean(message.channel?.name && /-\d{4}$/.test(message.channel.name));

  // Fast-path: Tin nhắn từ Bot hoặc Webhook không bao giờ cần chạy Watchdog, AI, FAQ, hay Level Chat.
  // Nếu không nằm trong kênh Ticket thì thoát ngay lập tức (0ms CPU/DB overhead).
  if (message.author?.bot || message.webhookId) {
    if (!isTicketChannelName) return;
    try {
      const ticket = await lookupTicket(message.channelId);
      if (!ticket || ticket.status === 'closed') return;
      await appendMessage(message.channelId, {
        discordMessageId: message.id,
        authorId: message.author?.id,
        authorName: message.author?.displayName || message.author?.username || 'Bot',
        authorAvatar: message.author?.displayAvatarURL?.() || null,
        isBot: true,
        content: message.content || '',
        attachments: collectMessageMedia(message),
        timestamp: message.createdAt,
      });
    } catch {}
    return;
  }

  try {
    const config = await getConfig().catch(() => ({}));
    const cfg = config?.data || config || {};
    try {
      const blockedByWatchdog = await handleChatWatchdog(message, cfg);
      if (blockedByWatchdog) return;
    } catch (error) {
      logger.warn('Watchdog kiểm duyệt tạm lỗi:', error.message);
    }
    try { queueAiSupportMessage(message, cfg); }
    catch (error) { logger.warn('Không nhận được tác vụ AI hỗ trợ:', error.message); }
    handleServerIpMessage(message, cfg).catch((error) => logger.warn('Server IP tạm lỗi:', error.message));
    try { observeModerationMessage(message, cfg); }
    catch (error) { logger.warn('Không nhận được tác vụ kiểm duyệt:', error.message); }

    if (!message.author?.bot && String(message.content || '').trim().startsWith('!')) {
      if (await handleLevelPrefixCommand(message)) return;
    }

    // ─── 1. Auto-delete trong setup channel ──────────────────────────────────
    if (cfg.deleteSetupMessages && cfg.embedChannelId && message.channelId === cfg.embedChannelId) {
      if (message.author?.bot) return;
      await message.delete().catch(() => {});
      try {
        await message.author.send(
          `> ❌ **#${message.channel.name}** chỉ dành cho hệ thống ticket.\n` +
          `> Vui lòng dùng select menu bên trên để tạo ticket.`
        );
      } catch {}
      return;
    }

    // ─── 2. ChatGames: nhận đáp án trước các tác vụ nặng ────────────────────
    await processChatGameAnswer(message, cfg.chatLevelConfig);

    // ─── 3. Chat XP and durable Minecraft rewards ───────────────────────────
    await processChatLevelMessage(message, cfg.chatLevelConfig);

    // ─── 3. Realtime message logger ──────────────────────────────────────────
    // ─── 3. Smart Assistant (chỉ ở channel đã cấu hình hoặc khi mention bot) ──

    // ─── 3. Realtime message logger ──────────────────────────────────────────
    // Tối ưu: Chỉ kiểm tra nếu tên kênh có dạng ticket (kết thúc bằng 4 chữ số, vd: ticket-0001 hoặc staff-0001)
    if (!message.channel.name || !/-\d{4}$/.test(message.channel.name)) return;

    // Chỉ log nếu channel đang là ticket channel (có entry trong DB)
    const ticket = await lookupTicket(message.channelId);
    if (!ticket) return; // Không phải ticket channel

    // Đã closed thì không log nữa
    if (ticket.status === 'closed') return;

    await appendMessage(message.channelId, {
      discordMessageId: message.id,
      authorId: message.author?.id,
      authorName: message.author?.displayName || message.author?.username || 'Unknown',
      authorAvatar: message.author?.displayAvatarURL?.() || null,
      isBot: message.author?.bot || false,
      isStaff: !message.author?.bot && message.author?.id !== ticket.creatorId,
      content: message.content || '',
      attachments: collectMessageMedia(message),
      timestamp: message.createdAt,
    });

    // ─── 5. AI an toàn bên trong ticket ─────────────────────────────────────
    // Chỉ trả lời theo policy: câu hỏi rõ ràng/mention, không spam, nhường staff khi đã claim.
    await handleTicketSmartMessage(message, ticket, cfg);
  } catch (error) {
    logger.error('Lỗi messageCreate:', error.message);
  }
}
