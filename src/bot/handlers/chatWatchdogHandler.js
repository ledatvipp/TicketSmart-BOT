import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import {
  blockedDomain,
  discordInviteCodes,
  isPublicChannel,
  isSafeOfficialOrMediaHost,
  looksLikeExternalAdOrLink,
  looksLikeInGameOnlyTrade,
  looksLikeOfficialServerMention,
  normalizeContent,
  rmtEvidence,
  scamEvidence,
  similarity,
  toxicEvidence,
  warEvidence,
} from '../../moderation/policy.js';
import { deductChatPenaltyExperience } from '../../services/chatLevelService.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';

// Danh sách kênh chat cộng đồng mặc định luôn được Watchdog bảo vệ (iS7mc.net)
export const DEFAULT_WATCHDOG_CHANNEL_IDS = Object.freeze([
  '1509925929722445864', // #┃💭┃ᴄʜᴀᴛ (Chat chung)
  '1412018905399951431', // #cʜᴀᴛ﹒sᴍᴘ
  '1493617706010935457', // #cʜᴀᴛ﹒skyblock
  '1502994644450152551', // #cʜᴀᴛ﹒sᴜʀᴠɪᴠᴀʟ
  '1500489563477639208', // #cʜᴀᴛ﹒boxpvp
  '1480113802761732187', // #cʜᴀᴛ﹒ᴛᴜᴛɪᴇ̂ɴ
  '1577984230083002468', // #cʜᴀᴛ﹒skyfree
  '1390328557921898576', // #┃📷┃ᴀ̉ɴʜ
  '1504856624479731763', // #┃☄️┃ɴốɪ﹒ᴛừ
  '1415961285320769536', // #┃📛┃ᴛᴏ̂́﹒ᴄᴀ́ᴏ
  '1479499332419059784', // #┃📦┃ɢᴏ́ᴘ﹒ʏ́ (Forum góp ý & các bài đăng con)
]);

// Danh mục kênh cộng đồng bảo vệ mặc định (kể cả khi server bật cổng Verify ẩn @everyone)
export const DEFAULT_WATCHDOG_CATEGORY_IDS = Object.freeze([
  '1390328557695143950', // 🍥 ⭑ TRÒ CHUYỆN
  '1391381175708418180', // 🎪 ⭑ Live Chat
  '1390328557921898577', // 🧁 ⭑ HỖ TRỢ
  '1390342102163918960', // 🎸 ⭑ Voicee (Text-in-Voice)
]);

// Danh mục nội bộ Staff / Log / Kho / Ticket không áp dụng Watchdog chat cộng đồng
const EXCLUDED_WATCHDOG_CATEGORY_IDS = new Set([
  '1390563938919252008', // 🥨 ⭑ Staff
  '1390328557921898584', // log
  '1407762982586417273', // kho
  '1390567576958140456', // Ticket legacy
  '1568229555058253844', // 🌿 TICKET SMP
  '1568969333324128296', // 🏕️ TICKET SURVIVAL
  '1552132616080064632', // ☁️ TICKET SKYBLOCK
  '1579658225966649456', // 🌤️ TICKET SKYFREE
  '1568969337929203772', // 📦 TICKET BOXPVP
  '1568969342765371442', // 🪷 TICKET TU TIÊN
  '1568969347274244118', // ⚔️ TICKET FFA
  '1568969352374386689', // 🧊 TICKET CHUNKYSMP
  '1567764908131618906', // 🎟️ TICKET ỦNG HỘ
  '1568969356832931840', // 🔐 TICKET TÀI KHOẢN
]);

export const DEFAULT_VERIFIED_ROLE_ID = '1543196526946291783'; // Role Xác thực (link tài khoản Minecraft)
export const MAIN_CHAT_CHANNEL_ID = '1509925929722445864'; // #┃💭┃ᴄʜᴀᴛ
export const WAR_CHAT_CHANNEL_IDS = Object.freeze([
  '1587136523437084752', // #┃⚔️┃ᴡᴀʀ-ᴄʜᴀᴛ (Miễn kiểm duyệt Anti-Toxic, vẫn chặn RMT/scam/spam/link)
]);
export function isWarChatChannel(channelId, parentId = '') {
  return WAR_CHAT_CHANNEL_IDS.includes(String(channelId || ''))
    || WAR_CHAT_CHANNEL_IDS.includes(String(parentId || ''));
}
export const LIVE_CHAT_CATEGORY_ID = '1391381175708418180'; // 🎪 ⭑ Live Chat
export const LIVE_CHAT_CHANNEL_IDS = Object.freeze([
  '1412018905399951431', // #cʜᴀᴛ﹒sᴍᴘ
  '1493617706010935457', // #cʜᴀᴛ﹒skyblock
  '1502994644450152551', // #cʜᴀᴛ﹒sᴜʀᴠɪᴠᴀʟ
  '1500489563477639208', // #cʜᴀᴛ﹒boxpvp
  '1480113802761732187', // #cʜᴀᴛ﹒ᴛᴜᴛɪᴇ̂ɴ
  '1577984230083002468', // #cʜᴀᴛ﹒skyfree
]);

export const DEFAULT_MOD_LOG_CHANNEL_ID = '1390328558102122558'; // #log-chat
const WORD_CHAIN_CHANNEL_ID = '1504856624479731763'; // #┃☄️┃ɴốɪ﹒ᴛừ
const MEDIA_SHOWCASE_CHANNEL_ID = '1390328557921898576'; // #┃📷┃ᴀ̉ɴʜ
const MEDIA_CLIP_CHANNEL_ID = '1581982874393907262'; // #┃🎬┃ᴍᴇᴅɪᴀ
const VERIFY_CHANNEL_ID = '1479659302338957494'; // #┃🔑┃xáᴄ-ᴛʜựᴄ
const UNVERIFIED_NOTICE_AUTO_DELETE_MS = 7_000;
const MAX_UNVERIFIED_COOLDOWN_MS = 300_000;

const USER_HISTORY_WINDOW_MS = 90_000;
const VIOLATION_WINDOW_MS = 6 * 3600_000; // 6 giờ
const WARN_NOTICE_COOLDOWN_MS = 8_000;
const SPAM_COALESCE_WINDOW_MS = 1_500; // Gộp các tin nhắn dồn dập trong 1.5s của cùng 1 đợt burst
const TICKET_PING_WINDOW_MS = 10 * 60_000; // 10 phút
const DRAMA_SLOWMODE_SECONDS = 10;
const DRAMA_RESTORE_MS = 5 * 60_000; // 5 phút
const GC_INTERVAL_MS = 5 * 60_000; // Dọn bộ nhớ đệm định kỳ mỗi 5 phút
const MAX_CACHE_KEYS = 1_500;

// Pre-compiled Regexes để tối ưu hiệu năng CPU trên từng tin nhắn
const PUBLIC_CHAT_NAME_RE = /(?:^|[^\p{L}])(chat|ᴄʜᴀᴛ|thao-luan|noi-tu|ɴốɪ)/iu;
const TICKET_CHANNEL_SUFFIX_RE = /-\d{4}$/;
const LINK_RE = /https?:\/\/([^\s/<>]+)[^\s<>]*/gi;
const INVITE_RE = /discord\.gg\/[A-Za-z0-9_-]+|discord(?:app)?\.com\/invite\/[A-Za-z0-9_-]+/i;
const MENTION_RE = /<@!?\d{15,22}>|<@&\d{15,22}>|@everyone|@here/g;
const CUSTOM_EMOJI_RE = /<a?:\w+:\d{15,22}>/g;
const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/gu;
const CAPS_STRIP_RE = /<a?:\w+:\d{15,22}>|<@!?\d{15,22}>|<@&\d{15,22}>|<#\d{15,22}>|https?:\/\/[^\s<>]+/g;
const LETTER_RE = /\p{L}/gu;
const CHAR_FLOOD_RE = /(.)\1{34,}/u;
const TICKET_URGE_RE = /(?:^|[^\p{L}\p{N}])(rep\s*ticket|check\s*ticket|xem\s*ticket|duyệt\s*ticket|duyet\s*ticket|đóng\s*ticket|dong\s*ticket|trả\s*lời\s*ticket|tra\s*loi\s*ticket)(?=$|[^\p{L}\p{N}])/iu;
const SCAM_ATTACHMENT_META_RE = /(mr[_-]?beast|beast[_-]?games|citgamb|casino|stake|roobet|bc[_-]?game|elon[_-]?musk|promocode|promo[_-]?code|4600|2500|usdt|rakeback|redeem[_-]?your|free[_-]?money|withdrawal|free[_-]?nitro|steam[_-]?gift|airdrop|plinko|sweet[_-]?bonanza|solpot|rollbit|duelbits|csgoroll|keydrop|skinclub|bonus[_-]?event|cryptocurrency)/i;
const COLLAGE_NUMBERED_FILE_RE = /^(?:0?[1-4]|image[0-4]?|img[_-]?\d{0,5}|photo[_-]?\d{0,5}|pic[_-]?\d{0,5}|frame[_-]?[1-4]|slice[_-]?[1-4]|screenshot[_-]?\d{0,5}|[a-f0-9]{6,32})\.(?:png|jpe?g|webp|gif)$/i;
const SCAM_BAIT_CAPTION_RE = /^(?:@everyone|@here|free(?:\s+(?:money|nitro|gift))|crypto(?:currency)?|usdt|casino|mr\s*beast|beast(?:\s+games)?|promo\s*code|steam\s*gift|claim(?:\s+your\s+bonus)?|it\s+works)[\s!?.,~]*$/i;
const VIETNAMESE_DIACRITIC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// Bộ nhớ đệm theo dõi tin nhắn & vi phạm theo thời gian thực (SkyBotNet Watchdog style)
const userMessageHistory = new Map(); // key: `${guildId}:${userId}` -> Array<{ id, channelId, content, hasSuspiciousMedia, isEmojiOnly, isAllCaps, at }>
const channelMessageHistory = new Map(); // key: `${guildId}:${channelId}` -> Array<{ id, userId, authorName, content, at }>
const userViolations = new Map(); // key: `${guildId}:${userId}` -> Array<{ type, reason, at }>
const warnCooldowns = new Map(); // key: `${guildId}:${userId}` -> timestamp
const lastSpamBurstAt = new Map(); // key: `${guildId}:${userId}` -> timestamp
const ticketPingNotices = new Map(); // key: `${guildId}:${userId}` -> Array<timestamp>
const unverifiedLastMessageAt = new Map(); // key: `${guildId}:${channelId}:${userId}` -> timestamp
const unverifiedCooldownNotices = new Map(); // key: `${guildId}:${channelId}:${userId}` -> timestamp
const activeSlowmodeTimers = new Map(); // key: channelId -> { originalRateLimit, timer }
let lastGcAt = 0;

