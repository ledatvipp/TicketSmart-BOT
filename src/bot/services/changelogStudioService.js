import crypto from 'node:crypto';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { normalizeDiscordEmbedMarkdown } from '../../lib/discord.js';
import apiClient from '../utils/api.js';

const STUDIO_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 giờ
const STUDIO_MAX_SESSIONS = 100;
const PUBLIC_STATE_TTL_MS = 30 * 60 * 1000; // 30 phút
const PUBLIC_MAX_STATES = 200;
const ADMIN_DM_CACHE_TTL_MS = 60 * 1000;
const MAX_BANNER_BYTES = 5 * 1024 * 1024;
const AUTOCOMPLETE_CLUSTERS_DEFAULT = ['Skyblock', 'SkyFree', 'SMP', 'Survival', 'OneBlock', 'BoxPvP', 'Lobby', 'Toàn Server'];

export const CA_CON_ROLE_ID = '1390328557066256455';
export const DEFAULT_CHANGELOG_MENTION = process.env.CHANGELOG_DEFAULT_MENTION || `<@&${CA_CON_ROLE_ID}>`;
export const CHANGELOG_IMAGE_SOURCE_CHANNEL_ID =
  process.env.CHANGELOG_IMAGE_SOURCE_CHANNEL_ID || '1390995261177987086';
export const MAX_CHANGELOG_IMAGES = 5;

const studioSessions = new Map();
const publicUpdatesStates = new Map();
const adminDmCache = {
  expiresAt: 0,
  ids: new Set(),
};
const autocompleteCache = new Map();

const ANNOUNCEMENT_CHANNEL_RE = /changelog|update|log[-_.\s﹒]*update|update[-_.\s﹒]*log|cap[-_.\s﹒]*nhat|thong[-_.\s﹒]*bao|tin[-_.\s﹒]*tuc|announce/i;
const ALLOWED_IMAGE_MIME_RE = /^image\/(png|jpe?g|webp|gif)$/i;
const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)(?:\?.*)?$/i;

const SMALL_CAPS_MAP = Object.freeze({
  ᴀ: 'a',
  ʙ: 'b',
  ᴄ: 'c',
  ᴅ: 'd',
  ᴇ: 'e',
  ꜰ: 'f',
  ɢ: 'g',
  ʜ: 'h',
  ɪ: 'i',
  ᴊ: 'j',
  ᴋ: 'k',
  ʟ: 'l',
  ᴍ: 'm',
  ɴ: 'n',
  ᴏ: 'o',
  ᴘ: 'p',
  ǫ: 'q',
  ʀ: 'r',
  ꜱ: 's',
  ᴛ: 't',
  ᴜ: 'u',
  ᴠ: 'v',
  ᴡ: 'w',
  ʏ: 'y',
  ᴢ: 'z',
});

/**
 * Chuẩn hóa chuỗi an toàn cho Discord REST API: loại bỏ ký tự điều khiển và không bao giờ cắt đôi Surrogate Pair.
 */
export function sanitizeDiscordText(value, maxLen = 0, { trim = true } = {}) {
  let str = String(value ?? '');
  if (typeof str.toWellFormed === 'function') {
    str = str.toWellFormed();
  }
  str = str
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  if (trim) str = str.trim();
  if (!maxLen || maxLen <= 0 || str.length <= maxLen) return str;

  if (maxLen === 1) {
    const firstCp = Array.from(str)[0] || '';
    return firstCp.length <= 1 ? firstCp : '…';
  }

  let acc = '';
  for (const cp of Array.from(str)) {
    if (acc.length + cp.length > maxLen - 1) {
      return `${acc.trimEnd()}…`;
    }
    acc += cp;
  }
  return acc;
}

export function foldChannelSearchText(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡʏᴢ]/g, (ch) => SMALL_CAPS_MAP[ch] || ch)
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

export function todayVersionTag(date = new Date()) {
  return `v${date.toISOString().slice(2, 10).replace(/-/g, '.')}`;
}

/**
 * Header X-Bot-Actor giúp API ghi nhận đúng Admin đang thao tác trên Discord.
 * Escape toàn bộ ký tự ngoài ASCII (U+0020..U+007E) sang \uXXXX để header HTTP luôn thuần US-ASCII.
 */
export function buildBotActorHeaders(user) {
  if (!user) return {};
  const discordId = String(user.id || '').trim();
  const username = sanitizeDiscordText(user.displayName || user.globalName || user.username || 'Admin', 80) || 'Admin';
  const payload = JSON.stringify({
    discordId,
    username,
    isAdmin: true,
  }).replace(/[^\x20-\x7E]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

  return {
    'X-Bot-Actor': payload,
  };
}

export function invalidateAdminDmCache() {
  adminDmCache.expiresAt = 0;
  adminDmCache.ids.clear();
}

export function resetAdminCacheForTest() {
  invalidateAdminDmCache();
}

export function resetAutocompleteCacheForTest() {
  autocompleteCache.clear();
}

export function clearStudioSessionsForTest() {
  studioSessions.clear();
  publicUpdatesStates.clear();
}

function hasGuildAdminPermission(member, guild) {
  if (!member) return false;
  const memberId = String(member.id || member.user?.id || '');
  if (guild?.ownerId && memberId && String(guild.ownerId) === memberId) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.ManageGuild)) return true;
  return false;
}

function resolvePrimaryGuild(client, fallbackGuild = null) {
  const guildsCache = client?.guilds?.cache;
  return (
    (process.env.GUILD_ID && guildsCache?.get?.(process.env.GUILD_ID)) ||
    guildsCache?.first?.() ||
    client?.guilds?.first?.() ||
    guildsCache?.values?.().next?.().value ||
    fallbackGuild ||
    null
  );
}

/**
 * Xác thực quyền Admin an toàn cho cả thao tác trong Guild lẫn Discord DM (hỗ trợ cả Sub-Admin thêm qua /changelog lich-nhac).
 */
