import { readFile } from 'fs/promises';
import { join } from 'path';
import { prisma } from '../../lib/db.js';
import { emit } from '../../lib/realtime.js';
import { logAudit } from '../../lib/audit.js';
import {
  addMessageReactions,
  crosspostChannelMessage,
  createMessageThread,
  deleteChannelMessage,
  editChannelMessage,
  getChannelMessage,
  normalizeDiscordEmbedMarkdown,
  pinChannelMessage,
  sendChannelMessage,
  sendChannelMessageMultipart,
  sendDM,
  unpinChannelMessage,
} from '../../lib/discord.js';
import { decodeImageDataUrl, publicAssetUrl, saveImmutableImage } from '../../lib/media.js';
import {
  refineChangelogWithAi,
  synthesizeBroadcastChangelog,
  CATEGORY_HEADERS,
} from '../../intelligence/aiChangelogService.js';
import {
  ValidationError,
  cleanBoolean,
  cleanDate,
  cleanHttpUrl,
  cleanId,
  cleanInteger,
  cleanString,
} from '../security/validation.js';

const CHANGELOG_UPLOADS_DIR = join(process.cwd(), 'uploads/config');
const MENTION_CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export const CA_CON_ROLE_ID = '1390328557066256455';
export const DEFAULT_CHANGELOG_MENTION = process.env.CHANGELOG_DEFAULT_MENTION || `<@&${CA_CON_ROLE_ID}>`;

/**
 * Chuẩn hóa chuỗi mention phát sóng Changelog (mặc định tag @Cá Con khi không chỉ định,
 * hỗ trợ quy đổi `@Cá Con` gõ tay sang `<@&ROLE_ID>` và tắt bằng `none`/`tat`).
 */
export function normalizeChangelogMentionText(rawMention, { fallbackDefault = false } = {}) {
  if (rawMention === undefined || rawMention === null) {
    return fallbackDefault ? DEFAULT_CHANGELOG_MENTION : '';
  }

  const trimmed = String(rawMention).replace(MENTION_CONTROL_CHARS_RE, '').trim().slice(0, 120);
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

  return normalized.slice(0, 120);
}

function resolveRequestMentionText(rawMention, { fallbackDefault = true } = {}) {
  if (rawMention === undefined || rawMention === null) {
    return fallbackDefault ? DEFAULT_CHANGELOG_MENTION : '';
  }
  const cleaned = cleanString(rawMention, { max: 120, allowEmpty: true });
  return normalizeChangelogMentionText(cleaned, { fallbackDefault });
}

function parseEmbedColorHex(color, fallback = 0x0A84FF) {
  if (typeof color === 'number' && Number.isFinite(color)) return color;
  const cleaned = String(color || '').replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return Number.parseInt(cleaned, 16);
  }
  return fallback;
}

function extractBannerAttachment(dataUrl, defaultPrefix = 'changelog_banner') {
  if (!dataUrl || !String(dataUrl).startsWith('data:image/')) return null;
  const image = decodeImageDataUrl(String(dataUrl), { maxBytes: 5 * 1024 * 1024 });
  const fileName = `${defaultPrefix}-${image.sha256.slice(0, 12)}.${image.ext}`;
  return {
    file: { name: fileName, content: image.buffer },
    attachmentUrl: `attachment://${fileName}`,
  };
}

/**
 * Chỉ cấp quyền ping cho các mention nằm trong trường mentionText của Admin (chống mention injection từ content)
 */
export function buildSafeMentionAllowance(mentionText = '') {
  const raw = normalizeChangelogMentionText(mentionText, { fallbackDefault: false });
  if (!raw) return { parse: [] };

  const parse = [];
  if (/(?:^|\s)@(?:everyone|here)(?=\s|$|[.,!?;:])/i.test(raw)) {
    parse.push('everyone');
  }

  const roles = [...new Set([...raw.matchAll(/<@&(\d{15,22})>/g)].map((m) => m[1]))];
  const users = [...new Set([...raw.matchAll(/<@!?(\d{15,22})>/g)].map((m) => m[1]))];

  const allowed = { parse };
  if (roles.length) allowed.roles = roles;
  if (users.length) allowed.users = users;
  return allowed;
}

function splitDescriptionForEmbeds(fullDescription, maxFirstLen = 3500, maxTotalLen = 5000) {
  const text = String(fullDescription || '').trim();
  if (text.length <= 3800) {
    return [text];
  }

  const clamped = text.slice(0, maxTotalLen);
  const searchSlice = clamped.slice(0, maxFirstLen);

  let splitAt = searchSlice.lastIndexOf('\n### ');
  if (splitAt < 800) {
    splitAt = searchSlice.lastIndexOf('\n');
  }
  if (splitAt < 800) {
    splitAt = maxFirstLen;
  }

  const part1 = clamped.slice(0, splitAt).trim();
  let part2 = clamped.slice(splitAt).trim();
  if (text.length > maxTotalLen) {
    part2 = `${part2.slice(0, Math.max(200, maxTotalLen - part1.length - 40)).trimEnd()}\n\n*(… Bản tin quá dài, vui lòng xem tiếp hoặc rút gọn bớt)*`;
  }
  return part2 ? [part1, part2] : [part1];
}

/**
 * Xây dựng Discord Embed chuẩn đẹp cho Broadcast Changelog (hỗ trợ tách 2 Embed khi dài, kèm Banner & AllowedMentions)
 */
export function buildDiscordChangelogEmbedPayload({
  version,
  title,
  category = 'FEATURE',
  summary = '',
  content = '',
  bannerImageUrl = null,
  authorName = 'Ban Quản Trị',
  color = null,
  mentionText = '',
} = {}) {
  const categoryColors = {
    FEATURE: 0x0A84FF,
    IMPROVEMENT: 0x30D158,
    BUGFIX: 0xFF9F0A,
    SECURITY: 0xEF4444,
    BALANCE: 0xA855F7,
    EVENT: 0xEC4899,
    GENERAL: 0x5865F2,
  };
  const embedColor = color ? parseEmbedColorHex(color, categoryColors[category] || 0x0A84FF) : (categoryColors[category] || 0x0A84FF);
  const catHeader = CATEGORY_HEADERS[category] || CATEGORY_HEADERS.GENERAL;

  const descParts = [];
  if (summary && String(summary).trim()) {
    descParts.push(`> 💡 **Tóm tắt:** *${String(summary).trim()}*`);
    descParts.push('');
  }
  descParts.push(normalizeDiscordEmbedMarkdown(String(content || '').trim()));

  const fullDescription = descParts.join('\n').trim();
  const embedTitle = `🚀 [${version}] ${title}`.slice(0, 250);
  const fields = [
    {
      name: '🏷️ Phiên bản',
      value: `\`${version}\``,
      inline: true,
    },
    {
      name: '📂 Phân loại',
      value: catHeader,
      inline: true,
    },
    {
      name: '👤 Biên tập',
      value: authorName || 'Admin',
      inline: true,
    },
  ];
  const footer = {
    text: `Bản tin Cập nhật Chính thức • ${version} • Hãy thả 👍 hoặc 👎 để đánh giá!`,
  };
  const timestamp = new Date().toISOString();

  const segments = splitDescriptionForEmbeds(fullDescription);
  const embeds = [];

  if (segments.length === 1) {
    const singleEmbed = {
      color: embedColor,
      title: embedTitle,
      description: segments[0],
      fields,
      footer,
      timestamp,
    };
    if (bannerImageUrl) {
      singleEmbed.image = { url: bannerImageUrl };
    }
    embeds.push(singleEmbed);
  } else {
    embeds.push({
      color: embedColor,
      title: embedTitle,
      description: segments[0],
    });
    const tailEmbed = {
      color: embedColor,
      description: segments[1],
      fields,
      footer,
      timestamp,
    };
    if (bannerImageUrl) {
      tailEmbed.image = { url: bannerImageUrl };
    }
    embeds.push(tailEmbed);
  }

  const resolvedMention = normalizeChangelogMentionText(mentionText, { fallbackDefault: false });
  const payload = {
    embeds,
    allowedMentions: buildSafeMentionAllowance(resolvedMention),
  };
  if (resolvedMention) {
    payload.content = resolvedMention;
  }
  return payload;
}

/**
 * Chuẩn hóa và làm sạch dữ liệu đầu vào cho changelog
 */