// Hàng đợi AI Watchdog phân tích theo lô 5 giây kèm ngữ cảnh kênh (SkyBotNet Layer-2)
const AI_BATCH_INTERVAL_MS = 5_000;
const AI_BATCH_MAX_SIZE = 30;
const AI_QUEUE_MAX_SIZE = 120;
const AI_SIGNAL_RE = /(?:\b(?:may|mày|tao|thang|thằng|thk|tk|bon|bọn|lu|lũ|tui|tụi|ad|admin|staff|mod|sv|server|vcl|vl|vkl|dm|đm|cc|cl|ib|stk|bank|ck|momo|card|acc|nick|gdtt|trung\s*gian|ban|bán|mua|pass|gia|giá|tien|tiền|vnd|vnđ|ngu|rac|rác|phe|phế|cut|cút|mom|mõm|sua|sủa|gay|gáy|cay|ga|gà|noob|scam|lua|lừa)\b|@|\d+\s*(?:k|lit|lít|cu|củ|m)\b)/iu;
const CASUAL_SINGLE_WORD_RE = /^(?:ok+|oke+|okie+|hi+|hello+|alo+|gg+|ty|thx|thanks|bye+|yes|no|uhm?|ừ+|k|ko|khong|không|ip|xin\s*ip|haha+|hihi+|kaka+|lol+|cam\s*on|cảm\s*ơn|ngu|ngủ)[!?.~]*$/iu;

const pendingAiMessages = [];
let aiBatchTimer = null;
let aiFlushInFlight = null;
const watchdogRuntimeStats = {
  batchesRun: 0,
  messagesQueued: 0,
  messagesClassified: 0,
  aiViolationsCaught: 0,
  dramaTriggeredByAi: 0,
  lastProvider: null,
  lastModel: null,
  lastLatencyMs: 0,
  lastRunAt: null,
  lastError: null,
};

export function getWatchdogRuntimeStats() {
  return {
    ...watchdogRuntimeStats,
    pendingQueueSize: pendingAiMessages.length,
    activeSlowmodeCount: activeSlowmodeTimers.size,
  };
}

export function getCurrentViolationCount(guildId, userId, now = Date.now()) {
  const key = `${guildId}:${userId}`;
  return (userViolations.get(key) || []).filter((v) => now - v.at <= VIOLATION_WINDOW_MS).length;
}

export function resetWatchdogState() {
  userMessageHistory.clear();
  channelMessageHistory.clear();
  userViolations.clear();
  warnCooldowns.clear();
  lastSpamBurstAt.clear();
  ticketPingNotices.clear();
  unverifiedLastMessageAt.clear();
  unverifiedCooldownNotices.clear();
  for (const entry of activeSlowmodeTimers.values()) {
    if (entry?.timer) clearTimeout(entry.timer);
  }
  activeSlowmodeTimers.clear();
  pendingAiMessages.length = 0;
  if (aiBatchTimer) {
    clearTimeout(aiBatchTimer);
    aiBatchTimer = null;
  }
  aiFlushInFlight = null;
  Object.assign(watchdogRuntimeStats, {
    batchesRun: 0,
    messagesQueued: 0,
    messagesClassified: 0,
    aiViolationsCaught: 0,
    dramaTriggeredByAi: 0,
    lastProvider: null,
    lastModel: null,
    lastLatencyMs: 0,
    lastRunAt: null,
    lastError: null,
  });
  lastGcAt = 0;
}

function sweepExpiredWatchdogState(now = Date.now()) {
  if (
    now - lastGcAt < GC_INTERVAL_MS
    && userMessageHistory.size < MAX_CACHE_KEYS
    && userViolations.size < MAX_CACHE_KEYS
  ) {
    return;
  }
  lastGcAt = now;

  for (const [key, list] of userMessageHistory.entries()) {
    const active = list.filter((m) => now - m.at <= USER_HISTORY_WINDOW_MS);
    if (active.length) userMessageHistory.set(key, active);
    else userMessageHistory.delete(key);
  }
  for (const [key, list] of channelMessageHistory.entries()) {
    const active = list.filter((m) => now - m.at <= USER_HISTORY_WINDOW_MS);
    if (active.length) channelMessageHistory.set(key, active);
    else channelMessageHistory.delete(key);
  }
  for (const [key, list] of userViolations.entries()) {
    const active = list.filter((v) => now - v.at <= VIOLATION_WINDOW_MS);
    if (active.length) userViolations.set(key, active);
    else userViolations.delete(key);
  }
  for (const [key, ts] of warnCooldowns.entries()) {
    if (now - ts > WARN_NOTICE_COOLDOWN_MS * 2) warnCooldowns.delete(key);
  }
  for (const [key, ts] of lastSpamBurstAt.entries()) {
    if (now - ts > USER_HISTORY_WINDOW_MS) lastSpamBurstAt.delete(key);
  }
  for (const [key, list] of ticketPingNotices.entries()) {
    const active = list.filter((ts) => now - ts <= TICKET_PING_WINDOW_MS);
    if (active.length) ticketPingNotices.set(key, active);
    else ticketPingNotices.delete(key);
  }
  for (const [key, ts] of unverifiedLastMessageAt.entries()) {
    if (now - ts > MAX_UNVERIFIED_COOLDOWN_MS) unverifiedLastMessageAt.delete(key);
  }
  for (const [key, ts] of unverifiedCooldownNotices.entries()) {
    if (now - ts > MAX_UNVERIFIED_COOLDOWN_MS) unverifiedCooldownNotices.delete(key);
  }
}

export function isUnverifiedCooldownChatChannel(channel) {
  if (!channel) return false;
  const type = Number(channel.type);
  if (![0, 5, 11, 12].includes(type)) return false;
  const channelId = String(channel.id || '');
  const parentId = String(channel.parentId || '');
  const grandParentId = String(channel.parent?.parentId || '');
  return (
    channelId === MAIN_CHAT_CHANNEL_ID
    || parentId === MAIN_CHAT_CHANNEL_ID
    || LIVE_CHAT_CHANNEL_IDS.includes(channelId)
    || parentId === LIVE_CHAT_CATEGORY_ID
    || grandParentId === LIVE_CHAT_CATEGORY_ID
  );
}

function hasMemberVerifiedRole(member, verifiedRoleIds = [DEFAULT_VERIFIED_ROLE_ID]) {
  if (!member) return false;
  const cache = member.roles?.cache;
  if (cache && typeof cache.has === 'function') {
    return verifiedRoleIds.some((roleId) => cache.has(roleId));
  }
  const list = Array.isArray(member.roles) ? member.roles : [];
  return verifiedRoleIds.some((roleId) => list.includes(roleId));
}

function setBoundedMapEntry(map, key, value) {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_CACHE_KEYS) {
    map.delete(map.keys().next().value);
  }
}

async function resolveWatchdogMember(message) {
  if (message.member) return message.member;
  const userId = message.author?.id;
  if (!userId || !message.guild?.members?.fetch) return null;
  return message.guild.members.fetch(userId).catch(() => null);
}

/**
 * Giới hạn tốc độ nhắn tin cho tài khoản chưa link/xác thực tại các kênh chat mở,
 * không ảnh hưởng người chơi đã có role Xác thực.
 */