export async function verifyChangelogAdmin(interaction, { clientApi = apiClient } = {}) {
  if (!interaction?.user?.id) return false;
  const userId = String(interaction.user.id);

  const isGuildContext =
    typeof interaction.inGuild === 'function' ? interaction.inGuild() : Boolean(interaction.guildId);

  if (isGuildContext && interaction.member && hasGuildAdminPermission(interaction.member, interaction.guild)) {
    return true;
  }

  // 1. Kiểm tra quyền trên Guild chính của Bot (áp dụng cho cả DM và fallback Guild)
  const guild = resolvePrimaryGuild(interaction.client, interaction.guild || null);

  if (guild) {
    if (guild.ownerId && String(guild.ownerId) === userId) return true;
    const cachedMember = guild.members?.cache?.get?.(userId);
    if (hasGuildAdminPermission(cachedMember, guild)) return true;

    if (typeof guild.members?.fetch === 'function') {
      const fetchedMember = await guild.members.fetch(userId).catch(() => null);
      if (hasGuildAdminPermission(fetchedMember, guild)) return true;
    }
  }

  // 2. Fallback qua danh sách Admin/Sub-Admin đã cấu hình ở Backend (Staff ADMIN + Guild Owner/Admin + Custom ID)
  const now = Date.now();
  if (adminDmCache.expiresAt > now && adminDmCache.ids.size > 0) {
    return adminDmCache.ids.has(userId);
  }

  try {
    const resp = await clientApi.get('/api/changelogs/schedule/config', {
      timeout: 8000,
      headers: buildBotActorHeaders(interaction.user),
    });
    const admins = resp?.data?.data?.admins;
    if (Array.isArray(admins)) {
      adminDmCache.ids = new Set(admins.map((a) => String(a?.discordId || '').trim()).filter(Boolean));
      adminDmCache.expiresAt = now + ADMIN_DM_CACHE_TTL_MS;
      return adminDmCache.ids.has(userId);
    }
  } catch {
    // Bỏ qua nếu API tạm gián đoạn; tiếp tục kiểm tra cache cũ nếu có
    if (adminDmCache.ids.has(userId)) return true;
  }

  return false;
}

export function parseChangelogTags(rawTags) {
  if (!rawTags) return [];
  if (Array.isArray(rawTags)) return rawTags.map((t) => String(t || '').trim()).filter(Boolean);
  if (typeof rawTags === 'string' && rawTags.trim()) {
    try {
      const parsed = JSON.parse(rawTags);
      if (Array.isArray(parsed)) return parsed.map((t) => String(t || '').trim()).filter(Boolean);
    } catch {
      return rawTags.split(',').map((t) => t.trim()).filter(Boolean);
    }
  }
  return [];
}

export function extractClusterLabels(draft) {
  if (!draft) return [];
  const tags = parseChangelogTags(draft.tags);

  const fromTags = tags
    .filter((t) => /^(?:cụm|cluster)\s*:/i.test(t))
    .map((t) => t.replace(/^(?:cụm|cluster)\s*:\s*/i, '').trim())
    .filter(Boolean);
  if (fromTags.length) return fromTags;

  const titleMatch = String(draft.title || '').match(/^\[([^\]]+)\]/);
  if (titleMatch?.[1]?.trim()) return [titleMatch[1].trim()];
  return [];
}