function normalizeChangelog(body = {}, { partial = false } = {}) {
  const data = {};
  if (!partial || body.version !== undefined) {
    data.version = cleanString(body.version, { field: 'version', min: 1, max: 50, allowEmpty: false });
  }
  if (!partial || body.title !== undefined) {
    data.title = cleanString(body.title, { field: 'title', min: 1, max: 255, allowEmpty: false });
  }
  if (body.category !== undefined || !partial) {
    data.category = cleanString(body.category || 'GENERAL', { field: 'category', max: 50 }) || 'GENERAL';
  }
  if (!partial || body.content !== undefined) {
    data.content = cleanString(body.content, { field: 'content', min: 1, max: 50_000, allowEmpty: false, trim: false });
  }
  if (body.rawNotes !== undefined) {
    data.rawNotes = cleanString(body.rawNotes, { field: 'rawNotes', max: 50_000, allowEmpty: true, trim: false });
  }
  if (body.tags !== undefined) {
    if (Array.isArray(body.tags)) {
      data.tags = JSON.stringify(body.tags.map((t) => String(t || '').trim()).filter(Boolean));
    } else if (typeof body.tags === 'string') {
      data.tags = body.tags;
    }
  }
  if (body.status !== undefined || !partial) {
    data.status = cleanString(body.status || 'DRAFT', { field: 'status', max: 32 }) || 'DRAFT';
  }
  if (body.authorId !== undefined) {
    data.authorId = cleanString(body.authorId, { field: 'authorId', max: 32, allowEmpty: false });
  }
  if (body.authorName !== undefined) {
    data.authorName = cleanString(body.authorName, { field: 'authorName', max: 100, allowEmpty: false });
  }
  if (body.authorAvatar !== undefined) {
    data.authorAvatar = cleanString(body.authorAvatar, { field: 'authorAvatar', max: 255, allowEmpty: true }) || null;
  }
  if (body.discordChannelId !== undefined) {
    data.discordChannelId = cleanString(body.discordChannelId, { field: 'discordChannelId', max: 32, allowEmpty: true }) || null;
  }
  if (body.discordMessageId !== undefined) {
    data.discordMessageId = cleanString(body.discordMessageId, { field: 'discordMessageId', max: 32, allowEmpty: true }) || null;
  }
  if (body.aiRefined !== undefined) {
    data.aiRefined = cleanBoolean(body.aiRefined);
  }
  if (body.aiSummary !== undefined) {
    data.aiSummary = cleanString(body.aiSummary, { field: 'aiSummary', max: 2000, allowEmpty: true });
  }
  return data;
}

/**
 * GET /api/changelogs
 */
export const listChangelogs = async (req, res, next) => {
  try {
    const category = req.query.category ? cleanString(req.query.category, { max: 50 }) : null;
    const status = req.query.status ? cleanString(req.query.status, { max: 32 }) : null;
    const search = req.query.search ? cleanString(req.query.search, { max: 200 }) : null;
    const cluster = req.query.cluster ? cleanString(req.query.cluster, { max: 50 }) : null;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const where = {};
    if (category && category !== 'ALL') {
      where.category = category;
    }
    if (status && status !== 'ALL') {
      where.status = status;
    }
    const andConditions = [];
    if (search) {
      andConditions.push({
        OR: [
          { title: { contains: search } },
          { content: { contains: search } },
          { version: { contains: search } },
        ],
      });
    }
    if (cluster && cluster !== 'ALL') {
      andConditions.push({
        OR: [
          { tags: { contains: cluster } },
          { title: { contains: `[${cluster}]` } },
          { content: { contains: `Cụm: ${cluster}` } },
        ],
      });
    }
    if (andConditions.length === 1) {
      where.OR = andConditions[0].OR;
    } else if (andConditions.length > 1) {
      where.AND = andConditions;
    }

    const [items, total] = await Promise.all([
      prisma.changelog.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
      }),
      prisma.changelog.count({ where }),
    ]);

    res.json({
      success: true,
      data: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) { next(error); }
};

/**
 * Đọc số lượt reaction 👍 / 👎 thực tế từ một tin nhắn Discord (đã trừ reaction của Bot)
 */
async function fetchLiveReactionsForMessage(channelId, messageId) {
  if (!process.env.BOT_TOKEN || !channelId || !messageId) return null;
  try {
    const msg = await getChannelMessage(channelId, messageId, {
      maxAttempts: 1,
      timeoutMs: 3000,
    });
    if (!msg) return null;
    const reactions = Array.isArray(msg?.reactions) ? msg.reactions : [];
    let likes = 0;
    let dislikes = 0;
    for (const r of reactions) {
      const name = r?.emoji?.name;
      const netCount = Math.max(0, Number(r?.count || 0) - (r?.me ? 1 : 0));
      if (name === '👍') likes = netCount;
      else if (name === '👎') dislikes = netCount;
    }
    const totalVotes = likes + dislikes;
    return {
      likes,
      dislikes,
      approvalRate: totalVotes > 0 ? Math.round((likes / totalVotes) * 100) : null,
    };
  } catch {
    return null;
  }
}

/**
 * GET /api/changelogs/:id
 */
export const getChangelog = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const item = await prisma.changelog.findUnique({ where: { id } });

    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }

    let payload = item;
    if (
      String(req.query?.reactions || '').toLowerCase() === 'true' &&
      item.status === 'PUBLISHED' &&
      item.discordChannelId &&
      item.discordMessageId
    ) {
      const reactions = await fetchLiveReactionsForMessage(item.discordChannelId, item.discordMessageId);
      if (reactions) {
        payload = { ...item, reactions };
      }
    }

    res.json({ success: true, data: payload });
  } catch (error) { next(error); }
};

/**
 * POST /api/changelogs
 */
export const createChangelog = async (req, res, next) => {
  try {
    const data = normalizeChangelog(req.body);

    data.authorId = data.authorId || req.user?.discordId || 'system';
    data.authorName = data.authorName || req.user?.username || 'Admin';

    const item = await prisma.changelog.create({ data });

    emit('changelog:created', item);

    await logAudit({
      action: 'changelog.create',
      actorId: data.authorId,
      actorName: data.authorName,
      metadata: { id: item.id, version: item.version, title: item.title, category: item.category },
    });

    res.status(201).json({
      success: true,
      id: item.id,
      data: item,
    });
  } catch (error) { next(error); }
};

function parseChangelogTagsArray(rawTags) {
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

/**
 * Dọn các bản nháp rác từ bộ kiểm thử tự động cũ và khôi phục bản nháp thật bị gộp nhầm (idempotent).
 */
export async function cleanupSyntheticTestChangelogs() {
  if (process.env.NODE_ENV === 'test') {
    return { deleted: 0, repaired: 0 };
  }

  const syntheticTitles = [
    'Adversarial Test Changelog',
    'Changelog Bảo Mật',
    'Changelog Bảo Mật Xóa',
    'Hacked Changelog',
    'API Test Changelog',
  ];

  const deletedResult = await prisma.changelog.deleteMany({
    where: {
      authorId: { in: ['100000000000000001', '100000000000000004'] },
      title: { in: syntheticTitles },
    },
  });

  const mergedRows = await prisma.changelog.findMany({
    where: { title: 'Hacked Changelog & [Cụm: Tu tiên] Gui' },
  });

  let repaired = 0;
  for (const row of mergedRows) {
    const cleanNotes = String(row.rawNotes || '').replace(/^Bản gốc\s*\n*/i, '').trim();
    const cleanContent = String(row.content || '').replace(/^Bản gốc\s*\n*/i, '').trim();
    await prisma.changelog.update({
      where: { id: row.id },
      data: {
        title: '[Tu tiên] Gui',
        authorName: 'm3oW.zZ',
        rawNotes: cleanNotes || row.rawNotes,
        content: cleanContent || row.content,
      },
    });
    repaired += 1;
  }

  if (deletedResult.count > 0 || repaired > 0) {
    console.log(`🧹 Changelog cleanup: đã xóa ${deletedResult.count} bản nháp test rác, khôi phục ${repaired} bản nháp thật`);
  }

  return { deleted: deletedResult.count, repaired };
}

/**
 * POST /api/changelogs/bot/record
 * Discord Bot gửi thông tin từ Modal của Admin:
 * - Nếu đã có bản nháp (DRAFT) cùng version và cùng Cụm -> patch nối thêm rawNotes & content vào bản nháp đó
 * - Nếu chưa có hoặc khác Cụm -> tạo bản nháp mới tách biệt cho từng Cụm
 */
function parseClusterInputList(rawCluster = '') {
  const parts = String(rawCluster || '')
    .split(/[,&|;]+/)
    .map((s) => s.replace(/^(?:cụm|cluster)\s*:\s*/i, '').trim())
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(part.slice(0, 40));
    if (out.length >= 5) break;
  }
  return out;
}