async function enforceUnverifiedChatCooldown(message, member, modCfg, uHistory, userKey, now, options = {}) {
  const cooldownSeconds = Number(modCfg?.unverifiedChatCooldownSeconds || 0);
  if (modCfg?.unverifiedChatCooldownEnabled === false || cooldownSeconds <= 0) {
    return { limited: false };
  }
  if (!isUnverifiedCooldownChatChannel(message.channel)) {
    return { limited: false };
  }
  if (!member) return { limited: false };

  const verifiedRoleIds = Array.isArray(options?.verifiedRoleIds) && options.verifiedRoleIds.length
    ? options.verifiedRoleIds
    : [DEFAULT_VERIFIED_ROLE_ID];
  if (hasMemberVerifiedRole(member, verifiedRoleIds)) {
    return { limited: false };
  }

  const key = `${message.guild.id}:${message.channelId}:${message.author.id}`;
  const cooldownMs = cooldownSeconds * 1000;
  const lastAt = unverifiedLastMessageAt.get(key) || 0;
  if (!lastAt || now - lastAt >= cooldownMs) {
    setBoundedMapEntry(unverifiedLastMessageAt, key, now);
    return { limited: false };
  }

  const remainingSeconds = Math.max(1, Math.ceil((cooldownMs - (now - lastAt)) / 1000));
  const filteredHistory = uHistory.filter((entry) => entry.id !== message.id);
  if (filteredHistory.length) userMessageHistory.set(userKey, filteredHistory);
  else userMessageHistory.delete(userKey);

  await message.delete?.().catch(() => {});

  const noticeGapMs = Math.max(5_000, Math.min(cooldownMs, 10_000));
  const lastNoticeAt = unverifiedCooldownNotices.get(key) || 0;
  if (now - lastNoticeAt >= noticeGapMs && typeof message.channel?.send === 'function') {
    setBoundedMapEntry(unverifiedCooldownNotices, key, now);
    try {
      const notice = await message.channel.send(
        `⏳ <@${message.author.id}> Tài khoản **chưa xác thực (chưa link)** chỉ có thể nhắn **1 tin / ${cooldownSeconds}s** tại <#${message.channelId}> — vui lòng đợi **${remainingSeconds}s** nữa *(Liên kết tại <#${VERIFY_CHANNEL_ID}> để chat không cooldown)*!`
      ).catch(() => null);
      if (notice && typeof notice.delete === 'function') {
        const timer = setTimeout(() => notice.delete().catch(() => {}), UNVERIFIED_NOTICE_AUTO_DELETE_MS);
        if (typeof timer.unref === 'function') timer.unref();
      }
    } catch {}
  }

  return { limited: true, remainingSeconds };
}

export function isWatchdogProtectedChannel(channel, guild, modCfg = {}, rawCfg = {}) {
  if (!channel || ![0, 2, 5, 11, 12].includes(Number(channel.type))) return false;
  const name = String(channel.name || '');
  const parentName = String(channel.parent?.name || '');

  // Không can thiệp vào các kênh ticket (vd: ticket-0001, smp-0778) hoặc kênh bảng mở ticket
  if (TICKET_CHANNEL_SUFFIX_RE.test(name) || TICKET_CHANNEL_SUFFIX_RE.test(parentName)) return false;
  if (rawCfg?.embedChannelId && channel.id === rawCfg.embedChannelId) return false;

  const parentId = channel.parentId || null;
  const grandParentId = channel.parent?.parentId || null;
  if (
    (parentId && EXCLUDED_WATCHDOG_CATEGORY_IDS.has(parentId))
    || (grandParentId && EXCLUDED_WATCHDOG_CATEGORY_IDS.has(grandParentId))
  ) {
    return false;
  }

  if (DEFAULT_WATCHDOG_CHANNEL_IDS.includes(channel.id)) return true;
  if (parentId && DEFAULT_WATCHDOG_CHANNEL_IDS.includes(parentId)) return true;
  if (Array.isArray(modCfg?.channelIds) && (modCfg.channelIds.includes(channel.id) || (parentId && modCfg.channelIds.includes(parentId)))) {
    return true;
  }

  // Bảo vệ toàn bộ kênh thuộc danh mục Trò Chuyện / Live Chat / Hỗ Trợ / Voice của thành viên
  if (
    (parentId && DEFAULT_WATCHDOG_CATEGORY_IDS.includes(parentId))
    || (grandParentId && DEFAULT_WATCHDOG_CATEGORY_IDS.includes(grandParentId))
  ) {
    return true;
  }

  // Bảo vệ toàn bộ các kênh public mà thành viên thường có thể xem / nhắn tin
  const normalizedName = name.normalize('NFKD').toLowerCase();
  if (PUBLIC_CHAT_NAME_RE.test(normalizedName) && isPublicChannel(channel, guild)) {
    return true;
  }
  return isPublicChannel(channel, guild);
}

export function isExemptModerator(member, cfg = {}, modCfg = {}) {
  if (!member) return false;
  if (member.permissions?.has?.([
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ModerateMembers,
  ], false)) {
    return true;
  }
  const exemptRoles = new Set([
    ...(Array.isArray(cfg?.staffRoleIds) ? cfg.staffRoleIds : []),
    ...(Array.isArray(cfg?.adminRoleIds) ? cfg.adminRoleIds : []),
    ...(Array.isArray(modCfg?.exemptRoleIds) ? modCfg.exemptRoleIds : []),
  ]);
  if (!exemptRoles.size || !member.roles?.cache) return false;
  return member.roles.cache.some((role) => exemptRoles.has(role.id));
}

function hasSuspiciousLinkOrMedia(message, content = '') {
  if (INVITE_RE.test(content)) return true;
  const attachments = message?.attachments ? [...message.attachments.values()] : [];
  const hasRiskyExecutable = attachments.some((att) => /\.(?:exe|scr|bat|cmd|msi|vbs|ps1|apk|jar)$/i.test(String(att?.name || '')));
  if (hasRiskyExecutable) return true;
  let foundExternalLink = false;
  for (const match of String(content).matchAll(LINK_RE)) {
    const rawHost = String(match[1] || '').split(':')[0].toLowerCase();
    if (rawHost && !isSafeOfficialOrMediaHost(rawHost)) {
      foundExternalLink = true;
      break;
    }
  }
  return foundExternalLink;
}

function countMentions(content = '') {
  const matches = String(content).match(MENTION_RE);
  return matches ? matches.length : 0;
}

function analyzeEmojis(content = '', stickerCount = 0) {
  const str = String(content);
  const customEmojis = str.match(CUSTOM_EMOJI_RE) || [];
  const unicodeEmojis = str.match(UNICODE_EMOJI_RE) || [];
  const all = [...customEmojis, ...unicodeEmojis];
  const counts = new Map();
  let maxRepeated = 0;
  for (const e of all) {
    const next = (counts.get(e) || 0) + 1;
    counts.set(e, next);
    if (next > maxRepeated) maxRepeated = next;
  }
  const stripped = str
    .replace(CUSTOM_EMOJI_RE, '')
    .replace(UNICODE_EMOJI_RE, '')
    .replace(/\s+/g, '');
  const isEmojiOnly = (all.length > 0 || stickerCount > 0) && stripped.length === 0;
  return { total: all.length + stickerCount, maxRepeated, isEmojiOnly };
}

function isAllCapsText(content = '') {
  const cleaned = String(content).replace(CAPS_STRIP_RE, '');
  const letters = [...cleaned.matchAll(LETTER_RE)].map((m) => m[0]);
  if (letters.length < 14) return { isCaps: false, letterCount: letters.length };
  const upperCount = letters.filter((ch) => ch === ch.toUpperCase() && ch !== ch.toLowerCase()).length;
  const ratio = upperCount / letters.length;
  return { isCaps: ratio >= 0.90, letterCount: letters.length, ratio };
}