function cleanClusterDraftBody(draft) {
  let text = String(draft?.content || draft?.rawNotes || '').trim();
  if (!text) return '';
  // Bỏ dòng tiêu đề cụm đầu tiên do recordBotChangelog tự thêm để tránh lặp lại tên cụm
  const lines = text.split('\n');
  if (lines.length > 1 && (/^###\s*🌐\s*Cụm\s*:/i.test(lines[0]) || /^##\s*🌐\s+/.test(lines[0]))) {
    text = lines.slice(1).join('\n').trim();
  }
  return text;
}

/**
 * Định dạng tiêu đề hạng mục con trong Broadcast Embed (Discord chỉ hỗ trợ tối đa H3 `###`, không dùng `####`).
 */
export function formatChangelogSubheading(title, version = '') {
  const cleanTitle =
    String(title || 'Cập nhật mới')
      .replace(/[\r\n]+/g, ' ')
      .replace(/^#{1,6}\s*/, '')
      .replace(/\*\*/g, '')
      .trim() || 'Cập nhật mới';
  const cleanVersion = String(version || '').replace(/[\r\n]+/g, ' ').trim();
  const verTag = cleanVersion ? ` (${cleanVersion})` : '';
  return `🔹 **${cleanTitle}**${verTag}`;
}

/**
 * Gom các bản nháp (DRAFT) thành một bản nháp Broadcast hoàn chỉnh phân theo từng Cụm.
 */
export function composeClusterBroadcastDraft(drafts = [], { currentVersion = '', currentTitle = '' } = {}) {
  const chosen = Array.isArray(drafts) ? drafts.filter(Boolean) : [];
  if (!chosen.length) {
    return {
      version: currentVersion || todayVersionTag(),
      title: currentTitle || 'Tổng Hợp Bản Cập Nhật Hệ Thống',
      category: 'FEATURE',
      summary: '',
      content: '',
      clusterNames: [],
    };
  }

  const versions = [...new Set(chosen.map((d) => String(d.version || '').trim()).filter(Boolean))];
  const version =
    currentVersion && String(currentVersion).trim()
      ? String(currentVersion).trim()
      : chosen.length === 1
        ? versions[0] || todayVersionTag()
        : versions.length === 1
          ? versions[0]
          : todayVersionTag();

  const byCluster = new Map();
  for (const draft of chosen) {
    const clusters = extractClusterLabels(draft);
    const groupKey = clusters.length ? clusters.join(' & ') : 'Toàn Server / Chung';
    if (!byCluster.has(groupKey)) byCluster.set(groupKey, []);
    byCluster.get(groupKey).push(draft);
  }

  const clusterNames = [...byCluster.keys()];
  let title = currentTitle && String(currentTitle).trim() ? String(currentTitle).trim() : '';
  if (!title) {
    if (chosen.length === 1) {
      title = String(chosen[0].title || 'Bản Cập Nhật Hệ Thống').trim();
    } else {
      title = `Tổng Hợp Cập Nhật Các Cụm (${clusterNames.join(', ')})`.slice(0, 150);
    }
  }

  const sections = [];
  for (const [clusterName, list] of byCluster.entries()) {
    const itemsText = list
      .map((d) => {
        const body = normalizeDiscordEmbedMarkdown(cleanClusterDraftBody(d));
        const subheading = formatChangelogSubheading(d.title, d.version);
        return body ? `${subheading}\n${body}` : subheading;
      })
      .join('\n\n');
    sections.push(`## 🌐 ${clusterName}\n${itemsText}`);
  }

  const categories = [...new Set(chosen.map((d) => String(d.category || 'FEATURE').toUpperCase()))];
  const category = categories.length === 1 ? categories[0] : 'FEATURE';

  const summary =
    chosen.length === 1
      ? `Cập nhật ${version}: ${chosen[0].title}.`.slice(0, 300)
      : `Tổng hợp ${chosen.length} hạng mục cập nhật (${version}) cho các cụm: ${clusterNames.join(', ')}.`.slice(0, 300);

  return {
    version,
    title,
    category,
    summary,
    content: sections.join('\n\n'),
    clusterNames,
  };
}

/**
 * Chuyển đổi ảnh đính kèm từ Discord Slash Command sang Data URL để ghim vĩnh viễn khi Broadcast.
 */
export async function resolveAttachmentBanner(attachment, { fetchImpl = globalThis.fetch } = {}) {
  if (!attachment?.url) return null;

  const contentType = String(attachment.contentType || '').split(';')[0].trim().toLowerCase();
  const fileName = String(attachment.name || 'changelog_banner.png').trim();
  const size = Number(attachment.size || 0);

  if (!ALLOWED_IMAGE_MIME_RE.test(contentType) && !ALLOWED_IMAGE_EXT_RE.test(fileName)) {
    throw new Error('Ảnh banner chỉ hỗ trợ định dạng PNG, JPG, WEBP hoặc GIF.');
  }
  if (size > MAX_BANNER_BYTES) {
    throw new Error('Kích thước ảnh banner tối đa 5MB.');
  }

  const res = await fetchImpl(attachment.url);
  if (!res.ok) {
    throw new Error(`Không thể tải ảnh banner đính kèm (HTTP ${res.status}).`);
  }

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length === 0 || buffer.length > MAX_BANNER_BYTES) {
    throw new Error('Dung lượng ảnh banner không hợp lệ hoặc vượt quá 5MB.');
  }

  let resolvedMime = contentType;
  if (!ALLOWED_IMAGE_MIME_RE.test(resolvedMime)) {
    const ext = fileName.split('.').pop()?.toLowerCase() || 'png';
    resolvedMime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  } else if (resolvedMime === 'image/jpg') {
    resolvedMime = 'image/jpeg';
  }

  return {
    imageFile: `data:${resolvedMime};base64,${buffer.toString('base64')}`,
    previewUrl: attachment.url,
    fileName,
  };
}

function isSupportedImageAttachment(attachment) {
  if (!attachment?.url) return false;
  const contentType = String(attachment.contentType || '').split(';')[0].trim().toLowerCase();
  const fileName = String(attachment.name || '').trim();
  const size = Number(attachment.size || 0);
  if (size > MAX_BANNER_BYTES) return false;
  return ALLOWED_IMAGE_MIME_RE.test(contentType) || ALLOWED_IMAGE_EXT_RE.test(fileName);
}

async function resolveDiscordChannelById(client, channelId) {
  const cid = String(channelId || '').trim();
  if (!client || !/^\d{15,22}$/.test(cid)) return null;

  let channel = client.channels?.cache?.get?.(cid) || null;
  if (!channel && typeof client.channels?.fetch === 'function') {
    channel = await client.channels.fetch(cid).catch(() => null);
  }
  if (!channel) {
    const guild = resolvePrimaryGuild(client, null);
    channel = guild?.channels?.cache?.get?.(cid) || null;
    if (!channel && typeof guild?.channels?.fetch === 'function') {
      channel = await guild.channels.fetch(cid).catch(() => null);
    }
  }
  return channel;
}

/**
 * Quét các ảnh đính kèm mới nhất từ kênh kho ảnh Changelog (mặc định 1390995261177987086).
 */
export async function listChannelBannerImages(
  client,
  { channelId = CHANGELOG_IMAGE_SOURCE_CHANNEL_ID, limit = 25, fetchLimit = 50 } = {},
) {
  const channel = await resolveDiscordChannelById(client, channelId);
  if (!channel || typeof channel.messages?.fetch !== 'function') {
    throw new Error(`Không truy cập được kênh kho ảnh <#${channelId}> (kiểm tra quyền xem kênh & đọc lịch sử tin nhắn của Bot).`);
  }

  const messagesCollection = await channel.messages.fetch({ limit: Math.min(100, Math.max(10, fetchLimit)) });
  const messages = [...(messagesCollection?.values?.() || messagesCollection || [])]
    .filter(Boolean)
    .sort((a, b) => Number(b.createdTimestamp || 0) - Number(a.createdTimestamp || 0));

  const images = [];
  for (const msg of messages) {
    const attachments = msg.attachments ? [...(msg.attachments.values?.() || msg.attachments)] : [];
    const caption = sanitizeDiscordText(String(msg.content || '').replace(/\s+/g, ' '), 80, { trim: true });
    const authorName = sanitizeDiscordText(
      msg.member?.displayName || msg.author?.globalName || msg.author?.username || 'Admin',
      40,
      { trim: true },
    );

    for (const att of attachments) {
      if (!isSupportedImageAttachment(att)) continue;
      images.push({
        id: `${msg.id}_${att.id || images.length}`,
        messageId: String(msg.id),
        attachmentId: String(att.id || ''),
        fileName: sanitizeDiscordText(att.name || 'image.png', 80, { trim: true }) || 'image.png',
        url: String(att.url),
        contentType: String(att.contentType || ''),
        size: Number(att.size || 0),
        caption,
        authorName,
        createdTimestamp: Number(msg.createdTimestamp || 0),
      });
      if (images.length >= Math.min(25, Math.max(1, limit))) {
        return images;
      }
    }
  }

  return images;
}

/**
 * Tải một ảnh cụ thể từ kênh kho ảnh Discord (`moi`/`latest`, `messageId`, `messageId_attachmentId` hoặc link tin nhắn Discord).
 */
export async function resolveChannelBannerImage(
  client,
  selector = 'latest',
  { channelId = CHANGELOG_IMAGE_SOURCE_CHANNEL_ID, fetchImpl = globalThis.fetch } = {},
) {
  const raw = String(selector || 'latest').trim();
  let targetChannelId = channelId;
  let targetMessageId = '';
  let targetAttachmentId = '';

  const discordLinkMatch = raw.match(/discord(?:app)?\.com\/channels\/\d+\/(\d{15,22})\/(\d{15,22})/i);
  if (discordLinkMatch) {
    targetChannelId = discordLinkMatch[1];
    targetMessageId = discordLinkMatch[2];
  } else if (/^\d{15,22}_\d{1,25}$/.test(raw)) {
    [targetMessageId, targetAttachmentId] = raw.split('_');
  } else if (/^\d{15,22}$/.test(raw)) {
    targetMessageId = raw;
  }

  if (targetMessageId) {
    const channel = await resolveDiscordChannelById(client, targetChannelId);
    if (!channel || typeof channel.messages?.fetch !== 'function') {
      throw new Error(`Không truy cập được kênh ảnh <#${targetChannelId}>.`);
    }
    const msg = await channel.messages.fetch(targetMessageId).catch(() => null);
    if (!msg) {
      throw new Error(`Không tìm thấy tin nhắn \`${targetMessageId}\` trong kênh <#${targetChannelId}>.`);
    }
    const attachments = msg.attachments ? [...(msg.attachments.values?.() || msg.attachments)] : [];
    const chosen = targetAttachmentId
      ? attachments.find((a) => String(a.id) === targetAttachmentId && isSupportedImageAttachment(a))
      : attachments.find((a) => isSupportedImageAttachment(a));
    if (!chosen) {
      throw new Error(`Tin nhắn \`${targetMessageId}\` không có ảnh PNG/JPG/WEBP/GIF hợp lệ (tối đa 5MB).`);
    }
    const resolved = await resolveAttachmentBanner(chosen, { fetchImpl });
    return {
      ...resolved,
      sourceChannelId: String(targetChannelId),
      sourceMessageId: String(msg.id),
      sourceCaption: sanitizeDiscordText(String(msg.content || '').replace(/\s+/g, ' '), 80, { trim: true }),
    };
  }

  const images = await listChannelBannerImages(client, { channelId: targetChannelId, limit: 10 });
  if (!images.length) {
    throw new Error(`Không tìm thấy ảnh hợp lệ (PNG/JPG/WEBP/GIF, ≤5MB) nào trong kênh <#${targetChannelId}>.`);
  }
  const latest = images[0];
  const resolved = await resolveAttachmentBanner(latest, { fetchImpl });
  return {
    ...resolved,
    sourceChannelId: String(targetChannelId),
    sourceMessageId: latest.messageId,
    sourceCaption: latest.caption,
  };
}

/**
 * Lấy tối đa 25 kênh văn bản / thông báo từ Guild để hiển thị trong StringSelectMenu (dùng được cả trong DM).
 */
export async function listBroadcastableChannels(client, preferredChannelId = '') {
  const guild = resolvePrimaryGuild(client, null);

  if (!guild?.channels) return [];

  let channelsCollection = guild.channels.cache;
  if (!channelsCollection || channelsCollection.size === 0) {
    if (typeof guild.channels.fetch === 'function') {
      channelsCollection = await guild.channels.fetch().catch(() => null);
    }
  }
  if (!channelsCollection) return [];

  const list = [...channelsCollection.values()]
    .filter(
      (c) =>
        c &&
        (c.type === ChannelType.GuildAnnouncement || c.type === ChannelType.GuildText),
    )
    .map((c) => {
      const cleanName = sanitizeDiscordText(c.name || 'kenh-khong-ten', 90) || 'kenh-khong-ten';
      const foldedName = foldChannelSearchText(cleanName);
      return {
        id: String(c.id),
        name: cleanName,
        type: c.type,
        rawPosition: Number(c.rawPosition || 0),
        parentName: c.parent?.name ? sanitizeDiscordText(c.parent.name, 60) : '',
        isAnnouncement: c.type === ChannelType.GuildAnnouncement,
        isPreferred: Boolean(preferredChannelId && String(c.id) === String(preferredChannelId)),
        isNameMatch: ANNOUNCEMENT_CHANNEL_RE.test(foldedName) || ANNOUNCEMENT_CHANNEL_RE.test(cleanName),
      };
    });

  list.sort((a, b) => {
    if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
    if (a.isNameMatch !== b.isNameMatch) return a.isNameMatch ? -1 : 1;
    if (a.isAnnouncement !== b.isAnnouncement) return a.isAnnouncement ? -1 : 1;
    return a.rawPosition - b.rawPosition;
  });

  return list.slice(0, 25);
}

function pruneExpiredSessions(now = Date.now()) {
  for (const [sid, session] of studioSessions.entries()) {
    if (!session || now - session.updatedAt > STUDIO_SESSION_TTL_MS) {
      studioSessions.delete(sid);
    }
  }
  while (studioSessions.size >= STUDIO_MAX_SESSIONS) {
    const oldestKey = studioSessions.keys().next().value;
    if (!oldestKey) break;
    studioSessions.delete(oldestKey);
  }
}

/**
 * Chuẩn hóa chuỗi mention phát sóng Changelog (mặc định tag @Cá Con khi bỏ trống lúc tạo mới,
 * đồng thời quy đổi `@Cá Con` gõ tay sang `<@&ROLE_ID>` và hỗ trợ tắt bằng `none`/`tat`).
 */
export function normalizeChangelogMentionText(rawMention, { fallbackDefault = false } = {}) {
  if (rawMention === undefined || rawMention === null) {
    return fallbackDefault ? DEFAULT_CHANGELOG_MENTION : '';
  }

  const trimmed = sanitizeDiscordText(String(rawMention), 120, { trim: true });
  if (!trimmed || /^(?:none|khong|không|tat|tắt|off|xoa|xóa|clear|no)$/i.test(trimmed)) {
    return '';
  }
  if (/^(?:cá|ca)[_\s-]?con$/i.test(trimmed)) {
    return DEFAULT_CHANGELOG_MENTION;
  }
  if (/^everyone$/i.test(trimmed)) {
    return '@everyone';
  }
  if (/^here$/i.test(trimmed)) {
    return '@here';
  }

  let normalized = trimmed.replace(
    /(^|\s)@(?:c[aá])\s*con(?=\s|$|[.,!?;:])/giu,
    `$1${DEFAULT_CHANGELOG_MENTION}`,
  );

  const defaultRoleToken = `<@&${CA_CON_ROLE_ID}>`;
  let seenDefaultRole = false;
  normalized = normalized
    .replaceAll(defaultRoleToken, () => {
      if (seenDefaultRole) return '';
      seenDefaultRole = true;
      return defaultRoleToken;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();

  return sanitizeDiscordText(normalized, 120, { trim: true });
}

/**
 * Định dạng nhãn hiển thị mention thân thiện trong Studio UI & DM xem thử.
 */
export function formatChangelogMentionDisplay(mentionText = '') {
  const clean = sanitizeDiscordText(mentionText || '', 80, { trim: true });
  if (!clean) return '🔕 Không tag';
  const defaultRoleToken = `<@&${CA_CON_ROLE_ID}>`;
  if (clean === defaultRoleToken) {
    return `${defaultRoleToken} (\`@Cá Con\`)`;
  }
  if (clean.includes(defaultRoleToken)) {
    return `${clean} (\`@Cá Con\`)`;
  }
  return `\`${sanitizeDiscordText(clean, 60, { trim: true })}\``;
}

export function createStudioSession({
  ownerId,
  guildId = '',
  drafts = [],
  selectedIds = null,
  discordChannelId = '',
  mentionText = undefined,
  color = '#F59E0B',
  bannerUrl = '',
  imageFile = '',
  bannerPreviewUrl = '',
  bannerFileName = '',
  mode = 'broadcast',
  targetChangelogId = '',
  createThread = false,
  pinMessage = false,
} = {}) {
  pruneExpiredSessions();
  const id = crypto.randomBytes(4).toString('hex');
  const draftList = Array.isArray(drafts) ? drafts : [];
  const initialSelected = Array.isArray(selectedIds)
    ? selectedIds.filter((x) => draftList.some((d) => String(d.id) === String(x)))
    : draftList.slice(0, 10).map((d) => String(d.id));

  const chosenDrafts = draftList.filter((d) => initialSelected.includes(String(d.id)));
  const composed = composeClusterBroadcastDraft(chosenDrafts);
  const resolvedMode = mode === 'edit_published' ? 'edit_published' : 'broadcast';

  const session = {
    id,
    ownerId: String(ownerId || ''),
    guildId: String(guildId || ''),
    mode: resolvedMode,
    targetChangelogId: String(targetChangelogId || ''),
    createThread: Boolean(createThread),
    pinMessage: Boolean(pinMessage),
    bannerThemeIndex: -1,
    bannerThemeName: '',
    bannerAutoGenerated: false,
    customColorLocked: false,
    drafts: draftList,
    selectedIds: initialSelected,
    version: composed.version,
    title: composed.title,
    category: composed.category,
    summary: composed.summary,
    content: composed.content,
    discordChannelId: String(discordChannelId || ''),
    mentionText: normalizeChangelogMentionText(mentionText, {
      fallbackDefault: resolvedMode !== 'edit_published',
    }),
    color: String(color || '#F59E0B'),
    bannerUrl: String(bannerUrl || ''),
    imageFile: String(imageFile || ''),
    bannerPreviewUrl: String(bannerPreviewUrl || bannerUrl || ''),
    bannerFileName: String(bannerFileName || ''),
    extraImageFiles: [],
    extraImageNames: [],
    selectedChannelImageIds: [],
    aiSynthesized: false,
    modelUsed: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  studioSessions.set(id, session);
  return session;
}

/**
 * Kiểm tra xem bản tin Changelog đã được đánh dấu ghim trong tags chưa.
 */
export function isChangelogPinned(changelog) {
  const tags = parseChangelogTags(changelog?.tags);
  return tags.some((t) => t.toLowerCase() === 'pinned');
}

/**
 * Trích xuất metadata hẹn giờ phát sóng từ mảng tags (`sched:{...}` hoặc fallback `scheduled_at:...`).
 */
export function extractScheduleMetaFromChangelog(changelog) {
  const tags = parseChangelogTags(changelog?.tags);
  for (const tag of tags) {
    if (tag.startsWith('sched:')) {
      try {
        const parsed = JSON.parse(tag.slice('sched:'.length));
        if (parsed && typeof parsed === 'object' && parsed.scheduledAt) {
          return {
            scheduledAt: String(parsed.scheduledAt),
            channelId: String(parsed.channelId || parsed.discordChannelId || changelog?.discordChannelId || ''),
            mentionText: String(parsed.mentionText || ''),
            pinMessage: Boolean(parsed.pinMessage),
            color: String(parsed.color || ''),
            createThread: Boolean(parsed.createThread),
          };
        }
      } catch {}
    }
  }

  const meta = {
    scheduledAt: '',
    channelId: String(changelog?.discordChannelId || ''),
    mentionText: '',
    pinMessage: false,
    color: '',
    createThread: false,
  };
  for (const tag of tags) {
    if (tag.startsWith('scheduled_at:')) meta.scheduledAt = tag.slice('scheduled_at:'.length).trim();
    else if (tag.startsWith('scheduled_channel:')) meta.channelId = tag.slice('scheduled_channel:'.length).trim();
    else if (tag.startsWith('scheduled_mention:')) meta.mentionText = tag.slice('scheduled_mention:'.length).trim();
    else if (tag.startsWith('scheduled_pin:')) meta.pinMessage = tag.slice('scheduled_pin:'.length).trim() === 'true';
    else if (tag.startsWith('scheduled_color:')) meta.color = tag.slice('scheduled_color:'.length).trim();
    else if (tag.startsWith('scheduled_thread:')) meta.createThread = tag.slice('scheduled_thread:'.length).trim() === 'true';
  }
  return meta.scheduledAt ? meta : null;
}

/**
 * Khôi phục URL ảnh Banner đã lưu trong mảng tags (`banner:https://...`)
 */
export function extractBannerFromChangelog(changelog) {
  if (!changelog) return '';
  const tags = parseChangelogTags(changelog.tags);
  for (const str of tags) {
    if (/^banner:https?:\/\/\S+$/i.test(str)) {
      return str.slice('banner:'.length).trim();
    }
  }
  return '';
}

/**
 * Khôi phục cấu hình mention/ping đã lưu kèm bản tin (`sched:` hoặc `mention:...`).
 * Trả về `undefined` nếu bản tin chưa từng lưu thông tin mention.
 */
export function extractMentionFromChangelog(changelog) {
  if (!changelog) return undefined;
  const tags = parseChangelogTags(changelog.tags);
  let hasSchedMention = false;
  for (const tag of tags) {
    if (tag.startsWith('sched:')) {
      try {
        const parsed = JSON.parse(tag.slice('sched:'.length));
        if (parsed && typeof parsed === 'object' && Object.hasOwn(parsed, 'mentionText')) {
          hasSchedMention = true;
          break;
        }
      } catch {}
    } else if (tag.startsWith('scheduled_mention:')) {
      hasSchedMention = true;
      break;
    }
  }

  if (hasSchedMention) {
    const schedMeta = extractScheduleMetaFromChangelog(changelog);
    if (schedMeta) {
      return String(schedMeta.mentionText || '');
    }
  }

  for (const tag of tags) {
    if (tag.startsWith('mention:')) {
      const value = tag.slice('mention:'.length).trim();
      return value.toLowerCase() === 'none' ? '' : value;
    }
  }
  return undefined;
}

/**
 * Khởi tạo phiên Studio để sửa trực tiếp bài đã phát (PUBLISHED) hoặc biên tập lại 1 bản nháp/cũ
 */
export function createEditStudioSession({ ownerId, guildId = '', changelog, fallbackChannelId = '' } = {}) {
  if (!changelog) return null;
  const isPublished = String(changelog.status || '').toUpperCase() === 'PUBLISHED';
  const recoveredBanner = extractBannerFromChangelog(changelog);
  const schedMeta = extractScheduleMetaFromChangelog(changelog);
  const recoveredMention = extractMentionFromChangelog(changelog);

  const session = createStudioSession({
    ownerId,
    guildId,
    drafts: isPublished ? [] : [changelog],
    selectedIds: isPublished ? [] : [String(changelog.id)],
    discordChannelId: String(changelog.discordChannelId || schedMeta?.channelId || fallbackChannelId || ''),
    mentionText:
      recoveredMention !== undefined
        ? recoveredMention
        : isPublished
          ? ''
          : DEFAULT_CHANGELOG_MENTION,
    color: schedMeta?.color || '#F59E0B',
    bannerUrl: recoveredBanner,
    bannerPreviewUrl: recoveredBanner,
    mode: isPublished ? 'edit_published' : 'broadcast',
    targetChangelogId: String(changelog.id || ''),
    createThread: Boolean(schedMeta?.createThread),
    pinMessage: isPublished ? isChangelogPinned(changelog) : Boolean(schedMeta?.pinMessage),
  });

  session.version = String(changelog.version || todayVersionTag());
  session.title = String(changelog.title || 'Bản Cập Nhật Hệ Thống');
  session.category = String(changelog.category || 'FEATURE');
  session.summary = String(changelog.aiSummary || '');
  session.content = normalizeDiscordEmbedMarkdown(String(changelog.content || changelog.rawNotes || ''));
  session.aiSynthesized = Boolean(changelog.aiRefined);
  session.updatedAt = Date.now();
  return session;
}

export function getStudioSession(sessionId) {
  if (!sessionId) return null;
  const session = studioSessions.get(String(sessionId));
  if (!session) return null;
  if (Date.now() - session.updatedAt > STUDIO_SESSION_TTL_MS) {
    studioSessions.delete(String(sessionId));
    return null;
  }
  session.updatedAt = Date.now();
  return session;
}

export function deleteStudioSession(sessionId) {
  if (!sessionId) return false;
  return studioSessions.delete(String(sessionId));
}

export function applySelectedDraftsToSession(session, nextSelectedIds, { preserveTitle = false } = {}) {
  if (!session) return null;
  const validSet = new Set(session.drafts.map((d) => String(d.id)));
  session.selectedIds = (Array.isArray(nextSelectedIds) ? nextSelectedIds : [])
    .map((x) => String(x))
    .filter((id) => validSet.has(id));

  const chosenDrafts = session.drafts.filter((d) => session.selectedIds.includes(String(d.id)));
  const composed = composeClusterBroadcastDraft(chosenDrafts, {
    currentTitle: preserveTitle ? session.title : '',
  });
  session.version = composed.version;
  session.title = composed.title;
  session.category = composed.category;
  session.summary = composed.summary;
  session.content = composed.content;
  session.aiSynthesized = false;
  session.modelUsed = '';
  session.updatedAt = Date.now();
  return session;
}

export function refreshSessionDraftList(session, freshDrafts = []) {
  if (!session) return null;
  session.drafts = Array.isArray(freshDrafts) ? freshDrafts : [];
  const validIds = new Set(session.drafts.map((d) => String(d.id)));
  const retained = session.selectedIds.filter((id) => validIds.has(id));

  if (retained.length > 0) {
    session.selectedIds = retained;
  } else {
    session.selectedIds = session.drafts.slice(0, 10).map((d) => String(d.id));
  }

  if (!session.aiSynthesized || !session.content.trim()) {
    const chosen = session.drafts.filter((d) => session.selectedIds.includes(String(d.id)));
    const composed = composeClusterBroadcastDraft(chosen);
    session.version = composed.version;
    session.title = composed.title;
    session.category = composed.category;
    session.summary = composed.summary;
    session.content = composed.content;
  }
  session.updatedAt = Date.now();
  return session;
}

/**
 * Tải dữ liệu ban đầu cho Studio từ API (Bản nháp + Kênh gần nhất từng phát).
 */
export async function loadInitialStudioData(client, actorUser, preferredChannelId = '', { clientApi = apiClient } = {}) {
  const headers = buildBotActorHeaders(actorUser);
  const [draftResp, publishedResp] = await Promise.all([
    clientApi.get('/api/changelogs?status=DRAFT&limit=25', { timeout: 10_000, headers }),
    clientApi.get('/api/changelogs?status=PUBLISHED&limit=1', { timeout: 10_000, headers }).catch(() => null),
  ]);

  const drafts = Array.isArray(draftResp?.data?.data) ? draftResp.data.data : [];
  const lastPublishedChannel = String(publishedResp?.data?.data?.[0]?.discordChannelId || '').trim();
  const initialChannelId = String(preferredChannelId || lastPublishedChannel || '').trim();

  const channels = await listBroadcastableChannels(client, initialChannelId);
  const resolvedChannelId =
    initialChannelId ||
    channels.find((c) => c.isNameMatch || c.isAnnouncement)?.id ||
    channels[0]?.id ||
    '';

  return {
    drafts,
    channels,
    defaultChannelId: resolvedChannelId,
  };
}

async function fetchAutocompleteCached(cacheKey, ttlMs, loader) {
  const now = Date.now();
  const cached = autocompleteCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const value = await loader();
  autocompleteCache.set(cacheKey, { expiresAt: now + ttlMs, value });
  return value;
}

/**
 * Autocomplete danh sách Cụm (Clusters trong DB + Cụm từ Changelog gần đây + Cụm mặc định)
 */
export async function getClusterAutocompleteChoices(focusedValue = '', { clientApi = apiClient } = {}) {
  const query = String(focusedValue || '').trim().toLowerCase();

  const [dbClusters, recentChangelogs] = await Promise.all([
    fetchAutocompleteCached('clusters', 60_000, async () => {
      try {
        const res = await clientApi.get('/api/clusters', { timeout: 2200 });
        const list = res?.data?.data?.clusters || res?.data?.data || res?.data?.clusters || [];
        return Array.isArray(list) ? list.map((c) => String(c?.name || c?.key || '').trim()).filter(Boolean) : [];
      } catch {
        return [];
      }
    }),
    fetchAutocompleteCached('changelogs_ALL', 15_000, async () => {
      try {
        const res = await clientApi.get('/api/changelogs?limit=25', { timeout: 2200 });
        return Array.isArray(res?.data?.data) ? res.data.data : [];
      } catch {
        return [];
      }
    }),
  ]);

  const seen = new Set();
  const candidates = [];
  const pushCandidate = (rawName) => {
    const clean = String(rawName || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  for (const name of dbClusters) pushCandidate(name);
  for (const item of recentChangelogs) {
    for (const label of extractClusterLabels(item)) pushCandidate(label);
  }
  for (const preset of AUTOCOMPLETE_CLUSTERS_DEFAULT) pushCandidate(preset);

  return candidates
    .filter((name) => !query || name.toLowerCase().includes(query))
    .slice(0, 25)
    .map((name) => {
      const safe = sanitizeDiscordText(name, 100) || 'Cụm';
      return { name: safe, value: safe };
    });
}

/**
 * Autocomplete danh sách bản tin Changelog cho /changelog sua
 */
export async function getChangelogAutocompleteChoices(focusedValue = '', { status = 'ALL', clientApi = apiClient } = {}) {
  const query = String(focusedValue || '').trim().toLowerCase();
  const normalizedStatus = String(status || 'ALL').toUpperCase();

  const items = await fetchAutocompleteCached(`changelogs_${normalizedStatus}`, 15_000, async () => {
    try {
      const qs = normalizedStatus === 'ALL' ? 'limit=25' : `status=${encodeURIComponent(normalizedStatus)}&limit=25`;
      const res = await clientApi.get(`/api/changelogs?${qs}`, { timeout: 2200 });
      return Array.isArray(res?.data?.data) ? res.data.data : [];
    } catch {
      return [];
    }
  });

  const statusTagMap = { PUBLISHED: 'PUBLISHED', DRAFT: 'DRAFT', SCHEDULED: 'SCHEDULED', ARCHIVED: 'ARCHIVED' };
  return items
    .filter((it) => {
      if (!query) return true;
      return `${it.id} ${it.version} ${it.title} ${it.status}`.toLowerCase().includes(query);
    })
    .slice(0, 25)
    .map((it) => {
      const st = statusTagMap[it.status] || it.status || 'ITEM';
      const label = sanitizeDiscordText(`[${st}] ${it.version || ''} — ${it.title || 'Bản tin'}`, 100) || `Bản tin ${it.id}`;
      return {
        name: label,
        value: String(it.id).slice(0, 100),
      };
    });
}

/**
 * Autocomplete phiên bản: ưu tiên phiên bản hôm nay + các bản nháp DRAFT đang mở để gộp chung
 */
export async function getDraftVersionAutocompleteChoices(focusedValue = '', { clientApi = apiClient } = {}) {
  const query = String(focusedValue || '').trim().toLowerCase();
  const todayVer = todayVersionTag();

  const drafts = await fetchAutocompleteCached('changelogs_DRAFT', 15_000, async () => {
    try {
      const res = await clientApi.get('/api/changelogs?status=DRAFT&limit=25', { timeout: 2200 });
      return Array.isArray(res?.data?.data) ? res.data.data : [];
    } catch {
      return [];
    }
  });

  const choicesMap = new Map();
  choicesMap.set(todayVer, {
    name: `${todayVer} (Phiên bản hôm nay)`,
    value: todayVer,
  });

  for (const d of drafts) {
    const ver = sanitizeDiscordText(d?.version || '', 100);
    if (!ver) continue;
    const clusters = extractClusterLabels(d);
    const clusterNote = sanitizeDiscordText(clusters.length ? `Cụm ${clusters.join(', ')}` : d.title || 'Bản nháp', 60);
    if (!choicesMap.has(ver)) {
      const label = sanitizeDiscordText(`${ver} — Gộp vào nháp: ${clusterNote}`, 100) || ver;
      choicesMap.set(ver, {
        name: label,
        value: ver,
      });
    }
  }

  return [...choicesMap.values()]
    .filter((c) => !query || `${c.name} ${c.value}`.toLowerCase().includes(query))
    .slice(0, 25);
}

const VN_TZ_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatVnDateTime(utcMs) {
  const vn = new Date(utcMs + VN_TZ_OFFSET_MS);
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = vn.getUTCFullYear();
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mi = String(vn.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mi} ${dd}/${mm}/${yyyy} (UTC+7)`;
}

function makeVnUtcMs(year, month1, day, hour, minute) {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || month1 < 1 || month1 > 12 || day < 1 || day > 31) {
    return NaN;
  }
  const utcMs = Date.UTC(year, month1 - 1, day, hour, minute, 0, 0) - VN_TZ_OFFSET_MS;
  const check = new Date(utcMs + VN_TZ_OFFSET_MS);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month1 - 1 || check.getUTCDate() !== day) {
    return NaN;
  }
  return utcMs;
}

/**
 * Parse chuỗi thời gian hẹn giờ linh hoạt theo Giờ Việt Nam (UTC+7):
 * - Tương đối: `+15m`, `+2h`, `+1d`, `30p`
 * - Hôm nay / ngày mai: `20:00`, `21h30`
 * - Ngày giờ: `20:00 15/11/2026`, `20:00 15/11`, `15/11/2026 20:00`, `2026-11-15 20:00`
 */
export function parseFlexibleVietnamScheduleTime(rawInput, nowMs = Date.now()) {
  const raw = String(rawInput || '').trim();
  if (!raw) {
    return { ok: false, error: 'Vui lòng nhập thời gian phát sóng (VD: `+30m`, `20:00`, `20:00 15/11`).' };
  }

  let targetMs = NaN;
  const vnNow = new Date(nowMs + VN_TZ_OFFSET_MS);
  const curYear = vnNow.getUTCFullYear();
  const curMonth = vnNow.getUTCMonth() + 1;
  const curDay = vnNow.getUTCDate();

  // 1. Thời gian tương đối: +15m, +2h, +1d, 30p...
  const relMatch = raw.match(/^\+?(\d{1,5})\s*(m|min|mins|p|ph|phut|phút|h|hr|hrs|g|gio|giờ|d|ngay|ngày)$/i);
  if (relMatch) {
    const qty = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    let mult = 60_000;
    if (/^(h|hr|hrs|g|gio|giờ)$/i.test(unit)) mult = 3600_000;
    else if (/^(d|ngay|ngày)$/i.test(unit)) mult = 86_400_000;
    if (qty > 0) targetMs = nowMs + qty * mult;
  }

  // 2. Chỉ giờ trong ngày: 20:00 hoặc 20h30
  if (Number.isNaN(targetMs)) {
    const timeOnly = raw.match(/^(\d{1,2})[:h](\d{2})$/i);
    if (timeOnly) {
      const h = Number.parseInt(timeOnly[1], 10);
      const m = Number.parseInt(timeOnly[2], 10);
      let candidate = makeVnUtcMs(curYear, curMonth, curDay, h, m);
      if (Number.isFinite(candidate) && candidate <= nowMs + 10_000) {
        candidate += 86_400_000;
      }
      targetMs = candidate;
    }
  }

  // 3. HH:mm DD/MM(/YYYY) hoặc DD/MM(/YYYY) HH:mm
  if (Number.isNaN(targetMs)) {
    const hmFirst = raw.match(/^(\d{1,2})[:h](\d{2})\s+(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/i);
    const dmyFirst = raw.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\s+(\d{1,2})[:h](\d{2})$/i);
    if (hmFirst || dmyFirst) {
      const h = Number.parseInt((hmFirst ? hmFirst[1] : dmyFirst[4]), 10);
      const m = Number.parseInt((hmFirst ? hmFirst[2] : dmyFirst[5]), 10);
      const d = Number.parseInt((hmFirst ? hmFirst[3] : dmyFirst[1]), 10);
      const mo = Number.parseInt((hmFirst ? hmFirst[4] : dmyFirst[2]), 10);
      const rawYear = hmFirst ? hmFirst[5] : dmyFirst[3];
      let y = rawYear ? Number.parseInt(rawYear, 10) : curYear;
      if (rawYear && rawYear.length === 2) y += 2000;
      targetMs = makeVnUtcMs(y, mo, d, h, m);
      if (!rawYear && Number.isFinite(targetMs) && targetMs <= nowMs - 86_400_000) {
        targetMs = makeVnUtcMs(curYear + 1, mo, d, h, m);
      }
    }
  }

  // 4. ISO YYYY-MM-DD HH:mm (mặc định +07:00 nếu không có offset)
  if (Number.isNaN(targetMs)) {
    const isoLocal = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (isoLocal) {
      targetMs = makeVnUtcMs(
        Number.parseInt(isoLocal[1], 10),
        Number.parseInt(isoLocal[2], 10),
        Number.parseInt(isoLocal[3], 10),
        Number.parseInt(isoLocal[4], 10),
        Number.parseInt(isoLocal[5], 10),
      );
    } else if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) targetMs = parsed;
    }
  }

  if (!Number.isFinite(targetMs)) {
    return {
      ok: false,
      error: 'Định dạng thời gian chưa hợp lệ. Thử `+30m`, `+2h`, `20:00` hoặc `20:00 15/11/2026`.',
    };
  }
  if (targetMs <= nowMs + 30_000) {
    return {
      ok: false,
      error: 'Thời gian hẹn giờ phải nằm trong tương lai ít nhất **30 giây** trở đi.',
    };
  }
  if (targetMs > nowMs + 365 * 86_400_000) {
    return {
      ok: false,
      error: 'Chỉ hỗ trợ hẹn giờ tối đa trước **365 ngày**.',
    };
  }

  const date = new Date(targetMs);
  return {
    ok: true,
    date,
    iso: date.toISOString(),
    vnFormatted: formatVnDateTime(targetMs),
  };
}

/**
 * Xuất nội dung Changelog (hoặc phiên Studio) ra định dạng Markdown chuẩn để backup/đăng diễn đàn.
 */
export function buildChangelogMarkdownExport(itemOrSession = {}) {
  const version = String(itemOrSession.version || todayVersionTag()).trim();
  const title = String(itemOrSession.title || 'Bản Cập Nhật Hệ Thống').trim();
  const category = String(itemOrSession.category || 'FEATURE').toUpperCase();
  const status = String(itemOrSession.status || (itemOrSession.mode === 'edit_published' ? 'PUBLISHED' : 'DRAFT')).toUpperCase();
  const summary = String(itemOrSession.aiSummary ?? itemOrSession.summary ?? '').trim();
  const content = String(itemOrSession.content || itemOrSession.rawNotes || '').trim();
  const clusters = extractClusterLabels(itemOrSession);
  const banner = itemOrSession.bannerUrl || extractBannerFromChangelog(itemOrSession);

  const lines = [
    `# [${version}] ${title}`,
    '',
    `- **Phân loại:** ${category}`,
    `- **Trạng thái:** ${status}`,
    clusters.length ? `- **Cụm máy chủ:** ${clusters.join(', ')}` : null,
    banner ? `- **Banner URL:** ${banner}` : null,
    '',
  ].filter((x) => x !== null);

  if (summary) {
    lines.push('## Tóm tắt', '', `> ${summary.replace(/\r?\n/g, '\n> ')}`, '');
  }
  lines.push('## Nội dung chi tiết', '', content || '*Chưa có nội dung.*');
  return lines.join('\n');
}

function prunePublicUpdatesStates() {
  const now = Date.now();
  for (const [k, entry] of publicUpdatesStates.entries()) {
    if (now - entry.updatedAt > PUBLIC_STATE_TTL_MS) {
      publicUpdatesStates.delete(k);
    }
  }
  while (publicUpdatesStates.size >= PUBLIC_MAX_STATES) {
    const oldest = publicUpdatesStates.keys().next().value;
    if (!oldest) break;
    publicUpdatesStates.delete(oldest);
  }
}

export async function resolvePublicClusterChoices(items = [], { clientApi = apiClient } = {}) {
  const seen = new Set();
  const out = [];
  const pushChoice = (raw) => {
    const clean = sanitizeDiscordText(raw, 80);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const item of Array.isArray(items) ? items : []) {
    for (const label of extractClusterLabels(item)) pushChoice(label);
  }
  const autocomplete = await getClusterAutocompleteChoices('', { clientApi });
  for (const opt of Array.isArray(autocomplete) ? autocomplete : []) {
    pushChoice(opt?.value || opt?.name);
  }
  return out.slice(0, 24);
}

export function savePublicUpdatesState({
  cluster = '',
  category = '',
  search = '',
  page = 1,
  clusterOptions = [],
} = {}) {
  prunePublicUpdatesStates();
  const key = crypto.randomBytes(3).toString('hex');
  const cleanOptions = [...new Set(
    (Array.isArray(clusterOptions) ? clusterOptions : [])
      .map((c) => sanitizeDiscordText(c, 80))
      .filter(Boolean),
  )].slice(0, 24);
  publicUpdatesStates.set(key, {
    cluster: String(cluster || ''),
    category: String(category || ''),
    search: String(search || ''),
    page: Math.max(1, Number(page) || 1),
    clusterOptions: cleanOptions,
    updatedAt: Date.now(),
  });
  return key;
}

export function getPublicUpdatesState(stateKey) {
  if (!stateKey) return null;
  const entry = publicUpdatesStates.get(String(stateKey));
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > PUBLIC_STATE_TTL_MS) {
    publicUpdatesStates.delete(String(stateKey));
    return null;
  }
  entry.updatedAt = Date.now();
  return entry;
}