export const recordBotChangelog = async (req, res, next) => {
  try {
    const rawCluster = cleanString(req.body?.cluster || '', { field: 'cluster', max: 120 });
    const clusterList = parseClusterInputList(rawCluster);
    const cluster = clusterList.join(' & ');
    const version = cleanString(req.body?.version, { field: 'version', min: 1, max: 50, allowEmpty: false });
    const title = cleanString(req.body?.title, { field: 'title', min: 1, max: 255, allowEmpty: false });
    const category = cleanString(req.body?.category || 'FEATURE', { field: 'category', max: 50 }) || 'FEATURE';
    const rawNotes = cleanString(req.body?.rawNotes || req.body?.content || '', { field: 'rawNotes', min: 1, max: 15_000, allowEmpty: false, trim: false });
    const authorId = cleanString(req.body?.authorId || req.user?.discordId || 'system', { max: 32 });
    const authorName = cleanString(req.body?.authorName || req.user?.username || 'Admin', { max: 100 });

    const clusterPrefix = cluster ? `[Cụm: ${cluster}] ` : '';
    const clusterTags = clusterList.map((name) => `Cụm: ${name}`);
    const targetClusterKey = clusterList.map((name) => name.toLowerCase()).sort().join('|');

    const sameVersionDrafts = await prisma.changelog.findMany({
      where: { version, status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
    });

    const existingDraft = sameVersionDrafts.find((draft) => {
      const tags = parseChangelogTagsArray(draft.tags);
      const draftClusters = tags
        .filter((t) => /^(?:cụm|cluster)\s*:/i.test(t))
        .map((t) => t.replace(/^(?:cụm|cluster)\s*:\s*/i, '').trim().toLowerCase())
        .filter(Boolean)
        .sort()
        .join('|');
      if (targetClusterKey) {
        return draftClusters === targetClusterKey;
      }
      return !draftClusters;
    }) || null;

    let item;
    let patched = false;

    if (existingDraft) {
      patched = true;
      let existingTags = [];
      try {
        existingTags = JSON.parse(existingDraft.tags || '[]');
        if (!Array.isArray(existingTags)) existingTags = [];
      } catch {
        existingTags = [];
      }
      for (const ct of clusterTags) {
        if (!existingTags.some((t) => String(t).toLowerCase() === ct.toLowerCase())) {
          existingTags.push(ct);
        }
      }

      const mergedNotes = [
        existingDraft.rawNotes || existingDraft.content,
        `\n[${cluster ? `Cụm: ${cluster} | ` : ''}${authorName} - ${title}]:\n${rawNotes}`,
      ]
        .filter(Boolean)
        .join('\n')
        .trim();
      const mergedContent = [
        existingDraft.content,
        `\n**📌 ${title}** (${authorName})\n${rawNotes}`,
      ]
        .filter(Boolean)
        .join('\n')
        .trim();

      item = await prisma.changelog.update({
        where: { id: existingDraft.id },
        data: {
          title: existingDraft.title.includes(title) ? existingDraft.title : `${existingDraft.title} & ${clusterPrefix}${title}`.slice(0, 250),
          category,
          tags: JSON.stringify(existingTags),
          rawNotes: mergedNotes.slice(0, 50_000),
          content: mergedContent.slice(0, 50_000),
          aiRefined: false,
        },
      });
      emit('changelog:updated', item);
    } else {
      const formattedInitialContent = cluster
        ? `## 🌐 ${cluster}\n**📌 ${title}**\n${rawNotes}`
        : rawNotes;
      const formattedInitialNotes = cluster
        ? `[Cụm: ${cluster} | ${authorName} - ${title}]:\n${rawNotes}`
        : rawNotes;

      item = await prisma.changelog.create({
        data: {
          version,
          title: cluster && !title.includes(cluster) ? `[${cluster}] ${title}`.slice(0, 250) : title,
          category,
          tags: JSON.stringify(clusterTags),
          rawNotes: formattedInitialNotes,
          content: formattedInitialContent,
          status: 'DRAFT',
          authorId,
          authorName,
        },
      });
      emit('changelog:created', item);
    }

    await logAudit({
      action: patched ? 'changelog.bot_patch' : 'changelog.bot_create',
      actorId: authorId,
      actorName: authorName,
      metadata: { id: item.id, version: item.version, cluster: cluster || null, patched },
    });

    res.status(patched ? 200 : 201).json({
      success: true,
      patched,
      id: item.id,
      data: item,
    });
  } catch (error) { next(error); }
};

/**
 * PUT /api/changelogs/:id
 */
export const updateChangelog = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.changelog.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }

    const data = normalizeChangelog(req.body, { partial: true });

    const updated = await prisma.changelog.update({
      where: { id },
      data,
    });

    emit('changelog:updated', updated);

    await logAudit({
      action: 'changelog.update',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: updated.id, version: updated.version, fields: Object.keys(data) },
    });

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * DELETE /api/changelogs/:id
 */
export const deleteChangelog = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.changelog.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }

    let discordMessageDeleted = false;
    if (
      String(req.query?.deleteDiscordMessage || '').toLowerCase() === 'true' &&
      process.env.BOT_TOKEN &&
      existing.discordChannelId &&
      existing.discordMessageId
    ) {
      discordMessageDeleted = await deleteChannelMessage(existing.discordChannelId, existing.discordMessageId)
        .then(() => true)
        .catch((err) => {
          console.warn('[CHANGELOG DELETE DISCORD WARN]', err.message);
          return false;
        });
    }

    await prisma.changelog.delete({ where: { id } });

    emit('changelog:deleted', { id });

    await logAudit({
      action: 'changelog.delete',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id, version: existing.version, title: existing.title, discordMessageDeleted },
    });

    res.json({ success: true, message: 'Đã xóa changelog thành công', discordMessageDeleted });
  } catch (error) { next(error); }
};

/**
 * POST /api/changelogs/:id/publish
 * Xuất bản changelog, hỗ trợ gửi trực tiếp lên Discord nếu BOT_TOKEN sẵn sàng
 */
export const publishChangelog = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.changelog.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }

    const discordChannelId = req.body.discordChannelId || req.body.channelId || existing.discordChannelId;
    let discordMessageId = req.body.discordMessageId || req.body.messageId || existing.discordMessageId;

    // Nếu thực thi thực tế có BOT_TOKEN và chưa có discordMessageId truyền sẵn thì gửi thật lên Discord
    if (discordChannelId && !req.body.discordMessageId && process.env.BOT_TOKEN) {
      try {
        const files = [];
        let bannerImageUrl = req.body.bannerUrl || null;
        if (req.body.imageFile) {
          const attachment = extractBannerAttachment(req.body.imageFile, 'changelog_banner');
          if (attachment) {
            files.push(attachment.file);
            bannerImageUrl = attachment.attachmentUrl;
          }
        }
        const mentionText = resolveRequestMentionText(req.body?.mentionText, { fallbackDefault: true });
        const payload = buildDiscordChangelogEmbedPayload({
          version: existing.version,
          title: existing.title,
          category: existing.category,
          summary: existing.aiSummary || '',
          content: existing.content,
          bannerImageUrl,
          authorName: existing.authorName || req.user?.username || 'Admin',
          color: req.body.color || null,
          mentionText,
        });
        const sent = files.length
          ? await sendChannelMessageMultipart(discordChannelId, payload, files)
          : await sendChannelMessage(discordChannelId, payload);
        if (sent?.id) {
          discordMessageId = sent.id;
          await addMessageReactions(discordChannelId, sent.id, ['👍', '👎']).catch((reactErr) => {
            console.warn('[CHANGELOG PUBLISH REACTION WARN]', reactErr.message);
          });
        }
      } catch (err) {
        console.warn('[CHANGELOG PUBLISH DISCORD WARN]', err.message);
      }
    }

    const data = {
      status: 'PUBLISHED',
      publishedAt: new Date(),
    };
    if (discordChannelId) {
      data.discordChannelId = cleanString(discordChannelId, { max: 32 });
    }
    if (discordMessageId) {
      data.discordMessageId = cleanString(discordMessageId, { max: 32 });
    }

    const published = await prisma.changelog.update({
      where: { id },
      data,
    });

    emit('changelog:published', published);

    await logAudit({
      action: 'changelog.publish',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: published.id, version: published.version, discordChannelId, discordMessageId },
    });

    res.json({ success: true, data: published });
  } catch (error) { next(error); }
};

/**
 * POST /api/changelogs/:id/ai-refine
 * AI định dạng Markdown chuyên nghiệp, sửa lỗi diễn đạt, tóm tắt
 */
export const refineChangelogAi = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const changelog = await prisma.changelog.findUnique({ where: { id } });
    if (!changelog) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }

    const rawInput = req.body?.rawNotes || changelog.rawNotes || changelog.content;
    const refined = await refineChangelogWithAi({
      rawNotes: rawInput,
      content: changelog.content,
      category: changelog.category,
      version: changelog.version,
      title: changelog.title,
    });

    const updated = await prisma.changelog.update({
      where: { id },
      data: {
        content: refined.content,
        aiRefined: true,
        aiSummary: refined.summary,
      },
    });

    emit('changelog:updated', updated);

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/changelogs/ai-summary
 * Tổng hợp nhiều bản nháp (DRAFT) và/hoặc ghi chú thô thành một bản Broadcast Changelog chuyên nghiệp
 */
export const synthesizeBroadcastAi = async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 30)
      : [];
    const rawNotes = req.body?.rawNotes ? cleanString(req.body.rawNotes, { max: 20_000, allowEmpty: true, trim: false }) : '';
    const version = req.body?.version ? cleanString(req.body.version, { max: 50, allowEmpty: true }) : '';
    const title = req.body?.title ? cleanString(req.body.title, { max: 255, allowEmpty: true }) : '';

    let items = [];
    if (ids.length) {
      items = await prisma.changelog.findMany({
        where: { id: { in: ids } },
        orderBy: { createdAt: 'asc' },
      });
    } else if (!rawNotes.trim()) {
      items = await prisma.changelog.findMany({
        where: { status: 'DRAFT' },
        orderBy: { createdAt: 'asc' },
        take: 15,
      });
    }

    const synthesized = await synthesizeBroadcastChangelog({
      items,
      rawNotes,
      version,
      title,
    });

    res.json({
      success: true,
      data: {
        ...synthesized,
        sourceIds: items.map((it) => it.id),
      },
    });
  } catch (error) { next(error); }
};