export function detectMrBeastOrImageScam(message, content = '', history = [], now = Date.now()) {
  const attachments = message?.attachments ? [...message.attachments.values()] : [];
  const embeds = Array.isArray(message?.embeds) ? message.embeds : [];
  const trimmedContent = String(content || '').trim();

  // 1. Kiểm tra tên file / mô tả / URL của ảnh đính kèm hoặc embed có chứa từ khóa MrBeast / Casino / citgamb / $4600 / USDT
  for (const att of attachments) {
    const meta = `${att?.name || ''} ${att?.description || ''} ${att?.url || ''}`;
    const match = SCAM_ATTACHMENT_META_RE.exec(meta);
    if (match) {
      return {
        category: 'scam',
        subtype: 'mrbeast_image_scam',
        severity: 'critical',
        reason: `Phát hiện hình ảnh quảng cáo lừa đảo MrBeast / Casino / Phishing ("${match[1]}").`,
        messageIds: [message.id],
      };
    }
  }

  for (const emb of embeds) {
    const meta = `${emb?.title || ''} ${emb?.description || ''} ${emb?.url || ''} ${emb?.image?.url || ''} ${emb?.thumbnail?.url || ''} ${emb?.footer?.text || ''} ${emb?.author?.name || ''}`;
    const match = SCAM_ATTACHMENT_META_RE.exec(meta);
    if (match) {
      return {
        category: 'scam',
        subtype: 'mrbeast_embed_scam',
        severity: 'critical',
        reason: `Phát hiện Embed lừa đảo MrBeast / Casino / Phishing ("${match[1]}").`,
        messageIds: [message.id],
      };
    }
  }

  const imageAttachments = attachments.filter((att) => (
    String(att?.contentType || '').startsWith('image/')
    || /\.(?:png|jpe?g|webp|gif)$/i.test(String(att?.name || att?.url || ''))
  ));

  if (imageAttachments.length === 0) return null;

  const isEmptyText = trimmedContent.length === 0;
  const isBaitCaption = !isEmptyText && SCAM_BAIT_CAPTION_RE.test(trimmedContent);
  const isShortNonVietCaption = !isEmptyText
    && trimmedContent.length <= 18
    && !VIETNAMESE_DIACRITIC_RE.test(trimmedContent);
  const isNotPhotoChannel = message.channelId !== MEDIA_SHOWCASE_CHANNEL_ID && message.channelId !== MEDIA_CLIP_CHANNEL_ID;
  const hasMassPing = /@everyone|@here/i.test(trimmedContent);

  // 2. Chặn rải ảnh qua >= 3 kênh liên tiếp trong 60s (dấu hiệu đặc trưng của tài khoản Discord bị hack chạy script rải ảnh MrBeast)
  if (Array.isArray(history) && history.length > 0) {
    const recentMediaPosts = history.filter((m) => m.hasSuspiciousMedia && now - m.at <= 60_000);
    const mediaChannels = new Set(recentMediaPosts.map((m) => m.channelId));
    if (mediaChannels.size >= 3) {
      return {
        category: 'scam',
        subtype: 'mrbeast_cross_channel_raid',
        severity: 'critical',
        reason: `Phát hiện tài khoản rải ảnh liên tiếp qua ${mediaChannels.size} kênh trong 60s (nghi vấn scam MrBeast / Casino).`,
        messageIds: [...new Set(recentMediaPosts.map((m) => m.id))],
        allHistory: recentMediaPosts,
      };
    }
  }

  // 3. Chặn bộ 3–4 ảnh ghép CHỈ khi có caption mồi scam hoặc mass ping (tránh bắt oan player gửi nhiều ảnh screenshot game)
  if (imageAttachments.length >= 3 && (isBaitCaption || hasMassPing)) {
    return {
      category: 'scam',
      subtype: 'mrbeast_collage_spam',
      severity: 'critical',
      reason: `Phát hiện rải bộ ${imageAttachments.length} ảnh kèm caption mồi "${trimmedContent || '(trống)'}" (chặn scam MrBeast / Casino).`,
      messageIds: [message.id],
    };
  }

  // 4. Chặn gửi ảnh kèm từ khóa mồi lừa đảo (MrBeast / Casino / Crypto / Free Nitro / @everyone)
  if (imageAttachments.length >= 2 && (isBaitCaption || hasMassPing)) {
    return {
      category: 'scam',
      subtype: 'mrbeast_bait_images',
      severity: 'critical',
      reason: `Phát hiện gửi ${imageAttachments.length} ảnh kèm caption mồi scam ("${trimmedContent}").`,
      messageIds: [message.id],
    };
  }

  if (imageAttachments.length === 1 && isNotPhotoChannel && (isBaitCaption || hasMassPing)) {
    return {
      category: 'scam',
      subtype: 'mrbeast_bait_single_image',
      severity: 'critical',
      reason: `Phát hiện gửi ảnh kèm caption mồi scam ("${trimmedContent}") tại kênh chat.`,
      messageIds: [message.id],
    };
  }

  return null;
}

export function detectSpamViolation(message, history = [], modCfg = {}, now = Date.now()) {
  const content = String(message.content || '');
  const normalized = normalizeContent(content);
  const channelId = message.channelId;

  // 0. Kiểm tra ảnh scam MrBeast / Casino Collage & Phishing Link
  const imageScam = detectMrBeastOrImageScam(message, content, history, now);
  if (imageScam) return imageScam;

  const textScam = scamEvidence(content);
  if (textScam) {
    return {
      category: 'scam',
      subtype: 'phishing_or_casino',
      severity: 'critical',
      reason: textScam.reason,
      messageIds: [message.id],
    };
  }

  // 1. Kiểm tra tên miền lừa đảo / cấm
  const badDomain = blockedDomain(content, modCfg.blockedDomains || []);
  if (badDomain) {
    return {
      category: 'scam',
      subtype: 'blocked_domain',
      severity: 'critical',
      reason: `Chia sẻ tên miền bị cấm / nghi vấn độc hại (${badDomain}).`,
      messageIds: [message.id],
    };
  }

  // 2. Kiểm tra link mời Discord trái phép
  const invites = discordInviteCodes(content);
  if (invites.length > 0) {
    const allowed = new Set((modCfg.allowedInviteCodes || []).map((c) => String(c).toLowerCase()));
    const unauthorized = invites.find((code) => !allowed.has(String(code).toLowerCase()));
    if (unauthorized) {
      return {
        category: 'spam',
        subtype: 'unauthorized_invite',
        severity: 'high',
        reason: `Quảng cáo / rải link mời Discord trái phép (discord.gg/${unauthorized}).`,
        messageIds: [message.id],
      };
    }
  }

  // 3. Hacked Account / Cross-Channel Link & Media Burst (chỉ kích hoạt khi rải qua >= 3 kênh trong 90s để tránh bắt nhầm gửi ảnh bình thường ở 2 kênh)
  const mediaHistory = history.filter((m) => now - m.at <= 90_000 && m.hasLinkOrMedia);
  const mediaChannels = new Set(mediaHistory.map((m) => m.channelId));
  if (mediaHistory.length >= 3 && mediaChannels.size >= 3) {
    return {
      category: 'hacked_spam',
      subtype: 'cross_channel_media_burst',
      severity: 'critical',
      reason: `Phát hiện dấu hiệu tài khoản bị hack rải ảnh/link hàng loạt trên ${mediaChannels.size} kênh liên tiếp.`,
      messageIds: [...new Set(mediaHistory.map((m) => m.id))],
      allHistory: mediaHistory,
    };
  }

  // 4. Mass Mention Spam (Tag quá nhiều người trong 1 tin nhắn)
  const mentionCount = countMentions(content);
  if (mentionCount >= 6) {
    return {
      category: 'spam',
      subtype: 'mass_mention',
      severity: 'high',
      reason: `Spam mention quá nhiều thành viên/role cùng lúc (${mentionCount} mentions).`,
      messageIds: [message.id],
    };
  }

  // 5. Wall of text / Flood xuống dòng / Ký tự lặp / Flood Emoji / Chữ IN HOA
  const lineCount = content.split(/\r?\n/).length;
  if (lineCount >= 22) {
    return {
      category: 'spam',
      subtype: 'line_flood',
      severity: 'medium',
      reason: `Spam xuống dòng quá dài làm trôi kênh chat (${lineCount} dòng).`,
      messageIds: [message.id],
    };
  }
  if (CHAR_FLOOD_RE.test(content)) {
    return {
      category: 'spam',
      subtype: 'char_flood',
      severity: 'medium',
      reason: 'Spam lặp ký tự kéo dài bất thường.',
      messageIds: [message.id],
    };
  }

  const emojiStats = analyzeEmojis(content, message.stickers?.size || 0);
  if (emojiStats.maxRepeated >= 14 || emojiStats.total >= 25) {
    return {
      category: 'spam',
      subtype: 'emoji_flood',
      severity: 'medium',
      reason: emojiStats.maxRepeated >= 14
        ? `Spam lặp lại cùng một emoji liên tiếp (${emojiStats.maxRepeated} lần).`
        : `Spam quá nhiều emoji trong một tin nhắn (${emojiStats.total} emoji).`,
      messageIds: [message.id],
    };
  }

  // Gửi >= 6 tin nhắn chỉ toàn emoji / sticker trong 15s
  const recentEmojiOnly = history.filter((m) => now - m.at <= 15_000 && m.isEmojiOnly);
  if (recentEmojiOnly.length >= 6) {
    return {
      category: 'spam',
      subtype: 'emoji_burst',
      severity: 'medium',
      reason: 'Spam gửi emoji/sticker liên tiếp làm loãng kênh chat.',
      messageIds: [...new Set(recentEmojiOnly.map((m) => m.id))],
    };
  }

  // Spam chữ IN HOA (ALL-CAPS): 1 tin nhắn dài >= 85 chữ cái in hoa, hoặc >= 5 tin nhắn IN HOA liên tiếp trong 20s
  const capsInfo = isAllCapsText(content);
  if (capsInfo.isCaps && capsInfo.letterCount >= 85) {
    return {
      category: 'spam',
      subtype: 'caps_flood',
      severity: 'medium',
      reason: 'Spam viết chữ IN HOA toàn bộ tin nhắn dài gây phản cảm trong kênh chat.',
      messageIds: [message.id],
    };
  }
  const recentCaps = history.filter((m) => now - m.at <= 20_000 && m.isAllCaps);
  if (recentCaps.length >= 5) {
    return {
      category: 'spam',
      subtype: 'caps_burst',
      severity: 'medium',
      reason: `Spam gửi liên tiếp ${recentCaps.length} tin nhắn toàn chữ IN HOA.`,
      messageIds: [...new Set(recentCaps.map((m) => m.id))],
    };
  }

  // 6. Rapid Burst / Split-Sentence Flood Spam (nới thoáng cho người gõ nhanh trong kênh chat)
  if (channelId !== WORD_CHAIN_CHANNEL_ID) {
    const burstFast = history.filter((m) => now - m.at <= 5_000);
    if (burstFast.length >= 8) {
      return {
        category: 'spam',
        subtype: 'burst_flood',
        severity: 'high',
        reason: `Spam tin nhắn dồn dập quá nhanh (${burstFast.length} tin nhắn trong 5 giây).`,
        messageIds: [...new Set(burstFast.map((m) => m.id))],
      };
    }
    const burstMedium = history.filter((m) => now - m.at <= 10_000);
    if (burstMedium.length >= 11) {
      return {
        category: 'spam',
        subtype: 'burst_flood',
        severity: 'high',
        reason: `Spam chẻ câu / nhắn liên tục làm trôi kênh chat (${burstMedium.length} tin nhắn trong 10 giây).`,
        messageIds: [...new Set(burstMedium.map((m) => m.id))],
      };
    }
    const burstSustained = history.filter((m) => now - m.at <= 16_000);
    if (burstSustained.length >= 14) {
      return {
        category: 'spam',
        subtype: 'burst_flood',
        severity: 'high',
        reason: `Spam độc chiếm kênh chat (${burstSustained.length} tin nhắn liên tiếp trong 15 giây).`,
        messageIds: [...new Set(burstSustained.map((m) => m.id))],
      };
    }
  }

  // 7. Duplicate / Similar Content Spam (Lặp lại nội dung giống nhau)
  if (normalized.length >= 6 && channelId !== WORD_CHAIN_CHANNEL_ID) {
    // 4 tin nhắn dài (>= 28 ký tự) giống hệt nhau trong 15s -> chặn copy-paste spam
    if (normalized.length >= 28) {
      const longDup = history.filter((m) => (
        now - m.at <= 15_000
        && m.content
        && similarity(m.content, content) >= 0.92
      ));
      if (longDup.length >= 4) {
        return {
          category: 'spam',
          subtype: 'duplicate',
          severity: 'high',
          reason: 'Copy-paste lặp lại cùng một tin nhắn liên tiếp.',
          messageIds: [message.id],
        };
      }
    }

    // >= 5 tin nhắn giống nhau trong 25s
    const similarRecent = history.filter((m) => (
      now - m.at <= 25_000
      && m.content
      && (
        normalizeContent(m.content) === normalized
        || (normalized.length >= 8 && similarity(m.content, content) >= 0.85)
      )
    ));
    if (similarRecent.length >= 5) {
      return {
        category: 'spam',
        subtype: 'duplicate',
        severity: 'high',
        reason: `Spam lặp lại cùng một nội dung ${similarRecent.length} lần liên tiếp.`,
        messageIds: [...new Set(similarRecent.map((m) => m.id))],
      };
    }

    // Rải cùng 1 tin nhắn qua >= 3 kênh trong 30s (bỏ qua nếu chỉ nhắc hỏi về server chính chủ)
    if (normalized.length >= 10 && !looksLikeOfficialServerMention(content)) {
      const sameAcrossChannels = history.filter((m) => now - m.at <= 30_000 && normalizeContent(m.content) === normalized);
      const distinctChannels = new Set(sameAcrossChannels.map((m) => m.channelId));
      if (distinctChannels.size >= 3 && sameAcrossChannels.length >= 3) {
        return {
          category: 'spam',
          subtype: 'cross_channel_duplicate',
          severity: 'high',
          reason: `Spam rải cùng một nội dung trên ${distinctChannels.size} kênh liên tiếp.`,
          messageIds: [...new Set(sameAcrossChannels.map((m) => m.id))],
          allHistory: sameAcrossChannels,
        };
      }
    }
  }

  return null;
}