/**
 * Nếu bannerUrl trỏ về file upload cục bộ (/uploads/config/... hoặc localhost/127.0.0.1), đọc buffer để gửi multipart cho Discord (không phụ thuộc web domain public)
 */
async function resolveLocalBannerAttachment(rawBannerUrl = '') {
  const raw = String(rawBannerUrl || '').trim();
  if (!raw) return null;

  let pathname = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      if (!/^(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])$/i.test(parsed.hostname)) {
        return null;
      }
      pathname = parsed.pathname || '';
    } catch {
      return null;
    }
  }

  const match = /^\/?uploads\/(config|banners)\/([a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif))$/i.exec(pathname);
  if (!match) return null;
  const folder = match[1].toLowerCase();
  const fileName = match[2];
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return null;

  try {
    const filePath = join(process.cwd(), 'uploads', folder, fileName);
    const content = await readFile(filePath);
    return {
      file: { name: fileName, content },
      attachmentUrl: `attachment://${fileName}`,
      localPath: `/uploads/${folder}/${fileName}`,
    };
  } catch {
    return null;
  }
}

function extractScheduleMeta(tags = []) {
  for (const tag of parseChangelogTagsArray(tags)) {
    if (tag.startsWith('sched:')) {
      try {
        const parsed = JSON.parse(tag.slice('sched:'.length));
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {}
    }
  }
  return null;
}

function extractSavedMentionTag(tags = []) {
  for (const tag of parseChangelogTagsArray(tags)) {
    if (tag.startsWith('mention:')) {
      const value = tag.slice('mention:'.length).trim();
      return value.toLowerCase() === 'none' ? '' : value;
    }
  }
  return undefined;
}

function buildScheduleTags(meta, existingTags = []) {
  const base = parseChangelogTagsArray(existingTags).filter(
    (t) => t !== 'scheduled' && !t.startsWith('sched:'),
  );
  return [...new Set([...base, 'scheduled', `sched:${JSON.stringify(meta)}`])];
}

function extractClusterNamesFromRow(row) {
  const clusters = new Set();
  for (const tag of parseChangelogTagsArray(row?.tags)) {
    if (/^(?:cụm|cluster)\s*:/i.test(tag)) {
      const name = tag.replace(/^(?:cụm|cluster)\s*:\s*/i, '').trim();
      if (name) clusters.add(name);
    }
  }
  const titleMatch = /^\[([^\]]+)\]/.exec(String(row?.title || '').trim());
  if (titleMatch?.[1] && !/^(?:FEATURE|BUGFIX|IMPROVEMENT|SECURITY|BALANCE|EVENT|GENERAL|v?\d)/i.test(titleMatch[1].trim())) {
    clusters.add(titleMatch[1].trim());
  }
  for (const match of String(row?.content || '').matchAll(/^###\s+(?:🌐\s*)?Cụm:\s*(.+)$/gim)) {
    const raw = String(match[1] || '').split('—')[0].trim();
    if (raw) {
      for (const part of raw.split('&')) {
        const cleaned = part.trim();
        if (cleaned) clusters.add(cleaned);
      }
    }
  }
  return [...clusters];
}

function collectPreservedClusterTags({ sourceRows = [], existingTarget = null, title = '', content = '' } = {}) {
  const seen = new Set();
  const ordered = [];
  const pushCluster = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(`Cụm: ${clean}`);
  };
  for (const row of sourceRows) {
    for (const c of extractClusterNamesFromRow(row)) pushCluster(c);
  }
  if (existingTarget) {
    for (const c of extractClusterNamesFromRow(existingTarget)) pushCluster(c);
  }
  for (const c of extractClusterNamesFromRow({ title, content, tags: '[]' })) pushCluster(c);
  return ordered;
}

/**
 * Shared Discord publishing pipeline used by both live Broadcast & Scheduled Publish
 */
async function publishToDiscordChannel({
  version,
  title,
  category,
  summary = '',
  content,
  discordChannelId,
  authorName = 'Ban Quản Trị',
  color = '#0A84FF',
  mentionText = '',
  files = [],
  bannerImageUrl = null,
  autoCrosspost = false,
  createThread = false,
  pinMessage = false,
  editExistingMessage = false,
  existingTarget = null,
}) {
  let discordMessageId = existingTarget?.discordMessageId || null;
  let updatedInPlace = false;
  let crossposted = false;
  let threadCreated = false;
  let pinned = false;

  if (!process.env.BOT_TOKEN || !/^\d{15,22}$/.test(String(discordChannelId || ''))) {
    return { discordMessageId: null, updatedInPlace, crossposted, threadCreated, pinned };
  }

  const payload = buildDiscordChangelogEmbedPayload({
    version,
    title,
    category,
    summary,
    content,
    bannerImageUrl,
    authorName,
    color,
    mentionText,
  });

  if (
    editExistingMessage &&
    existingTarget?.discordMessageId &&
    existingTarget?.discordChannelId === discordChannelId &&
    files.length === 0
  ) {
    try {
      const edited = await editChannelMessage(discordChannelId, existingTarget.discordMessageId, {
        content: payload.content ?? '',
        embeds: payload.embeds,
        allowedMentions: { parse: [] },
      });
      if (edited?.id) {
        discordMessageId = edited.id;
        updatedInPlace = true;
      }
    } catch (editErr) {
      if (editErr?.status !== 404) throw editErr;
    }
  }

  if (!updatedInPlace) {
    const sent = files.length
      ? await sendChannelMessageMultipart(discordChannelId, payload, files)
      : await sendChannelMessage(discordChannelId, payload);

    discordMessageId = sent?.id || discordMessageId;
    if (sent?.id) {
      await addMessageReactions(discordChannelId, sent.id, ['👍', '👎']).catch((reactErr) => {
        console.warn('[CHANGELOG BROADCAST REACTION WARN]', reactErr.message);
      });

      if (autoCrosspost) {
        crossposted = await crosspostChannelMessage(discordChannelId, sent.id)
          .then(() => true)
          .catch((cpErr) => {
            console.warn('[CHANGELOG CROSSPOST WARN]', cpErr.message);
            return false;
          });
      }

      if (createThread) {
        threadCreated = await createMessageThread(discordChannelId, sent.id, {
          name: `💬 Thảo luận [${version}] ${title}`.slice(0, 95),
        })
          .then(() => true)
          .catch((thErr) => {
            console.warn('[CHANGELOG THREAD WARN]', thErr.message);
            return false;
          });
      }

      if (pinMessage) {
        pinned = await pinChannelMessage(discordChannelId, sent.id)
          .then(() => true)
          .catch((pinErr) => {
            console.warn('[CHANGELOG PIN WARN]', pinErr.message);
            return false;
          });
      }
    }
  }

  return { discordMessageId, updatedInPlace, crossposted, threadCreated, pinned };
}

/**
 * POST /api/changelogs/broadcast
 * Lưu và Broadcast Changelog kèm Banner Image trực tiếp lên kênh Discord
 */