export function recordUserViolation(guildId, userId, type, reason, now = Date.now()) {
  const key = `${guildId}:${userId}`;
  const recent = (userViolations.get(key) || []).filter((v) => now - v.at <= VIOLATION_WINDOW_MS);
  recent.push({ type, reason, at: now });
  userViolations.set(key, recent);

  const count = recent.length;
  const spamCount = recent.filter((v) => v.type === 'spam' || v.type === 'scam' || v.type === 'rmt' || v.type === 'hacked_spam').length;

  // Quy tắc leo thang hình phạt chính xác theo cấu hình:
  // - Lần 1–2: Xóa tin nhắn + gửi Embed cảnh cáo tại kênh (tự thu hồi sau 10s).
  //   (Riêng hành vi cố tình spam dồn dập lần 2 liên tiếp sẽ bị Timeout ngay).
  // - Lần 3–4: Auto-Timeout 3 phút + thông báo ⏰ Auto Timeout tại kênh.
  // - Lần 5–6: Auto-Timeout 6 phút.
  // - Lần 7+: Auto-Timeout 15 phút.
  let timeoutMs = 0;
  let timeoutLabel = null;
  let xpPenalty = 0;
  if (type === 'hacked_spam' || type === 'scam' || count >= 7) {
    timeoutMs = 15 * 60_000;
    timeoutLabel = '15 phút';
    xpPenalty = 200;
  } else if (count >= 5) {
    timeoutMs = 6 * 60_000;
    timeoutLabel = '6 phút';
    xpPenalty = 100;
  } else if (count >= 3) {
    timeoutMs = 3 * 60_000;
    timeoutLabel = '3 phút';
    xpPenalty = 50;
  }

  return { count, spamCount, timeoutMs, timeoutLabel, xpPenalty };
}

async function deleteViolatingMessages(message, messageIds = [], crossChannelItems = null) {
  const channel = message.channel;
  const uniqueIds = [...new Set([message.id, ...(messageIds || [])].filter(Boolean))];

  // Nếu là spam rải nhiều kênh (hacked account), xóa trên tất cả các kênh liên quan
  if (Array.isArray(crossChannelItems) && crossChannelItems.length > 0 && message.guild) {
    const byChannel = new Map();
    for (const item of crossChannelItems) {
      if (!item?.channelId || !item?.id) continue;
      const list = byChannel.get(item.channelId) || [];
      list.push(item.id);
      byChannel.set(item.channelId, list);
    }
    for (const [chId, ids] of byChannel.entries()) {
      const targetCh = message.guild.channels.cache?.get?.(chId);
      if (!targetCh?.isTextBased?.()) continue;
      if (ids.length > 1 && typeof targetCh.bulkDelete === 'function') {
        await targetCh.bulkDelete(ids, true).catch(async () => {
          for (const id of ids) {
            const msg = await targetCh.messages?.fetch?.(id).catch(() => null);
            if (msg) await msg.delete().catch(() => {});
          }
        });
      } else {
        for (const id of ids) {
          const msg = id === message.id ? message : await targetCh.messages?.fetch?.(id).catch(() => null);
          if (msg) await msg.delete().catch(() => {});
        }
      }
    }
    return;
  }

  // Xóa trong kênh hiện tại
  if (uniqueIds.length > 1 && typeof channel?.bulkDelete === 'function') {
    await channel.bulkDelete(uniqueIds, true).catch(async () => {
      await message.delete().catch(() => {});
      for (const id of uniqueIds) {
        if (id === message.id) continue;
        const msg = await channel.messages?.fetch?.(id).catch(() => null);
        if (msg) await msg.delete().catch(() => {});
      }
    });
  } else {
    await message.delete().catch(() => {});
  }
}

async function sendModerationLog(guild, modCfg, payload) {
  const logChannelId = modCfg?.logChannelId || DEFAULT_MOD_LOG_CHANNEL_ID;
  if (!logChannelId || !guild) return;
  try {
    const logChannel = guild.channels.cache?.get?.(logChannelId) || await guild.channels.fetch?.(logChannelId).catch(() => null);
    if (!logChannel?.isTextBased?.()) return;

    const isTimeout = Boolean(payload.timedOut);
    const aiBadge = payload.aiMeta?.provider
      ? `🤖 SkyBotNet AI (\`${payload.aiMeta.provider}/${payload.aiMeta.model || 'model'}\` • Tin cậy: \`${Math.round(Number(payload.aiMeta.confidence || 0) * 100)}%\`)`
      : '';
    const titlePrefix = payload.aiMeta?.provider ? '🤖 SkyBotNet AI Watchdog' : '🛡️ Watchdog';
    const embed = new EmbedBuilder()
      .setColor(isTimeout ? 0xED4245 : 0xFEE75C)
      .setTitle(isTimeout ? `⏰ ${titlePrefix} • Auto Timeout & Xóa Vi Phạm` : `${titlePrefix} • Tự Động Xử Lý Vi Phạm Chat`)
      .setDescription([
        `> **Thành viên:** <@${payload.userId}> (\`${payload.userTag || payload.userId}\`)`,
        `> **Kênh:** <#${payload.channelId}>`,
        `> **Phân loại:** \`${String(payload.category || 'violation').toUpperCase()}\``,
        aiBadge ? `> **Nguồn phát hiện:** ${aiBadge}` : '',
        `> **Lý do:** ${payload.reason}`,
        payload.strikeRecorded === false
          ? `> **Tính lượt Timeout:** Không cộng lượt *(nhân từ với từ lách/viết tắt • hiện tại: \`${payload.strikeCount}/3\`)*`
          : `> **Số lần vi phạm (6h qua):** \`${payload.strikeCount} lần\``,
        `> **Hành động:** ${isTimeout ? `Đã xóa tin nhắn & **Timeout ${payload.timeoutLabel}**` : (payload.strikeRecorded === false ? 'Đã xóa tin nhắn & nhắc nhở nhẹ nhàng' : 'Đã xóa tin nhắn & nhắc nhở tại kênh + DM')}`,
        payload.xpDeducted > 0 ? `> **Trừ XP Level Chat:** \`-${payload.xpDeducted} EXP\`` : '',
        payload.contentPreview ? `\n**Nội dung bị chặn:**\n\`\`\`\n${String(payload.contentPreview).slice(0, 350)}\n\`\`\`` : '',
      ].filter(Boolean).join('\n'))
      .setTimestamp();

    await logChannel.send({ embeds: [embed] });
  } catch (error) {
    logger.warn(`[Watchdog] Không thể gửi log kiểm duyệt tới #log-chat: ${error.message}`);
  }
}