export const broadcastChangelog = async (req, res, next) => {
  try {
    const version = cleanString(req.body?.version || `v${new Date().toISOString().slice(2, 10).replace(/-/g, '.')}`, { field: 'version', min: 1, max: 50 });
    const title = cleanString(req.body?.title || 'Bản Cập Nhật Hệ Thống', { field: 'title', min: 1, max: 255 });
    const category = cleanString(req.body?.category || 'FEATURE', { field: 'category', max: 50 }) || 'FEATURE';
    const content = cleanString(req.body?.content, { field: 'content', min: 1, max: 50_000, trim: false });
    const summary = req.body?.summary ? cleanString(req.body.summary, { max: 2000, allowEmpty: true }) : '';
    const rawNotes = req.body?.rawNotes ? cleanString(req.body.rawNotes, { max: 50_000, allowEmpty: true, trim: false }) : content;
    const discordChannelId = cleanString(req.body?.discordChannelId || req.body?.channelId, { field: 'discordChannelId', min: 5, max: 32 });
    const color = req.body?.color ? cleanString(req.body.color, { max: 16, allowEmpty: true }) : '#F59E0B';
    const sourceIds = Array.isArray(req.body?.sourceIds) ? req.body.sourceIds.map((v) => String(v || '').trim()).filter(Boolean) : [];
    const targetChangelogId = req.body?.changelogId ? cleanString(req.body.changelogId, { max: 64, allowEmpty: true }) : null;
    const editExistingMessage = cleanBoolean(req.body?.editExistingMessage ?? false);
    const autoCrosspost = cleanBoolean(req.body?.autoCrosspost ?? false);
    const createThread = cleanBoolean(req.body?.createThread ?? false);
    const pinMessage = cleanBoolean(req.body?.pinMessage ?? false);

    const files = [];
    let bannerImageUrl = null;
    let savedBannerPublicUrl = null;

    if (req.body?.imageFile && String(req.body.imageFile).startsWith('data:image/')) {
      const saved = await saveImmutableImage({
        dataUrl: String(req.body.imageFile),
        directory: CHANGELOG_UPLOADS_DIR,
        maxBytes: 5 * 1024 * 1024,
      });
      savedBannerPublicUrl = publicAssetUrl(`uploads/config/${saved.fileName}`, req);
      const attachment = extractBannerAttachment(req.body.imageFile, 'changelog_banner');
      if (attachment) {
        files.push(attachment.file);
        bannerImageUrl = attachment.attachmentUrl;
      }
    } else if (req.body?.bannerUrl) {
      const rawUrl = String(req.body.bannerUrl).trim();
      const localAttach = await resolveLocalBannerAttachment(rawUrl);
      if (localAttach) {
        files.push(localAttach.file);
        bannerImageUrl = localAttach.attachmentUrl;
        savedBannerPublicUrl = publicAssetUrl(localAttach.localPath.replace(/^\/+/, ''), req);
      } else if (rawUrl.startsWith('/uploads/')) {
        savedBannerPublicUrl = publicAssetUrl(rawUrl.replace(/^\/+/, ''), req);
        bannerImageUrl = savedBannerPublicUrl;
      } else {
        bannerImageUrl = cleanHttpUrl(rawUrl, { nullable: false });
        savedBannerPublicUrl = bannerImageUrl;
      }
    }

    if (Array.isArray(req.body?.extraImageFiles)) {
      const extraList = req.body.extraImageFiles.slice(0, 4);
      extraList.forEach((rawExtra, idx) => {
        if (!rawExtra || !String(rawExtra).startsWith('data:image/')) return;
        const extraAttachment = extractBannerAttachment(String(rawExtra), `changelog_extra_${idx + 1}`);
        if (extraAttachment?.file) {
          files.push(extraAttachment.file);
        }
      });
    }

    const existingTarget = targetChangelogId
      ? await prisma.changelog.findUnique({ where: { id: targetChangelogId } })
      : null;

    let mentionText;
    if (req.body?.mentionText !== undefined && req.body?.mentionText !== null) {
      mentionText = resolveRequestMentionText(req.body.mentionText, { fallbackDefault: false });
    } else if (editExistingMessage && existingTarget) {
      const savedMention = extractSavedMentionTag(existingTarget.tags);
      mentionText = savedMention !== undefined ? savedMention : '';
    } else {
      mentionText = DEFAULT_CHANGELOG_MENTION;
    }

    const sourceRows = sourceIds.length
      ? await prisma.changelog.findMany({
          where: { id: { in: sourceIds } },
          select: { id: true, title: true, content: true, tags: true },
        })
      : [];

    const dispatchResult = await publishToDiscordChannel({
      version,
      title,
      category,
      summary,
      content,
      discordChannelId,
      authorName: req.user?.username || 'Ban Quản Trị',
      color,
      mentionText,
      files,
      bannerImageUrl,
      autoCrosspost,
      createThread,
      pinMessage,
      editExistingMessage,
      existingTarget,
    });

    const discordMessageId = req.body?.discordMessageId || dispatchResult.discordMessageId || null;
    const { updatedInPlace, crossposted, threadCreated, pinned } = dispatchResult;

    const preservedClusterTags = collectPreservedClusterTags({
      sourceRows,
      existingTarget,
      title,
      content,
    });
    const tagsList = [...new Set(['broadcast', ...preservedClusterTags])];
    if (savedBannerPublicUrl) tagsList.push(`banner:${savedBannerPublicUrl}`);
    if (pinned) tagsList.push('pinned');
    else if (updatedInPlace && parseChangelogTagsArray(existingTarget?.tags).includes('pinned')) tagsList.push('pinned');
    tagsList.push(`mention:${mentionText || 'none'}`);

    let publishedRecord;
    if (existingTarget) {
      publishedRecord = await prisma.changelog.update({
        where: { id: existingTarget.id },
        data: {
          version,
          title,
          category,
          content,
          rawNotes,
          aiSummary: summary || existingTarget.aiSummary,
          aiRefined: true,
          status: 'PUBLISHED',
          discordChannelId,
          discordMessageId: discordMessageId || existingTarget.discordMessageId,
          publishedAt: existingTarget.publishedAt || new Date(),
          tags: JSON.stringify(tagsList),
        },
      });
    }

    if (!publishedRecord) {
      publishedRecord = await prisma.changelog.create({
        data: {
          version,
          title,
          category,
          content,
          rawNotes,
          aiSummary: summary || null,
          aiRefined: true,
          status: 'PUBLISHED',
          authorId: req.user?.discordId || 'system',
          authorName: req.user?.username || 'Admin',
          discordChannelId,
          discordMessageId,
          publishedAt: new Date(),
          tags: JSON.stringify(tagsList),
        },
      });
    }

    const otherDraftIds = sourceIds.filter((id) => id !== publishedRecord.id);
    if (otherDraftIds.length) {
      await prisma.changelog.updateMany({
        where: { id: { in: otherDraftIds }, status: 'DRAFT' },
        data: { status: 'ARCHIVED' },
      });
    }

    emit('changelog:published', publishedRecord);

    await logAudit({
      action: updatedInPlace ? 'changelog.edit_broadcast' : 'changelog.broadcast',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: {
        id: publishedRecord.id,
        version,
        discordChannelId,
        discordMessageId,
        updatedInPlace,
        crossposted,
        threadCreated,
        pinned,
        archivedDrafts: otherDraftIds.length,
        hasBanner: Boolean(savedBannerPublicUrl || files.length),
      },
    });

    res.status(updatedInPlace ? 200 : 201).json({
      success: true,
      data: publishedRecord,
      bannerUrl: savedBannerPublicUrl,
      discordMessageId,
      updatedInPlace,
      crossposted,
      threadCreated,
      pinned,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/changelogs/:id/pin
 * Ghim hoặc bỏ ghim tin nhắn Changelog đã phát trên Discord
 */
export const togglePinChangelog = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.changelog.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }
    if (!existing.discordChannelId || !existing.discordMessageId) {
      return res.status(400).json({ success: false, message: 'Bản tin này chưa có tin nhắn Discord để ghim.' });
    }

    const currentTags = parseChangelogTagsArray(existing.tags);
    const currentlyPinned = currentTags.includes('pinned');
    const nextPinned = req.body?.pinned !== undefined ? cleanBoolean(req.body.pinned) : !currentlyPinned;

    if (process.env.BOT_TOKEN) {
      if (nextPinned) {
        await pinChannelMessage(existing.discordChannelId, existing.discordMessageId);
      } else {
        await unpinChannelMessage(existing.discordChannelId, existing.discordMessageId);
      }
    }

    const updatedTags = nextPinned
      ? [...new Set([...currentTags, 'pinned'])]
      : currentTags.filter((t) => t !== 'pinned');

    const updated = await prisma.changelog.update({
      where: { id },
      data: { tags: JSON.stringify(updatedTags) },
    });

    emit('changelog:updated', updated);

    await logAudit({
      action: 'changelog.pin',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id, pinned: nextPinned, discordChannelId: existing.discordChannelId, discordMessageId: existing.discordMessageId },
    });

    res.json({ success: true, pinned: nextPinned, data: updated });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/changelogs/schedule-broadcast
 * Lên lịch tự động phát sóng Changelog vào thời điểm chỉ định (không cần chỉnh DB schema)
 */
export const scheduleBroadcastChangelog = async (req, res, next) => {
  try {
    const version = cleanString(req.body?.version || `v${new Date().toISOString().slice(2, 10).replace(/-/g, '.')}`, { field: 'version', min: 1, max: 50 });
    const title = cleanString(req.body?.title || 'Bản Cập Nhật Hệ Thống', { field: 'title', min: 1, max: 255 });
    const category = cleanString(req.body?.category || 'FEATURE', { field: 'category', max: 50 }) || 'FEATURE';
    const content = cleanString(req.body?.content, { field: 'content', min: 1, max: 50_000, trim: false });
    const summary = req.body?.summary ? cleanString(req.body.summary, { max: 2000, allowEmpty: true }) : '';
    const rawNotes = req.body?.rawNotes ? cleanString(req.body.rawNotes, { max: 50_000, allowEmpty: true, trim: false }) : content;
    const discordChannelId = cleanString(req.body?.discordChannelId || req.body?.channelId, { field: 'discordChannelId', min: 15, max: 32 });
    if (!/^\d{15,22}$/.test(discordChannelId)) {
      throw new ValidationError('Kênh Discord mục tiêu không hợp lệ.');
    }

    const scheduledDate = cleanDate(req.body?.scheduledAt, 'scheduledAt');
    const nowMs = Date.now();
    if (scheduledDate.getTime() <= nowMs + 5_000) {
      throw new ValidationError('Thời gian hẹn giờ phát sóng phải ở tương lai (sau ít nhất 15 giây).');
    }
    if (scheduledDate.getTime() > nowMs + 60 * 86400_000) {
      throw new ValidationError('Chỉ hỗ trợ hẹn giờ tối đa 60 ngày tới.');
    }

    const color = req.body?.color ? cleanString(req.body.color, { max: 16, allowEmpty: true }) : '#F59E0B';
    const mentionText = resolveRequestMentionText(req.body?.mentionText, { fallbackDefault: true });
    const sourceIds = Array.isArray(req.body?.sourceIds) ? req.body.sourceIds.map((v) => String(v || '').trim()).filter(Boolean) : [];
    const targetChangelogId = req.body?.changelogId ? cleanString(req.body.changelogId, { max: 64, allowEmpty: true }) : null;
    const autoCrosspost = cleanBoolean(req.body?.autoCrosspost ?? false);
    const createThread = cleanBoolean(req.body?.createThread ?? false);
    const pinMessage = cleanBoolean(req.body?.pinMessage ?? false);

    let bannerLocalPath = '';
    let externalBannerUrl = '';
    if (req.body?.imageFile && String(req.body.imageFile).startsWith('data:image/')) {
      const saved = await saveImmutableImage({
        dataUrl: String(req.body.imageFile),
        directory: CHANGELOG_UPLOADS_DIR,
        maxBytes: 5 * 1024 * 1024,
      });
      bannerLocalPath = `/uploads/config/${saved.fileName}`;
    } else if (req.body?.bannerUrl) {
      const rawUrl = String(req.body.bannerUrl).trim();
      const localMatch = /^\/?uploads\/(config|banners)\/[a-zA-Z0-9._-]+$/i.exec(rawUrl);
      if (localMatch) {
        bannerLocalPath = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`;
      } else {
        externalBannerUrl = cleanHttpUrl(rawUrl, { nullable: false });
      }
    }

    const schedMeta = {
      scheduledAt: scheduledDate.toISOString(),
      authorId: req.user?.discordId || 'system',
      authorName: req.user?.username || 'Admin',
      mentionText,
      color,
      autoCrosspost,
      createThread,
      pinMessage,
      sourceIds,
      bannerLocalPath,
      bannerUrl: externalBannerUrl,
      attempts: 0,
    };

    const existingTarget = targetChangelogId
      ? await prisma.changelog.findUnique({ where: { id: targetChangelogId } })
      : null;

    const sourceRows = sourceIds.length
      ? await prisma.changelog.findMany({
          where: { id: { in: sourceIds } },
          select: { id: true, title: true, content: true, tags: true },
        })
      : [];
    const preservedClusterTags = collectPreservedClusterTags({
      sourceRows,
      existingTarget,
      title,
      content,
    });

    let saved;
    if (existingTarget && ['DRAFT', 'SCHEDULED'].includes(existingTarget.status)) {
      saved = await prisma.changelog.update({
        where: { id: existingTarget.id },
        data: {
          version,
          title,
          category,
          content,
          rawNotes,
          aiSummary: summary || existingTarget.aiSummary,
          aiRefined: true,
          status: 'SCHEDULED',
          discordChannelId,
          tags: JSON.stringify(
            buildScheduleTags(schedMeta, [...parseChangelogTagsArray(existingTarget.tags), ...preservedClusterTags]),
          ),
        },
      });
      emit('changelog:updated', saved);
    } else {
      saved = await prisma.changelog.create({
        data: {
          version,
          title,
          category,
          content,
          rawNotes,
          aiSummary: summary || null,
          aiRefined: true,
          status: 'SCHEDULED',
          authorId: req.user?.discordId || 'system',
          authorName: req.user?.username || 'Admin',
          discordChannelId,
          tags: JSON.stringify(buildScheduleTags(schedMeta, preservedClusterTags)),
        },
      });
      emit('changelog:created', saved);
    }

    await logAudit({
      action: 'changelog.schedule_broadcast',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: saved.id, version, scheduledAt: schedMeta.scheduledAt, discordChannelId },
    });

    res.status(201).json({
      success: true,
      scheduledAt: schedMeta.scheduledAt,
      data: saved,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * Thực thi phát sóng 1 bản tin SCHEDULED đã được claim sang PUBLISHING và cập nhật DB -> PUBLISHED
 */
async function dispatchScheduledChangelogRow(row, meta = {}, { fallbackAuthorName = 'Ban Quản Trị' } = {}) {
  const files = [];
  let bannerImageUrl = meta?.bannerUrl || null;
  if (meta?.bannerLocalPath) {
    const localAttach = await resolveLocalBannerAttachment(meta.bannerLocalPath);
    if (localAttach) {
      files.push(localAttach.file);
      bannerImageUrl = localAttach.attachmentUrl;
    }
  }

  const resolvedMention =
    meta?.mentionText !== undefined && meta?.mentionText !== null
      ? normalizeChangelogMentionText(meta.mentionText, { fallbackDefault: false })
      : DEFAULT_CHANGELOG_MENTION;

  const dispatchResult = await publishToDiscordChannel({
    version: row.version,
    title: row.title,
    category: row.category,
    summary: row.aiSummary || '',
    content: row.content,
    discordChannelId: row.discordChannelId,
    authorName: meta?.authorName || row.authorName || fallbackAuthorName,
    color: meta?.color || '#0A84FF',
    mentionText: resolvedMention,
    files,
    bannerImageUrl,
    autoCrosspost: Boolean(meta?.autoCrosspost),
    createThread: Boolean(meta?.createThread),
    pinMessage: Boolean(meta?.pinMessage),
  });

  const preservedClusterTags = collectPreservedClusterTags({
    existingTarget: row,
    title: row.title,
    content: row.content,
  });
  const nextTags = [...new Set(['broadcast', ...preservedClusterTags])];
  if (meta?.bannerLocalPath) nextTags.push(`banner:${meta.bannerLocalPath}`);
  else if (meta?.bannerUrl) nextTags.push(`banner:${meta.bannerUrl}`);
  if (dispatchResult.pinned) nextTags.push('pinned');
  nextTags.push(`mention:${resolvedMention || 'none'}`);

  const updated = await prisma.changelog.update({
    where: { id: row.id },
    data: {
      status: 'PUBLISHED',
      publishedAt: new Date(),
      discordMessageId: dispatchResult.discordMessageId || row.discordMessageId,
      tags: JSON.stringify(nextTags),
    },
  });

  const sourceIds = Array.isArray(meta?.sourceIds) ? meta.sourceIds.filter((sid) => sid && sid !== row.id) : [];
  if (sourceIds.length) {
    await prisma.changelog.updateMany({
      where: { id: { in: sourceIds }, status: 'DRAFT' },
      data: { status: 'ARCHIVED' },
    });
  }

  emit('changelog:published', updated);
  return { updated, dispatchResult };
}

/**
 * POST /api/changelogs/schedule/run-due
 * Kiểm tra và phát sóng các bản tin SCHEDULED đã đến hạn
 */
export const runDueScheduledChangelogs = async (_req, res, next) => {
  try {
    const scheduledRows = await prisma.changelog.findMany({
      where: { status: 'SCHEDULED' },
      orderBy: { createdAt: 'asc' },
      take: 10,
    });

    const nowMs = Date.now();
    const published = [];

    for (const row of scheduledRows) {
      const meta = extractScheduleMeta(row.tags);
      const schedMs = meta?.scheduledAt ? new Date(meta.scheduledAt).getTime() : 0;
      if (!Number.isFinite(schedMs) || schedMs <= 0 || schedMs > nowMs) {
        continue;
      }

      const claimed = await prisma.changelog.updateMany({
        where: { id: row.id, status: 'SCHEDULED' },
        data: { status: 'PUBLISHING' },
      });
      if (!claimed?.count) continue;

      try {
        const { updated, dispatchResult } = await dispatchScheduledChangelogRow(row, meta || {});
        published.push({
          ...updated,
          authorId: meta?.authorId || row.authorId,
          crossposted: dispatchResult.crossposted,
          threadCreated: dispatchResult.threadCreated,
          pinned: dispatchResult.pinned,
        });
      } catch (err) {
        const nextAttempts = Number(meta?.attempts || 0) + 1;
        const fallbackStatus = nextAttempts < 3 ? 'SCHEDULED' : 'DRAFT';
        const nextMeta = { ...(meta || {}), attempts: nextAttempts, lastError: String(err.message || '').slice(0, 300) };
        await prisma.changelog.update({
          where: { id: row.id },
          data: {
            status: fallbackStatus,
            tags: JSON.stringify(buildScheduleTags(nextMeta, row.tags)),
          },
        }).catch(() => {});
        console.warn(`[CHANGELOG SCHEDULED RUN-DUE ERROR] ${row.id}:`, err.message);
      }
    }

    res.json({
      success: true,
      processedCount: published.length,
      published,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/changelogs/:id/publish-now
 * Phát sóng ngay một bản tin đang ở trạng thái SCHEDULED trước thời hạn
 */
export const publishScheduledChangelogNow = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.changelog.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }
    if (String(existing.status || '').toUpperCase() !== 'SCHEDULED') {
      return res.status(400).json({ success: false, message: 'Chỉ có thể phát ngay bản tin đang ở trạng thái SCHEDULED.' });
    }

    const claimed = await prisma.changelog.updateMany({
      where: { id, status: 'SCHEDULED' },
      data: { status: 'PUBLISHING' },
    });
    if (!claimed?.count) {
      return res.status(409).json({ success: false, message: 'Bản tin đang được phát sóng hoặc đã đổi trạng thái.' });
    }

    const meta = extractScheduleMeta(existing.tags) || {};
    try {
      const { updated, dispatchResult } = await dispatchScheduledChangelogRow(existing, meta, {
        fallbackAuthorName: req.user?.username || 'Ban Quản Trị',
      });

      await logAudit({
        action: 'changelog.publish_scheduled_now',
        actorId: req.user?.discordId || 'system',
        actorName: req.user?.username || 'Admin',
        metadata: {
          id,
          version: updated.version,
          discordChannelId: updated.discordChannelId,
          discordMessageId: updated.discordMessageId,
          pinned: dispatchResult.pinned,
        },
      });

      res.json({
        success: true,
        data: updated,
        discordMessageId: updated.discordMessageId,
        crossposted: dispatchResult.crossposted,
        threadCreated: dispatchResult.threadCreated,
        pinned: dispatchResult.pinned,
      });
    } catch (err) {
      await prisma.changelog.update({
        where: { id },
        data: { status: 'SCHEDULED' },
      }).catch(() => {});
      throw err;
    }
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/changelogs/:id/reschedule
 * Đổi giờ hẹn hoặc kênh phát cho một bản tin đang ở trạng thái SCHEDULED
 */
export const rescheduleChangelog = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.changelog.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy changelog' });
    }
    if (String(existing.status || '').toUpperCase() !== 'SCHEDULED') {
      return res.status(400).json({ success: false, message: 'Chỉ có thể đổi giờ hẹn cho bản tin đang ở trạng thái SCHEDULED.' });
    }

    const scheduledDate = cleanDate(req.body?.scheduledAt, 'scheduledAt');
    const nowMs = Date.now();
    if (scheduledDate.getTime() <= nowMs + 5_000) {
      throw new ValidationError('Thời gian hẹn giờ mới phải ở tương lai (sau ít nhất 15 giây).');
    }
    if (scheduledDate.getTime() > nowMs + 60 * 86400_000) {
      throw new ValidationError('Chỉ hỗ trợ hẹn giờ tối đa 60 ngày tới.');
    }

    let nextChannelId = existing.discordChannelId;
    if (req.body?.discordChannelId !== undefined) {
      const candidate = cleanString(req.body.discordChannelId, { field: 'discordChannelId', min: 15, max: 32 });
      if (!/^\d{15,22}$/.test(candidate)) {
        throw new ValidationError('Kênh Discord mục tiêu không hợp lệ.');
      }
      nextChannelId = candidate;
    }

    const currentMeta = extractScheduleMeta(existing.tags) || {};
    const nextMeta = {
      ...currentMeta,
      scheduledAt: scheduledDate.toISOString(),
      attempts: 0,
    };

    const updated = await prisma.changelog.update({
      where: { id },
      data: {
        discordChannelId: nextChannelId,
        tags: JSON.stringify(buildScheduleTags(nextMeta, existing.tags)),
      },
    });

    emit('changelog:updated', updated);

    await logAudit({
      action: 'changelog.reschedule',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id, scheduledAt: nextMeta.scheduledAt, discordChannelId: nextChannelId },
    });

    res.json({
      success: true,
      scheduledAt: nextMeta.scheduledAt,
      data: updated,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/changelogs/stats
 * Tổng hợp thống kê Changelog theo trạng thái, phân loại, từng Cụm và phản hồi 👍/👎 trực tiếp từ Discord
 */
export const getChangelogStats = async (_req, res, next) => {
  try {
    const rows = await prisma.changelog.findMany({
      select: {
        id: true,
        version: true,
        title: true,
        category: true,
        status: true,
        tags: true,
        authorName: true,
        discordChannelId: true,
        discordMessageId: true,
        publishedAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: [{ publishedAt: 'desc' }, { updatedAt: 'desc' }],
    });

    const totals = {
      total: rows.length,
      published: 0,
      draft: 0,
      scheduled: 0,
      archived: 0,
    };
    const byCategory = {
      FEATURE: 0,
      IMPROVEMENT: 0,
      BUGFIX: 0,
      SECURITY: 0,
      BALANCE: 0,
      EVENT: 0,
      GENERAL: 0,
    };
    const clusterMap = new Map();

    for (const row of rows) {
      const st = String(row.status || '').toUpperCase();
      if (st === 'PUBLISHED') totals.published += 1;
      else if (st === 'DRAFT') totals.draft += 1;
      else if (st === 'SCHEDULED') totals.scheduled += 1;
      else if (st === 'ARCHIVED') totals.archived += 1;

      const cat = String(row.category || 'GENERAL').toUpperCase();
      byCategory[cat] = (byCategory[cat] || 0) + 1;

      const rowClusters = extractClusterNamesFromRow(row);
      const effectiveClusters = rowClusters.length ? rowClusters : ['Toàn Hệ Thống'];
      const ts = new Date(row.publishedAt || row.updatedAt || row.createdAt).toISOString();

      for (const cName of effectiveClusters) {
        const entry = clusterMap.get(cName) || {
          cluster: cName,
          published: 0,
          draft: 0,
          scheduled: 0,
          total: 0,
          lastUpdatedAt: ts,
        };
        entry.total += 1;
        if (st === 'PUBLISHED') entry.published += 1;
        else if (st === 'DRAFT') entry.draft += 1;
        else if (st === 'SCHEDULED') entry.scheduled += 1;
        if (ts > entry.lastUpdatedAt) entry.lastUpdatedAt = ts;
        clusterMap.set(cName, entry);
      }
    }

    const byCluster = [...clusterMap.values()].sort((a, b) => {
      if (b.total !== a.total) return b.total - a.total;
      return b.lastUpdatedAt.localeCompare(a.lastUpdatedAt);
    });

    const recentPublished = rows
      .filter((r) => r.status === 'PUBLISHED' && r.discordChannelId && r.discordMessageId)
      .slice(0, 5);

    const recentFeedback = await Promise.all(
      recentPublished.map(async (item) => {
        const live = await fetchLiveReactionsForMessage(item.discordChannelId, item.discordMessageId);
        const likes = live?.likes ?? 0;
        const dislikes = live?.dislikes ?? 0;
        const totalVotes = likes + dislikes;
        const approvalRate = totalVotes > 0 ? Math.round((likes / totalVotes) * 100) : null;
        return {
          id: item.id,
          version: item.version,
          title: item.title,
          discordChannelId: item.discordChannelId,
          discordMessageId: item.discordMessageId,
          publishedAt: item.publishedAt,
          likes,
          dislikes,
          approvalRate,
        };
      }),
    );

    res.json({
      success: true,
      data: {
        totals,
        byCategory,
        byCluster,
        recentFeedback,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Tự động thu thập danh sách Admin để gửi thông báo qua Discord DMs:
 * 1. Staff trong Database có role = 'ADMIN'
 * 2. Chủ sở hữu (Guild Owner) và các thành viên có quyền Administrator (0x8) hoặc Admin Role trong Discord Guild
 * 3. Các Discord User ID bổ sung được cấu hình trong schedule.channelId hoặc truyền qua explicitIds
 */
export async function resolveAdminDmRecipients({ explicitIds = [], scheduleChannelId = null } = {}) {
  const recipientsMap = new Map();

  // 1. Lấy từ bảng Staff (role = ADMIN)
  try {
    const staffAdmins = await prisma.staff.findMany({
      where: { role: 'ADMIN' },
      select: { discordId: true, username: true },
    });
    for (const s of staffAdmins) {
      const id = String(s.discordId || '').trim();
      if (/^\d{15,22}$/.test(id)) {
        recipientsMap.set(id, {
          discordId: id,
          username: s.username || `Admin (${id.slice(-4)})`,
          source: 'staff_db',
        });
      }
    }
  } catch {}

  // 2. Lấy từ Discord Guild (Owner + Members có quyền Administrator / Admin Role)
  const guildId = String(process.env.GUILD_ID || '').trim();
  if (process.env.BOT_TOKEN && /^\d{15,22}$/.test(guildId)) {
    try {
      const headers = { Authorization: `Bot ${process.env.BOT_TOKEN}` };
      const [guildRes, rolesRes, membersRes, guildCfg] = await Promise.all([
        fetch(`https://discord.com/api/v10/guilds/${guildId}`, { headers })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, { headers })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
        fetch(`https://discord.com/api/v10/guilds/${guildId}/members?limit=1000`, { headers })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
        prisma.guildConfig.findUnique({ where: { guildId } }).catch(() => null),
      ]);

      const adminRoleIds = new Set();
      if (guildCfg?.adminRoleId && /^\d{15,22}$/.test(guildCfg.adminRoleId)) {
        adminRoleIds.add(String(guildCfg.adminRoleId));
      }
      if (Array.isArray(rolesRes)) {
        for (const role of rolesRes) {
          try {
            const perms = BigInt(role.permissions || '0');
            const rName = String(role.name || '');
            if ((perms & 0x8n) === 0x8n || /\b(admin|administrator|owner|quản trị)\b/i.test(rName)) {
              adminRoleIds.add(String(role.id));
            }
          } catch {}
        }
      }

      const ownerId = guildRes?.owner_id ? String(guildRes.owner_id) : null;

      if (Array.isArray(membersRes)) {
        for (const m of membersRes) {
          const user = m?.user;
          if (!user || user.bot || !/^\d{15,22}$/.test(String(user.id))) continue;
          const uid = String(user.id);
          const isOwner = ownerId && uid === ownerId;
          const hasAdminRole = Array.isArray(m.roles) && m.roles.some((rId) => adminRoleIds.has(String(rId)));
          if (isOwner || hasAdminRole) {
            const displayName = m.nick || user.global_name || user.username || `Admin (${uid.slice(-4)})`;
            recipientsMap.set(uid, {
              discordId: uid,
              username: displayName,
              source: isOwner ? 'guild_owner' : 'guild_admin',
            });
          }
        }
      }
    } catch (err) {
      console.warn('[CHANGELOG DM ADMIN DISCOVERY WARN]', err.message);
    }
  }

  // 3. Lấy thêm từ cấu hình danh sách Discord User ID bổ sung (nếu có)
  if (scheduleChannelId) {
    const customIds = String(scheduleChannelId)
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d{15,22}$/.test(s));
    for (const id of customIds) {
      if (!recipientsMap.has(id)) {
        recipientsMap.set(id, {
          discordId: id,
          username: `Admin (${id.slice(-4)})`,
          source: 'custom_id',
        });
      }
    }
  }

  // 4. Nếu truyền explicitIds cụ thể (chỉ gửi cho 1 hoặc vài Admin được chọn)
  const cleanExplicit = (Array.isArray(explicitIds) ? explicitIds : String(explicitIds || '').split(/[\s,;]+/))
    .map((s) => String(s || '').trim())
    .filter((s) => /^\d{15,22}$/.test(s));

  if (cleanExplicit.length > 0) {
    return cleanExplicit.map((id) =>
      recipientsMap.get(id) || {
        discordId: id,
        username: `Admin (${id.slice(-4)})`,
        source: 'explicit',
      }
    );
  }

  return [...recipientsMap.values()];
}