async function sendUserDmNotice(user, payload) {
  if (!user || typeof user.send !== 'function') return;
  try {
    const embed = new EmbedBuilder()
      .setColor(payload.timedOut ? 0xED4245 : 0xFEE75C)
      .setTitle(payload.timedOut ? `⏰ Bạn đã bị tạm khóa chat (${payload.timeoutLabel})` : '🛡️ Nhắc nhở Nội Quy Kênh Chat • iS7mc.net')
      .setDescription([
        `Tin nhắn của bạn tại <#${payload.channelId}> vừa bị hệ thống **Watchdog** tự động thu hồi.`,
        `• **Lý do:** ${payload.reason}`,
        payload.strikeRecorded === false
          ? `• **Nhắc nhở:** Đã thu hồi tin nhắn nhắc nhở *(Từ lách/viết tắt không cộng lượt khóa chat — hiện tại: **${payload.strikeCount}/3**; chỉ viết rõ từ tục mới tính lượt Timeout)*.`
          : `• **Mức cảnh cáo hiện tại:** Lần **#${payload.strikeCount}/3** (trong 6 giờ qua).`,
        payload.timedOut
          ? `• **Hình phạt:** Tạm khóa chat **${payload.timeoutLabel}** tự động${payload.xpDeducted > 0 ? ` & trừ **-${payload.xpDeducted} EXP** Level Chat` : ''}.`
          : payload.strikeRecorded === false
            ? `• **Lưu ý:** Vui lòng giữ ngôn từ lịch sự; nếu cố tình viết rõ từ tục đủ **3 lần** sẽ bị **Timeout (Khóa chat)** từ 3 đến 15 phút.`
            : `• **Lưu ý:** Nếu tái phạm đủ **3 lần** (hoặc cố tình spam liên tiếp lần 2), hệ thống sẽ tự động **Timeout (Khóa chat)** từ 3 đến 15 phút và trừ EXP Level Chat.`,
      ].join('\n'))
      .setTimestamp();
    await user.send({ embeds: [embed] }).catch(() => {});
  } catch {}
}

async function maybeTriggerDramaSlowmode() {
  // Đã bỏ chế độ hạ nhiệt chat tự động (Auto-Slowmode) theo yêu cầu quản trị
  return false;
}

export function detectSplitMessageToxic(uHistory = [], channelId, modCfg = {}, now = Date.now()) {
  if (!Array.isArray(uHistory) || uHistory.length < 2) return null;
  const sameChannelRecent = uHistory.filter((m) => (
    m
    && m.channelId === channelId
    && now - m.at <= 7_000
    && typeof m.content === 'string'
    && m.content.trim().length > 0
    && m.content.trim().length <= 24
  ));
  if (sameChannelRecent.length < 2) return null;

  const maxWindow = Math.min(4, sameChannelRecent.length);
  for (let win = 2; win <= maxWindow; win += 1) {
    const slice = sameChannelRecent.slice(-win);
    const spaceJoined = slice.map((m) => m.content.trim()).join(' ');
    const ev = toxicEvidence(spaceJoined, modCfg);
    if (ev && ev.confidence >= 0.95) {
      return {
        ...ev,
        evasion: true,
        countsForStrike: false,
        subtype: 'split_message_toxic',
        messageIds: [...new Set(slice.map((m) => m.id))],
        combinedPreview: spaceJoined,
      };
    }

    // Chặn chẻ từng chữ cái rời qua >= 3 tin nhắn liên tiếp ("c" + "ặ" + "c", "d" + "m" + "m")
    if (slice.length >= 3 && slice.every((m) => m.content.trim().length <= 2)) {
      const tightJoined = slice.map((m) => m.content.trim()).join('');
      const tightEv = toxicEvidence(tightJoined, modCfg);
      if (tightEv && tightEv.confidence >= 0.96) {
        return {
          ...tightEv,
          evasion: true,
          countsForStrike: false,
          subtype: 'split_char_toxic',
          messageIds: [...new Set(slice.map((m) => m.id))],
          combinedPreview: tightJoined,
        };
      }
    }
  }

  return null;
}

export async function handleChatWatchdog(message, rawConfig = {}, options = {}) {
  if (!message?.guild || message.author?.bot || message.webhookId || message.system) return false;

  const now = Number.isFinite(options?.now) ? options.now : Date.now();
  sweepExpiredWatchdogState(now);

  const modCfg = normalizeModerationConfig(rawConfig?.moderationConfig || {});
  if (rawConfig?.moderationConfig?.watchdogDisabled === true) return false;
  if (!isWatchdogProtectedChannel(message.channel, message.guild, modCfg, rawConfig)) return false;
  const resolvedMember = await resolveWatchdogMember(message);
  if (isExemptModerator(resolvedMember, rawConfig, modCfg)) return false;

  const guildId = message.guild.id;
  const userId = message.author.id;
  const channelId = message.channelId;
  const content = String(message.content || '');
  const userKey = `${guildId}:${userId}`;
  const channelKey = `${guildId}:${channelId}`;

  // 1. Cập nhật lịch sử tin nhắn của user trong 90s (loại trừ message.id trùng khi user edit tin nhắn)
  const emojiInfo = analyzeEmojis(content, message.stickers?.size || 0);
  const capsInfo = isAllCapsText(content);
  const uHistory = (userMessageHistory.get(userKey) || [])
    .filter((m) => now - m.at <= USER_HISTORY_WINDOW_MS && m.id !== message.id)
    .slice(-24);
  uHistory.push({
    id: message.id,
    channelId,
    content,
    hasSuspiciousMedia: Boolean(message?.attachments?.size > 0),
    hasLinkOrMedia: hasSuspiciousLinkOrMedia(message, content),
    isEmojiOnly: emojiInfo.isEmojiOnly,
    isAllCaps: capsInfo.isCaps,
    at: now,
  });
  userMessageHistory.set(userKey, uHistory);

  // 2. Kiểm tra Ngôn từ Toxic / Chửi bậy trực tiếp & Chẻ câu lách luật ("sv lag thi deo sửa", "sv óc cu]", "thg lol"...)
  const isWarChat = isWarChatChannel(channelId, message.channel?.parentId);
  const singleToxic = isWarChat ? null : toxicEvidence(content, modCfg);
  const toxic = isWarChat
    ? null
    : (singleToxic
      ? { ...singleToxic, messageIds: [message.id] }
      : detectSplitMessageToxic(uHistory, channelId, modCfg, now));

  // 3. Kiểm tra Gạ giao dịch tiền thật trái phép (RMT / VNĐ - SkyBotNet trading_vnd)
  const rmt = !toxic ? rmtEvidence(content) : null;

  // 4. Kiểm tra Spam / Flood / Rải link / Emoji / Caps
  let spam = !toxic && !rmt ? detectSpamViolation(message, uHistory, modCfg, now) : null;

  // 5. Kiểm tra Ping hối rep ticket nhiều lần trên kênh chat chung
  if (!toxic && !rmt && !spam && countMentions(content) > 0 && TICKET_URGE_RE.test(content)) {
    const pingHistory = (ticketPingNotices.get(userKey) || []).filter((ts) => now - ts <= TICKET_PING_WINDOW_MS);
    pingHistory.push(now);
    ticketPingNotices.set(userKey, pingHistory);
    if (pingHistory.length >= 2) {
      spam = {
        category: 'spam',
        subtype: 'ticket_ping_spam',
        severity: 'medium',
        reason: 'Liên tục ping Staff / hối rep ticket trên kênh chat chung.',
        messageIds: [message.id],
      };
    } else {
      try {
        const remind = await message.channel.send(
          `🎫 <@${userId}> Bạn vui lòng đợi phản hồi trực tiếp bên trong kênh **Ticket** nhé, hạn chế ping hối Staff nhiều lần tại kênh chat chung!`
        ).catch(() => null);
        if (remind) setTimeout(() => remind.delete().catch(() => {}), 12_000).unref?.();
      } catch {}
    }
  }

  const violation = toxic || rmt || spam;
  if (!violation) {
    const cooldownResult = await enforceUnverifiedChatCooldown(message, resolvedMember, modCfg, uHistory, userKey, now, options);
    if (cooldownResult.limited) return true;

    // Cập nhật lịch sử kênh để theo dõi war/drama & làm ngữ cảnh cho AI Watchdog (giới hạn 35 tin gần nhất)
    const authorName = message.member?.displayName || message.author?.displayName || message.author?.username || userId;
    const cHistory = (channelMessageHistory.get(channelKey) || [])
      .filter((m) => now - m.at <= USER_HISTORY_WINDOW_MS && m.id !== message.id)
      .slice(-34);
    cHistory.push({ id: message.id, userId, authorName, content, at: now });
    channelMessageHistory.set(channelKey, cHistory);

    const triggeredWar = isWarChat ? false : await maybeTriggerDramaSlowmode(message.channel, message.guild, modCfg, cHistory, now);

    // Tầng 2 (SkyBotNet Context-Aware Batch AI): chỉ đẩy vào lô 5s khi được bật và qua bộ lọc sơ bộ tiết kiệm token
    const allowAiInEnv = process.env.NODE_ENV !== 'test' || options?.enableAiBatchInTest === true;
    const aiAllowed = allowAiInEnv
      && !isWarChat
      && !triggeredWar
      && modCfg.antiToxicEnabled !== false
      && modCfg.aiWatchdogEnabled !== false
      && rawConfig?.aiAdminOnly === false;

    if (aiAllowed && shouldEnqueueForAiWatchdog(content, cHistory, now)) {
      enqueueWatchdogAiCandidate({
        message,
        guildId,
        channelId,
        channelName: message.channel?.name || 'chat',
        userId,
        userTag: message.author?.tag || message.author?.username || userId,
        authorName,
        content,
        at: now,
        modCfg,
        rawConfig,
      }, options);
    }

    return false;
  }

  return enforceWatchdogViolation(message, modCfg, violation, { now });
}