/**
 * Đảm bảo bản ghi cấu hình lịch nhắc nhở toàn cục (id = 'global') tồn tại
 * và tự động chuẩn hóa chu kỳ 10 ngày cũ sang chuẩn 3 ngày/lần.
 */
async function ensureGlobalChangelogSchedule() {
  let schedule = await prisma.changelogSchedule.upsert({
    where: { id: 'global' },
    create: {
      id: 'global',
      intervalDays: 3,
      enabled: true,
    },
    update: {},
  });

  if (Number(schedule.intervalDays) === 10) {
    const baseTime = schedule.lastRemindedAt
      ? new Date(schedule.lastRemindedAt).getTime()
      : Date.now();
    const nextReminderAt = new Date(baseTime + 3 * 86400 * 1000);
    schedule = await prisma.changelogSchedule.update({
      where: { id: 'global' },
      data: {
        intervalDays: 3,
        nextReminderAt,
      },
    });
  }

  return schedule;
}

/**
 * POST /api/changelogs/schedule/remind-now
 * Gửi ngay Embed nhắc nhở có nút mở Modal ghi Changelog theo Cụm qua Discord DMs cho từng Admin
 */
export const sendReminderNow = async (req, res, next) => {
  try {
    const schedule = await ensureGlobalChangelogSchedule();

    const customTargetInput = req.body?.targetUserId || req.body?.adminIds || '';
    const customConfigIds = req.body?.channelId !== undefined
      ? cleanString(req.body.channelId, { max: 500, allowEmpty: true })
      : schedule.channelId;

    const intervalDays = Math.max(1, Number(schedule.intervalDays) || 3);

    const reminderPayload = {
      embeds: [
        {
          color: 0x0A84FF,
          title: `🗓️ THU THẬP CHANGELOG & UPDATE THEO CỤM (${intervalDays} NGÀY)`,
          description: [
            'Xin chào **Quản trị viên (Admin)**! Hệ thống gửi tin nhắn riêng (DM) này để bạn ghi nhận nhanh các cập nhật mới của cụm mình phụ trách.',
            '',
            '### 📌 Quy trình cập nhật & phát sóng trực tiếp trên Discord:',
            '1️⃣ Nhấn **📝 Ghi Nhận Changelog / Update** bên dưới để điền **Tên Cụm**, **Phiên bản**, **Tiêu đề** và **Chi tiết thay đổi** — Bot tự lưu bản nháp vào Database.',
            '2️⃣ Nhấn **🎛️ Mở Broadcast Studio** ngay bên dưới (hoặc dùng `/changelog studio` trong Server) để xem và chọn các bản nháp theo từng Cụm.',
            '3️⃣ Bấm **✨ AI Summary** (hoặc gom theo Cụm), gắn **🖼️ Ảnh Banner & Ping**, kiểm tra bản xem trước rồi nhấn **📢 Phát Thông Báo** lên kênh!',
          ].join('\n'),
          fields: [
            {
              name: '⏱️ Hình thức nhắc',
              value: `Gửi **Discord DM** riêng cho từng Admin (${intervalDays} ngày/lần)`,
              inline: false,
            },
          ],
          footer: { text: 'Hệ thống Quản lý Changelog & Broadcast theo Cụm • Thao tác 100% trong Discord' },
          timestamp: new Date().toISOString(),
        },
      ],
      components: [
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 1,
              custom_id: 'changelog_open_modal:FEATURE',
              label: '📝 Ghi Nhận Changelog / Update',
            },
            {
              type: 2,
              style: 2,
              custom_id: 'changelog_studio_open',
              label: '🎛️ Mở Broadcast Studio',
            },
          ],
        },
      ],
    };

    const explicitTarget =
      customTargetInput && String(customTargetInput).toUpperCase() !== 'ALL'
        ? customTargetInput
        : [];

    const recipients = await resolveAdminDmRecipients({
      explicitIds: explicitTarget,
      scheduleChannelId: customConfigIds,
    });

    let sentMessageId = schedule.lastMessageId || null;
    const dmResults = [];
    let sentCount = 0;
    let failedCount = 0;

    if (process.env.BOT_TOKEN && recipients.length > 0) {
      for (const admin of recipients) {
        try {
          const sent = await sendDM(admin.discordId, reminderPayload);
          if (sent?.id) sentMessageId = sent.id;
          sentCount += 1;
          dmResults.push({
            discordId: admin.discordId,
            username: admin.username,
            ok: true,
            messageId: sent?.id || null,
          });
        } catch (err) {
          failedCount += 1;
          dmResults.push({
            discordId: admin.discordId,
            username: admin.username,
            ok: false,
            error: err.message,
          });
        }
      }
    }

    const now = new Date();
    const nextReminderAt = new Date(now.getTime() + intervalDays * 86400 * 1000);
    const updatedSchedule = await prisma.changelogSchedule.update({
      where: { id: 'global' },
      data: {
        channelId: customConfigIds || null,
        lastMessageId: sentMessageId,
        lastRemindedAt: now,
        nextReminderAt,
      },
    });

    const allAdmins = await resolveAdminDmRecipients({ scheduleChannelId: updatedSchedule.channelId });

    res.json({
      success: true,
      data: {
        ...updatedSchedule,
        admins: allAdmins,
      },
      messageId: sentMessageId,
      dmSummary: {
        totalTargets: recipients.length,
        sentCount,
        failedCount,
        results: dmResults,
      },
    });
  } catch (error) { next(error); }
};