export function shouldEnqueueForAiWatchdog(content = '', cHistory = [], now = Date.now()) {
  const trimmed = String(content || '').trim();
  if (trimmed.length < 4) return false;
  if (/^[/!.]/.test(trimmed)) return false;
  if (/^[\s.\-/|·•]{4,140}$/.test(trimmed)) return false;
  if (CASUAL_SINGLE_WORD_RE.test(trimmed)) return false;
  // Giao dịch xu/vật phẩm in-game thuần túy hoặc nhắc server chính chủ không có link ngoài -> không cần gọi AI
  if (looksLikeInGameOnlyTrade(trimmed) && !rmtEvidence(trimmed)) return false;
  if (looksLikeOfficialServerMention(trimmed) && !looksLikeExternalAdOrLink(trimmed) && !toxicEvidence(trimmed)) return false;

  const emojiStats = analyzeEmojis(trimmed, 0);
  if (emojiStats.isEmojiOnly) return false;

  if (AI_SIGNAL_RE.test(trimmed)) return true;

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;

  const activeUsers = new Set(
    (Array.isArray(cHistory) ? cHistory : [])
      .filter((m) => m && now - m.at <= 45_000 && m.userId)
      .map((m) => m.userId),
  );
  if (activeUsers.size >= 2) return true;

  return words.length >= 4;
}

function enqueueWatchdogAiCandidate(entry, options = {}) {
  const existingIdx = pendingAiMessages.findIndex((item) => item.id === entry.message.id);
  const queued = {
    id: entry.message.id,
    ...entry,
  };
  if (existingIdx !== -1) {
    pendingAiMessages[existingIdx] = queued;
  } else {
    if (pendingAiMessages.length >= AI_QUEUE_MAX_SIZE) {
      pendingAiMessages.shift();
    }
    pendingAiMessages.push(queued);
    watchdogRuntimeStats.messagesQueued += 1;
  }

  if (options?.autoSchedule === false) return;

  if (pendingAiMessages.length >= AI_BATCH_MAX_SIZE) {
    if (aiBatchTimer) {
      clearTimeout(aiBatchTimer);
      aiBatchTimer = null;
    }
    flushWatchdogAiBatchNow().catch(() => {});
    return;
  }

  if (!aiBatchTimer) {
    aiBatchTimer = setTimeout(() => {
      aiBatchTimer = null;
      flushWatchdogAiBatchNow().catch(() => {});
    }, AI_BATCH_INTERVAL_MS);
    aiBatchTimer.unref?.();
  }
}

export async function flushWatchdogAiBatchNow({ clientApi = apiClient } = {}) {
  if (aiFlushInFlight) {
    await aiFlushInFlight;
  }
  if (pendingAiMessages.length === 0) {
    return { skipped: 'empty_queue', processed: 0, flagged: 0 };
  }

  const runFlush = async () => {
    const batch = pendingAiMessages.splice(0, AI_BATCH_MAX_SIZE);
    if (batch.length === 0) return { skipped: 'empty_queue', processed: 0, flagged: 0 };

    const first = batch[0];
    const guildId = first.guildId;
    const contextByChannel = {};
    const entryById = new Map();
    const requestMessages = [];

    for (const item of batch) {
      entryById.set(item.id, item);
      requestMessages.push({
        id: item.id,
        channelId: item.channelId,
        channelName: item.channelName,
        userId: item.userId,
        authorName: item.authorName,
        content: item.content,
      });

      if (!contextByChannel[item.channelId]) {
        const chKey = `${item.guildId}:${item.channelId}`;
        const history = channelMessageHistory.get(chKey) || [];
        contextByChannel[item.channelId] = history.slice(-20).map((ctx) => ({
          id: ctx.id,
          userId: ctx.userId,
          authorName: ctx.authorName || ctx.userId,
          content: ctx.content,
        }));
      }
    }

    let data = null;
    try {
      const resp = await clientApi.post('/api/intelligence/bot/watchdog-classify', {
        mode: 'batch',
        guildId,
        messages: requestMessages,
        contextByChannel,
      }, { timeout: 22_000 });
      data = resp?.data?.data || null;
    } catch (error) {
      watchdogRuntimeStats.lastError = error?.message || 'Watchdog AI request failed';
      watchdogRuntimeStats.lastRunAt = new Date().toISOString();
      logger.warn(`[Watchdog AI] Lỗi gọi batch classifier: ${watchdogRuntimeStats.lastError}`);
      return { skipped: 'request_failed', processed: batch.length, flagged: 0 };
    }

    watchdogRuntimeStats.batchesRun += 1;
    watchdogRuntimeStats.messagesClassified += requestMessages.length;
    watchdogRuntimeStats.lastRunAt = new Date().toISOString();
    if (data?.provider) watchdogRuntimeStats.lastProvider = data.provider;
    if (data?.model) watchdogRuntimeStats.lastModel = data.model;
    if (Number.isFinite(Number(data?.latencyMs))) watchdogRuntimeStats.lastLatencyMs = Number(data.latencyMs);
    watchdogRuntimeStats.lastError = data?.error || null;

    const classifications = Array.isArray(data?.classifications) ? data.classifications : [];
    let flaggedCount = 0;

    for (const cls of classifications) {
      const entry = entryById.get(String(cls?.id || ''));
      if (!entry) continue;

      const minConf = entry.modCfg?.aiWatchdogMinConfidence ?? 0.90;
      const strikeConf = entry.modCfg?.aiWatchdogStrikeConfidence ?? 0.96;
      const confidence = Number(cls.confidence) || 0;
      const rawCat = String(cls.category || 'clean').toLowerCase();
      if (rawCat === 'clean' || confidence < minConf) continue;

      if (rawCat === 'drama') {
        const chKey = `${entry.guildId}:${entry.channelId}`;
        const activated = await maybeTriggerDramaSlowmode(
          entry.message.channel,
          entry.message.guild,
          entry.modCfg,
          channelMessageHistory.get(chKey) || [],
          Date.now(),
          true,
        );
        if (activated) {
          flaggedCount += 1;
          watchdogRuntimeStats.dramaTriggeredByAi += 1;
          watchdogRuntimeStats.aiViolationsCaught += 1;
        }
        continue;
      }

      const mappedCategory = rawCat === 'trading_vnd' ? 'rmt' : rawCat;
      if (!['toxic', 'rmt', 'spam'].includes(mappedCategory)) continue;
      // Nerf quảng cáo AI: cần độ tin cậy rất cao (>= 0.96) và nếu không có link ngoài/scam thì bỏ qua (tránh bắt oan is7mc.net hoặc ảnh)
      if (mappedCategory === 'spam') {
        const allowedInvites = Array.isArray(entry.modCfg?.allowedInviteCodes) ? entry.modCfg.allowedInviteCodes : [];
        if (confidence < Math.max(minConf, 0.96)) continue;
        if (!looksLikeExternalAdOrLink(entry.content, allowedInvites) && !scamEvidence(entry.content)) continue;
      }

      const shouldDelete = mappedCategory === 'toxic'
        ? entry.modCfg?.autoDeleteToxic !== false
        : mappedCategory === 'spam'
          ? entry.modCfg?.autoDeleteSpam !== false
          : true;
      const countsForStrike = confidence >= strikeConf;
      const aiViolation = {
        category: mappedCategory,
        severity: confidence >= 0.9 ? 'critical' : 'high',
        reason: cls.reason || `AI phát hiện vi phạm ${mappedCategory} trong ngữ cảnh hội thoại.`,
        messageIds: [entry.id],
        countsForStrike,
        evasion: !countsForStrike,
        combinedPreview: entry.content,
      };

      const handled = await enforceWatchdogViolation(entry.message, entry.modCfg, aiViolation, {
        now: Date.now(),
        shouldDelete,
        aiMeta: {
          provider: data?.provider || 'ai',
          model: data?.model || 'model',
          confidence,
        },
      });
      if (handled) {
        flaggedCount += 1;
        watchdogRuntimeStats.aiViolationsCaught += 1;
      }
    }

    return {
      skipped: data?.skipped || null,
      provider: data?.provider || null,
      model: data?.model || null,
      processed: batch.length,
      flagged: flaggedCount,
    };
  };

  aiFlushInFlight = runFlush();
  try {
    return await aiFlushInFlight;
  } finally {
    aiFlushInFlight = null;
    if (pendingAiMessages.length > 0 && !aiBatchTimer && process.env.NODE_ENV !== 'test') {
      aiBatchTimer = setTimeout(() => {
        aiBatchTimer = null;
        flushWatchdogAiBatchNow().catch(() => {});
      }, AI_BATCH_INTERVAL_MS);
      aiBatchTimer.unref?.();
    }
  }
}

async function enforceWatchdogViolation(message, modCfg, violation, {
  now = Date.now(),
  aiMeta = null,
  shouldDelete = true,
} = {}) {
  const guildId = message.guild.id;
  const userId = message.author.id;
  const channelId = message.channelId;
  const content = String(message.content || '');
  const userKey = `${guildId}:${userId}`;

  // 6. Thực thi xóa tin nhắn vi phạm ngay lập tức
  if (shouldDelete) {
    await deleteViolatingMessages(
      message,
      violation.messageIds || [message.id],
      violation.allHistory || null
    );
  }

  // Loại bỏ các tin nhắn đã xử lý khỏi bộ nhớ đệm lịch sử để tránh tính trùng
  const deletedSet = new Set(violation.messageIds || [message.id]);
  userMessageHistory.set(
    userKey,
    (userMessageHistory.get(userKey) || []).filter((m) => !deletedSet.has(m.id))
  );

  // Nếu là tin nhắn dư thừa bay tới trong vòng 1.5s ngay sau khi vừa xử lý 1 đợt spam burst,
  // chỉ xóa sạch tin nhắn mà không tính đúp thêm lần cảnh cáo mới.
  if (violation.category === 'spam') {
    const prevSpamAt = lastSpamBurstAt.get(userKey) || 0;
    if (now - prevSpamAt < SPAM_COALESCE_WINDOW_MS) {
      return true;
    }
    lastSpamBurstAt.set(userKey, now);
  }

  // 7. Ghi nhận mức độ vi phạm & kiểm tra Auto-Timeout (3p -> 6p -> 15p) + Trừ XP phạt
  // Chính sách nhân từ: Các từ lách luật / viết tắt / không dấu / độ tin cậy AI trung bình chỉ xóa + nhắc nhở,
  // chỉ viết rõ từ tục hoặc vi phạm độ tin cậy cao mới tính lượt Timeout.
  const shouldCountStrike = aiMeta
    ? violation.countsForStrike === true
    : (violation.category !== 'toxic' || violation.countsForStrike === true);
  const strikeRecorded = shouldCountStrike;
  const penalty = shouldCountStrike
    ? recordUserViolation(guildId, userId, violation.category, violation.reason, now)
    : {
        count: getCurrentViolationCount(guildId, userId, now),
        spamCount: 0,
        timeoutMs: 0,
        timeoutLabel: null,
        xpPenalty: 0,
      };
  let timedOut = false;
  let xpDeducted = 0;

  if (penalty.timeoutMs > 0) {
    const targetMember = message.member || await message.guild.members?.fetch?.(userId).catch(() => null);
    if (targetMember?.moderatable) {
      const currentDisabledUntil = Number(targetMember.communicationDisabledUntilTimestamp || 0);
      const desiredUntil = now + penalty.timeoutMs;
      if (desiredUntil > currentDisabledUntil) {
        try {
          await targetMember.timeout(
            penalty.timeoutMs,
            `[Watchdog] ${violation.reason} (Vi phạm lần #${penalty.count})`
          );
          timedOut = true;
        } catch (error) {
          logger.warn(`[Watchdog] Không thể timeout ${userId}: ${error.message}`);
        }
      }
    }
    if (penalty.xpPenalty > 0) {
      try {
        const res = await deductChatPenaltyExperience({
          guildId,
          userId,
          penaltyExperience: penalty.xpPenalty,
        });
        xpDeducted = res?.deducted || 0;
      } catch (error) {
        logger.warn(`[Watchdog] Không thể trừ XP phạt cho ${userId}: ${error.message}`);
      }
    }
  }

  // 8. Gửi thông báo cảnh cáo / Auto-Timeout tại kênh (tự động thu hồi sau 10s để không làm rác kênh chat)
  const lastWarnAt = warnCooldowns.get(userKey) || 0;
  if (timedOut || now - lastWarnAt >= WARN_NOTICE_COOLDOWN_MS) {
    warnCooldowns.set(userKey, now);
    try {
      if (timedOut) {
        const timeoutEmbed = new EmbedBuilder()
          .setColor(0xED4245)
          .setTitle('⏰ Auto Timeout • Vi Phạm Nội Quy Kênh Chat')
          .setDescription(
            [
              `<@${userId}> đã bị **tạm khóa chat (${penalty.timeoutLabel})** tự động.`,
              `• **Lý do:** ${violation.reason}`,
              `• **Tái phạm:** Lần thứ **#${penalty.count}** trong 6 giờ qua.`,
              xpDeducted > 0 ? `• **Trừ điểm Level Chat:** \`-${xpDeducted} EXP\`` : '',
            ].filter(Boolean).join('\n')
          )
          .setFooter({
            text: aiMeta?.provider
              ? `SkyBotNet AI Watchdog (${aiMeta.provider}/${aiMeta.model || 'AI'}) • iS7mc.net`
              : 'Hệ thống bảo vệ kênh chat tự động • iS7mc.net',
          });

        const notice = await message.channel.send({ embeds: [timeoutEmbed] }).catch(() => null);
        if (notice) {
          setTimeout(() => notice.delete().catch(() => {}), 15_000).unref?.();
        }
      } else {
        const isToxic = violation.category === 'toxic';
        const isRmt = violation.category === 'rmt';
        const headline = isToxic
          ? 'Vui lòng giữ lịch sự, không chửi thề / xúc phạm trong kênh chat!'
          : isRmt
            ? 'Nghiêm cấm gạ giao dịch / mua bán bằng tiền thật (RMT/VNĐ) tại kênh chat!'
            : 'Vui lòng không spam, chẻ câu hoặc gửi tin nhắn dồn dập!';
        const warnEmbed = new EmbedBuilder()
          .setColor(0xFEE75C)
          .setDescription(
            strikeRecorded
              ? (
                  `🛡️ <@${userId}> **${headline}**\n` +
                  `> • **Vi phạm:** ${violation.reason}\n` +
                  `> • **Cảnh cáo:** Lần **#${penalty.count}/3** *(Đạt 3 lần vi phạm hoặc cố tình spam liên tiếp sẽ bị **Timeout khóa chat & trừ EXP**)*`
                )
              : (
                  `🛡️ <@${userId}> **${headline}**\n` +
                  `> • **Vi phạm:** ${violation.reason}\n` +
                  `> • Đã thu hồi tin nhắn nhắc nhở *(Từ lách/viết tắt không cộng lượt khóa chat — hiện tại: **${penalty.count}/3**; chỉ viết rõ từ tục mới tính lượt Timeout)*`
                )
          );
        if (aiMeta?.provider) {
          warnEmbed.setFooter({
            text: `SkyBotNet AI • ${aiMeta.provider}/${aiMeta.model || 'AI'} (${Math.round(Number(aiMeta.confidence || 0) * 100)}%)`,
          });
        }

        const notice = await message.channel.send({ embeds: [warnEmbed] }).catch(() => null);
        if (notice) {
          setTimeout(() => notice.delete().catch(() => {}), 10_000).unref?.();
        }
      }
    } catch {}
  }

  // 9. Gửi DM nhắc nhở trực tiếp cho người vi phạm & ghi log về #log-chat
  await Promise.allSettled([
    sendUserDmNotice(message.author, {
      channelId,
      reason: violation.reason,
      strikeCount: penalty.count,
      strikeRecorded,
      timedOut,
      timeoutLabel: penalty.timeoutLabel,
      xpDeducted,
    }),
    sendModerationLog(message.guild, modCfg, {
      userId,
      userTag: message.author?.tag || message.author?.username || userId,
      channelId,
      category: violation.category,
      reason: violation.reason,
      strikeCount: penalty.count,
      strikeRecorded,
      timedOut,
      timeoutLabel: penalty.timeoutLabel,
      xpDeducted,
      contentPreview: violation.combinedPreview || content,
      aiMeta,
    }),
  ]);

  return true;
}