/**
 * GET /api/changelogs/schedule/config
 */
export const getScheduleConfig = async (req, res, next) => {
  try {
    const schedule = await ensureGlobalChangelogSchedule();

    const admins = await resolveAdminDmRecipients({ scheduleChannelId: schedule.channelId });

    res.json({
      success: true,
      data: {
        ...schedule,
        admins,
      },
    });
  } catch (error) { next(error); }
};

/**
 * PUT /api/changelogs/schedule/config
 */
export const updateScheduleConfig = async (req, res, next) => {
  try {
    const data = {};
    if (req.body.enabled !== undefined) {
      data.enabled = cleanBoolean(req.body.enabled);
    }
    if (req.body.channelId !== undefined) {
      data.channelId = req.body.channelId ? cleanString(req.body.channelId, { max: 500, allowEmpty: true }) : null;
    }
    if (req.body.intervalDays !== undefined) {
      data.intervalDays = cleanInteger(req.body.intervalDays, { min: 1, max: 90, fallback: 3 });
    }
    if (req.body.lastRemindedAt !== undefined) {
      data.lastRemindedAt = req.body.lastRemindedAt ? cleanDate(req.body.lastRemindedAt, 'lastRemindedAt') : null;
    }
    if (req.body.nextReminderAt !== undefined) {
      data.nextReminderAt = req.body.nextReminderAt ? cleanDate(req.body.nextReminderAt, 'nextReminderAt') : null;
    }
    if (req.body.lastMessageId !== undefined) {
      data.lastMessageId = req.body.lastMessageId ? cleanString(req.body.lastMessageId, { max: 32 }) : null;
    }

    const updated = await prisma.changelogSchedule.upsert({
      where: { id: 'global' },
      create: {
        id: 'global',
        intervalDays: 3,
        enabled: true,
        ...data,
      },
      update: data,
    });

    await logAudit({
      action: 'changelog.schedule_update',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { fields: Object.keys(data) },
    });

    const admins = await resolveAdminDmRecipients({ scheduleChannelId: updated.channelId });

    res.json({
      success: true,
      data: {
        ...updated,
        admins,
      },
    });
  } catch (error) { next(error); }
};
