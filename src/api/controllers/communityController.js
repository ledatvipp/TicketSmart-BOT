import crypto from 'crypto';
import { prisma } from '../../lib/db.js';
import { emit } from '../../lib/realtime.js';
import { logAudit } from '../../lib/audit.js';
import {
  addMessageReactions,
  editChannelMessage,
  sendChannelMessage,
  sendDM,
} from '../../lib/discord.js';
import { addChatExperience, DEFAULT_CHAT_LEVEL_CONFIG } from '../../services/chatLevelService.js';
import {
  MOD_CATEGORIES,
  MOD_STATUSES,
  buildDefaultModSeedList,
  buildModBlacklistPanelV2Payload,
  buildModLookupResultV2Payload,
  buildModRulesV2Payload,
  buildModStatusGroupV2Payload,
  ensureModBlacklistInitialized,
  findMatchingMods,
  publishModBlacklistPanelToChannel,
  syncPublishedModBlacklistPanel,
} from '../../services/modBlacklistService.js';
import {
  ValidationError,
  cleanDate,
  cleanEnum,
  cleanId,
  cleanInteger,
  cleanString,
} from '../security/validation.js';

const SUGGESTION_TYPES = ['SUGGESTION', 'BUG_REPORT', 'BALANCE'];
const SUGGESTION_STATUSES = ['PENDING', 'APPROVED', 'IMPLEMENTED', 'REJECTED'];
const GIFTCODE_STATUSES = ['ACTIVE', 'PAUSED', 'EXPIRED', 'DEPLETED'];

const MAX_SUGGESTION_AI_CACHE = 300;
const suggestionAiTriageCache = new Map();

export function setSuggestionAiTriage(suggestionId, triage) {
  if (!suggestionId || !triage?.tag || !triage?.summary) return;
  while (suggestionAiTriageCache.size >= MAX_SUGGESTION_AI_CACHE) {
    const oldestKey = suggestionAiTriageCache.keys().next().value;
    if (!oldestKey) break;
    suggestionAiTriageCache.delete(oldestKey);
  }
  suggestionAiTriageCache.set(String(suggestionId), {
    tag: String(triage.tag).slice(0, 80),
    summary: String(triage.summary).slice(0, 240),
  });
}

export function getSuggestionAiTriage(suggestionId) {
  return suggestionId ? suggestionAiTriageCache.get(String(suggestionId)) || null : null;
}

export const SUGGESTION_TYPE_META = Object.freeze({
  SUGGESTION: { label: '💡 Góp ý tính năng', color: 0x0A84FF, badge: 'Góp ý' },
  BUG_REPORT: { label: '🐛 Báo lỗi (Bug)', color: 0xFF453A, badge: 'Báo lỗi' },
  BALANCE: { label: '⚖️ Cân bằng Gameplay', color: 0xFF9F0A, badge: 'Cân bằng' },
});

export const SUGGESTION_STATUS_META = Object.freeze({
  PENDING: { label: '⏳ Đang bình chọn', color: 0x5865F2 },
  APPROVED: { label: '✅ Đã duyệt', color: 0x30D158 },
  IMPLEMENTED: { label: '🚀 Đã triển khai', color: 0x00C7BE },
  REJECTED: { label: '❌ Từ chối', color: 0x8E8E93 },
});

function resolveGuildId(req) {
  const raw = req?.body?.guildId || req?.query?.guildId || process.env.GUILD_ID || 'global';
  return cleanString(String(raw), { min: 1, max: 32, field: 'guildId' });
}

async function loadGuildChatLevelConfig(guildId) {
  try {
    if (!/^\d{15,22}$/.test(String(guildId))) return DEFAULT_CHAT_LEVEL_CONFIG;
    const cfg = await prisma.guildConfig.findUnique({
      where: { guildId: String(guildId) },
      select: { chatLevelConfig: true },
    });
    if (!cfg?.chatLevelConfig) return DEFAULT_CHAT_LEVEL_CONFIG;
    return { ...DEFAULT_CHAT_LEVEL_CONFIG, ...JSON.parse(cfg.chatLevelConfig) };
  } catch {
    return DEFAULT_CHAT_LEVEL_CONFIG;
  }
}

/**
 * Xây dựng Discord Embed & Buttons cho 1 bài Góp ý / Báo lỗi
 */
export function buildSuggestionEmbedPayload(suggestion) {
  const typeMeta = SUGGESTION_TYPE_META[suggestion.type] || SUGGESTION_TYPE_META.SUGGESTION;
  const statusMeta = SUGGESTION_STATUS_META[suggestion.status] || SUGGESTION_STATUS_META.PENDING;
  const embedColor = suggestion.status === 'PENDING' ? typeMeta.color : statusMeta.color;
  const score = (Number(suggestion.upvotes) || 0) - (Number(suggestion.downvotes) || 0);
  const scoreSign = score > 0 ? `+${score}` : String(score);

  const fields = [
    {
      name: '🌐 Cụm máy chủ',
      value: `\`${suggestion.cluster || 'Toàn Server'}\``,
      inline: true,
    },
    {
      name: '📊 Trạng thái',
      value: statusMeta.label,
      inline: true,
    },
    {
      name: '🔥 Điểm bình chọn',
      value: `**${scoreSign}** (👍 ${suggestion.upvotes || 0} · 👎 ${suggestion.downvotes || 0})`,
      inline: true,
    },
  ];

  if (suggestion.minecraftName) {
    fields.push({
      name: '🎮 Nhân vật (IGN)',
      value: `\`${suggestion.minecraftName}\``,
      inline: true,
    });
  }

  if (suggestion.rewardExperience > 0 || suggestion.rewardSpins > 0 || suggestion.rewardNote) {
    const rewardParts = [];
    if (suggestion.rewardExperience > 0) rewardParts.push(`+${suggestion.rewardExperience} EXP Discord`);
    if (suggestion.rewardSpins > 0) rewardParts.push(`+${suggestion.rewardSpins} Lượt quay`);
    if (suggestion.rewardNote) rewardParts.push(suggestion.rewardNote);
    fields.push({
      name: '🎁 Phần thưởng đóng góp',
      value: rewardParts.join(' • '),
      inline: true,
    });
  }

  const aiTriage = suggestion.aiTriage || getSuggestionAiTriage(suggestion.id);
  if (aiTriage?.tag && aiTriage?.summary) {
    fields.push({
      name: '🤖 Tóm tắt nhanh (AI)',
      value: `**${aiTriage.tag}** — ${aiTriage.summary}`.slice(0, 450),
      inline: false,
    });
  }

  if (suggestion.adminNote) {
    fields.push({
      name: `🛡️ Phản hồi từ Ban Quản Trị (${suggestion.reviewerName || 'Admin'})`,
      value: String(suggestion.adminNote).slice(0, 1000),
      inline: false,
    });
  }

  const embed = {
    color: embedColor,
    title: `${typeMeta.label}: ${suggestion.title}`.slice(0, 250),
    description: String(suggestion.content || '').slice(0, 3800),
    fields,
    footer: {
      text: `Đóng góp bởi ${suggestion.authorName || 'Member'} • Mã #${String(suggestion.id).slice(-6)} • Thả 👍 / 👎 hoặc bấm nút bên dưới`,
    },
    timestamp: new Date(suggestion.createdAt || Date.now()).toISOString(),
  };

  const components = [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 3, // Success (Green)
          custom_id: `suggestion_vote:UP:${suggestion.id}`,
          label: `👍 Ủng hộ (${suggestion.upvotes || 0})`,
        },
        {
          type: 2,
          style: 4, // Danger (Red)
          custom_id: `suggestion_vote:DOWN:${suggestion.id}`,
          label: `👎 Không đồng tình (${suggestion.downvotes || 0})`,
        },
        {
          type: 2,
          style: 1, // Primary (Blurple)
          custom_id: 'suggestion_open_modal:SUGGESTION',
          label: '💡 Gửi Góp Ý Mới',
        },
      ],
    },
  ];

  return { embeds: [embed], components };
}

/**
 * Xây dựng Embed Bảng Thu Thập Góp Ý & Báo Lỗi ghim trên kênh Discord
 */
export function buildSuggestionPanelPayload({ cluster = 'Toàn Server', rewardHint = '+100 ~ 500 EXP & Quà In-game' } = {}) {
  return {
    embeds: [
      {
        color: 0x0A84FF,
        title: '📬 TRUNG TÂM GÓP Ý TÍNH NĂNG & BÁO LỖI (SUGGESTION HUB)',
        description: [
          'Chào mừng bạn đến với **Diễn đàn Phản hồi & Đóng góp ý kiến** chính thức của máy chủ!',
          '',
          '### 🌟 Quyền lợi khi đóng góp ý tưởng hoặc báo lỗi:',
          '• **Cộng đồng bình chọn**: Mọi ý kiến sẽ được đăng công khai để cộng đồng thả **👍 Ủng hộ** hoặc **👎 Không đồng tình**.',
          `• **Duyệt thưởng tự động**: Các góp ý chất lượng hoặc báo lỗi chính xác khi được Ban Quản Trị phê duyệt sẽ tự động nhận ngay **${rewardHint}**!`,
          '',
          '👇 **Hãy chọn nút tương ứng bên dưới để gửi đóng góp của bạn:**',
        ].join('\n'),
        fields: [
          {
            name: '🌐 Phạm vi áp dụng',
            value: `\`${cluster}\``,
            inline: true,
          },
          {
            name: '🎁 Phần thưởng duyệt',
            value: rewardHint,
            inline: true,
          },
        ],
        footer: {
          text: 'Hệ thống Góp Ý & Báo Lỗi Tự Động • Mọi ý kiến của bạn đều giúp Server tốt hơn mỗi ngày!',
        },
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
            custom_id: 'suggestion_open_modal:SUGGESTION',
            label: '💡 Gửi Góp Ý / Đề Xuất',
          },
          {
            type: 2,
            style: 4,
            custom_id: 'suggestion_open_modal:BUG_REPORT',
            label: '🐛 Báo Lỗi (Bug Report)',
          },
          {
            type: 2,
            style: 2,
            custom_id: 'suggestion_open_modal:BALANCE',
            label: '⚖️ Góp Ý Cân Bằng Game',
          },
        ],
      },
    ],
  };
}

/**
 * Xây dựng Discord Embed & Button cho sự kiện Drop Giftcode
 */
export function buildGiftcodeDropEmbedPayload(giftcode, { mentionText = '' } = {}) {
  const remaining = Math.max(0, (Number(giftcode.maxUses) || 0) - (Number(giftcode.usedCount) || 0));
  const isAvailable = giftcode.status === 'ACTIVE' && remaining > 0 && (!giftcode.expiresAt || new Date(giftcode.expiresAt).getTime() > Date.now());

  const rewardLines = [];
  if (giftcode.rewardExperience > 0) rewardLines.push(`✨ **+${giftcode.rewardExperience} EXP** Level Chat Discord`);
  if (giftcode.rewardSpins > 0) rewardLines.push(`🎰 **+${giftcode.rewardSpins} Lượt quay** Vòng quay May mắn Minecraft`);
  if (giftcode.rewardCommand) rewardLines.push(`🎁 **Quà In-game:** \`${giftcode.rewardCommand}\``);
  if (!rewardLines.length) rewardLines.push('🎁 Quà tặng sự kiện đặc biệt');

  const fields = [
    {
      name: '🔑 Mã Giftcode',
      value: `\`${giftcode.code}\``,
      inline: true,
    },
    {
      name: '🌐 Cụm áp dụng',
      value: `\`${giftcode.cluster || 'Toàn Server'}\``,
      inline: true,
    },
    {
      name: '📦 Số lượt còn lại',
      value: isAvailable
        ? `**${remaining} / ${giftcode.maxUses}** lượt`
        : '🚫 **Đã hết lượt / Ngừng hiệu lực**',
      inline: true,
    },
    {
      name: '🎉 Phần thưởng nhận được',
      value: rewardLines.join('\n'),
      inline: false,
    },
  ];

  if (giftcode.minChatLevel > 0) {
    fields.push({
      name: '🛡️ Điều kiện chống Clone',
      value: `Yêu cầu đạt **Level Chat ≥ ${giftcode.minChatLevel}**`,
      inline: true,
    });
  }

  if (giftcode.expiresAt) {
    const expUnix = Math.floor(new Date(giftcode.expiresAt).getTime() / 1000);
    fields.push({
      name: '⏰ Hạn sử dụng',
      value: `<t:${expUnix}:R> (<t:${expUnix}:f>)`,
      inline: true,
    });
  }

  const embed = {
    color: isAvailable ? 0x30D158 : 0x8E8E93,
    title: `🎁 [SỰ KIỆN DROP CODE] ${giftcode.title}`.slice(0, 250),
    description: [
      giftcode.description || 'Nhanh tay bấm nút **🎁 Nhập Giftcode Ngay** bên dưới và điền tên nhân vật Minecraft (IGN) của bạn để nhận thưởng!',
      '',
      `> 💡 Mã code: **\`${giftcode.code}\`** *(Mỗi thành viên chỉ được nhận 1 lần)*`,
    ].join('\n'),
    fields,
    footer: {
      text: `Trung tâm Sự kiện & Giftcode • Phát hành bởi ${giftcode.creatorName || 'Admin'} • Hãy thả 👍 nếu bạn yêu thích sự kiện này!`,
    },
    timestamp: new Date().toISOString(),
  };

  const components = [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: isAvailable ? 3 : 2,
          custom_id: `giftcode_open_modal:${giftcode.code}`,
          label: isAvailable ? `🎁 Nhập Giftcode Ngay (${remaining} lượt còn lại)` : '🚫 Đã Hết Lượt Nhận',
          disabled: !isAvailable,
        },
      ],
    },
  ];

  const payload = { embeds: [embed], components };
  if (mentionText && String(mentionText).trim()) {
    payload.content = String(mentionText).trim();
  }
  return payload;
}

/**
 * GET /api/community/overview
 */
export const getCommunityOverview = async (req, res, next) => {
  try {
    const [
      totalSuggestions,
      pendingSuggestions,
      approvedSuggestions,
      bugReports,
      totalGiftcodes,
      activeGiftcodes,
      totalRedemptions,
      totalGiveaways,
      activeGiveaways,
      totalGiveawayEntries,
      topSuggestions,
    ] = await Promise.all([
      prisma.suggestion.count(),
      prisma.suggestion.count({ where: { status: 'PENDING' } }),
      prisma.suggestion.count({ where: { status: { in: ['APPROVED', 'IMPLEMENTED'] } } }),
      prisma.suggestion.count({ where: { type: 'BUG_REPORT' } }),
      prisma.giftcode.count(),
      prisma.giftcode.count({ where: { status: 'ACTIVE' } }),
      prisma.giftcodeRedemption.count(),
      prisma.giveaway.count(),
      prisma.giveaway.count({ where: { status: 'ACTIVE' } }),
      prisma.giveawayEntry.count(),
      prisma.suggestion.findMany({
        orderBy: [{ upvotes: 'desc' }, { createdAt: 'desc' }],
        take: 5,
      }),
    ]);

    res.json({
      success: true,
      data: {
        suggestions: {
          total: totalSuggestions,
          pending: pendingSuggestions,
          approved: approvedSuggestions,
          bugReports,
          top: topSuggestions,
        },
        giftcodes: {
          total: totalGiftcodes,
          active: activeGiftcodes,
          totalRedemptions,
        },
        giveaways: {
          total: totalGiveaways,
          active: activeGiveaways,
          totalEntries: totalGiveawayEntries,
        },
        modBlacklist: {
          total: await prisma.modBlacklistEntry.count(),
          banned: await prisma.modBlacklistEntry.count({ where: { status: 'BANNED' } }),
          conditional: await prisma.modBlacklistEntry.count({ where: { status: 'CONDITIONAL' } }),
          allowed: await prisma.modBlacklistEntry.count({ where: { status: 'ALLOWED' } }),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/community/suggestions
 */
export const listSuggestions = async (req, res, next) => {
  try {
    const type = req.query.type ? cleanString(req.query.type, { max: 32 }) : null;
    const status = req.query.status ? cleanString(req.query.status, { max: 32 }) : null;
    const cluster = req.query.cluster ? cleanString(req.query.cluster, { max: 50 }) : null;
    const search = req.query.search ? cleanString(req.query.search, { max: 200 }) : null;
    const sort = req.query.sort === 'votes' ? 'votes' : 'newest';
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const where = {};
    if (type && type !== 'ALL') where.type = type;
    if (status && status !== 'ALL') where.status = status;
    if (cluster && cluster !== 'ALL') where.cluster = cluster;
    if (search) {
      where.OR = [
        { title: { contains: search } },
        { content: { contains: search } },
        { authorName: { contains: search } },
        { minecraftName: { contains: search } },
      ];
    }

    const orderBy = sort === 'votes'
      ? [{ upvotes: 'desc' }, { createdAt: 'desc' }]
      : [{ createdAt: 'desc' }];

    const [items, total] = await Promise.all([
      prisma.suggestion.findMany({
        where,
        orderBy,
        skip,
        take: limit,
      }),
      prisma.suggestion.count({ where }),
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
  } catch (error) {
    next(error);
  }
};

async function enrichSuggestionWithAi(item) {
  try {
    const { triageCommunitySuggestionWithAi } = await import('../../intelligence/aiAdminCopilotService.js');
    const triage = await triageCommunitySuggestionWithAi({
      type: item.type,
      cluster: item.cluster,
      title: item.title,
      content: item.content,
      guildId: item.guildId,
    });
    if (!triage?.tag || !triage?.summary) return;
    setSuggestionAiTriage(item.id, triage);

    const fresh = await prisma.suggestion.findUnique({ where: { id: item.id } }).catch(() => null);
    const target = fresh || item;
    if (target.discordChannelId && target.discordMessageId) {
      await editChannelMessage(target.discordChannelId, target.discordMessageId, buildSuggestionEmbedPayload(target)).catch(() => {});
    }
  } catch {
    // Tóm tắt AI chạy nền chỉ là bổ trợ, không làm ảnh hưởng luồng góp ý
  }
}

/**
 * POST /api/community/suggestions
 * Tạo mới Góp ý / Báo lỗi (hỗ trợ cả từ Bot Modal và từ Web Dashboard)
 */
export const createSuggestion = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const rawType = String(req.body?.type || 'SUGGESTION').toUpperCase();
    const type = SUGGESTION_TYPES.includes(rawType) ? rawType : 'SUGGESTION';
    const cluster = cleanString(req.body?.cluster || 'Toàn Server', { field: 'cluster', max: 60 }) || 'Toàn Server';
    const title = cleanString(req.body?.title, { field: 'title', min: 3, max: 200, allowEmpty: false });
    const content = cleanString(req.body?.content, { field: 'content', min: 5, max: 5000, allowEmpty: false, trim: false });
    const minecraftName = req.body?.minecraftName
      ? cleanString(req.body.minecraftName, { field: 'minecraftName', max: 40, allowEmpty: true })
      : null;
    const authorId = cleanString(req.body?.authorId || req.user?.discordId || 'system', { max: 32 });
    const authorName = cleanString(req.body?.authorName || req.user?.username || 'Member', { max: 100 });
    const authorAvatar = req.body?.authorAvatar ? cleanString(req.body.authorAvatar, { max: 255, allowEmpty: true }) : null;
    const discordChannelId = req.body?.discordChannelId
      ? cleanString(req.body.discordChannelId, { max: 32, allowEmpty: true })
      : null;

    let item = await prisma.suggestion.create({
      data: {
        guildId,
        type,
        cluster,
        title,
        content,
        minecraftName,
        authorId,
        authorName,
        authorAvatar,
        discordChannelId,
        status: 'PENDING',
      },
    });

    if (process.env.BOT_TOKEN && discordChannelId && /^\d{15,22}$/.test(discordChannelId)) {
      try {
        const payload = buildSuggestionEmbedPayload(item);
        const sent = await sendChannelMessage(discordChannelId, payload);
        if (sent?.id) {
          item = await prisma.suggestion.update({
            where: { id: item.id },
            data: { discordMessageId: sent.id },
          });
          await addMessageReactions(discordChannelId, sent.id, ['👍', '👎']).catch(() => {});
        }
      } catch (err) {
        console.warn('[SUGGESTION DISCORD SEND WARN]', err.message);
      }
    }

    emit('suggestion:created', item);

    res.status(201).json({
      success: true,
      data: item,
    });

    if (
      process.env.NODE_ENV !== 'test' &&
      process.env.BOT_TOKEN &&
      item.discordChannelId &&
      item.discordMessageId &&
      /^\d{15,22}$/.test(item.discordChannelId) &&
      String(item.content || '').trim().length >= 30
    ) {
      void enrichSuggestionWithAi(item);
    }
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/community/suggestions/:id/vote
 * Bình chọn 👍 (UP) hoặc 👎 (DOWN) cho góp ý
 */
export const voteSuggestion = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const voteType = cleanEnum(String(req.body?.voteType || 'UP').toUpperCase(), ['UP', 'DOWN'], 'voteType');
    const userId = cleanString(req.body?.userId || req.user?.discordId, { field: 'userId', min: 1, max: 32, allowEmpty: false });
    const userName = req.body?.userName ? cleanString(req.body.userName, { max: 100, allowEmpty: true }) : null;

    const existing = await prisma.suggestion.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy mục góp ý' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const currentVote = await tx.suggestionVote.findUnique({
        where: { suggestionId_userId: { suggestionId: id, userId } },
      });

      let action = 'added';
      if (currentVote) {
        if (currentVote.voteType === voteType) {
          await tx.suggestionVote.delete({
            where: { suggestionId_userId: { suggestionId: id, userId } },
          });
          action = 'removed';
        } else {
          await tx.suggestionVote.update({
            where: { suggestionId_userId: { suggestionId: id, userId } },
            data: { voteType, userName },
          });
          action = 'switched';
        }
      } else {
        await tx.suggestionVote.create({
          data: { suggestionId: id, userId, userName, voteType },
        });
      }

      const [upvotes, downvotes] = await Promise.all([
        tx.suggestionVote.count({ where: { suggestionId: id, voteType: 'UP' } }),
        tx.suggestionVote.count({ where: { suggestionId: id, voteType: 'DOWN' } }),
      ]);

      const updated = await tx.suggestion.update({
        where: { id },
        data: { upvotes, downvotes },
      });

      return { updated, action, voteType };
    });

    if (
      process.env.BOT_TOKEN &&
      result.updated.discordChannelId &&
      result.updated.discordMessageId &&
      /^\d{15,22}$/.test(result.updated.discordChannelId)
    ) {
      const payload = buildSuggestionEmbedPayload(result.updated);
      await editChannelMessage(result.updated.discordChannelId, result.updated.discordMessageId, payload).catch(() => {});
    }

    emit('suggestion:updated', result.updated);

    res.json({
      success: true,
      action: result.action,
      voteType: result.voteType,
      data: result.updated,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/community/suggestions/:id/review
 * Admin duyệt Góp ý / Báo lỗi + Tự động trao thưởng EXP Discord & gửi DM chúc mừng
 */
export const reviewSuggestion = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.suggestion.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy góp ý' });
    }

    const status = cleanEnum(String(req.body?.status || 'APPROVED').toUpperCase(), SUGGESTION_STATUSES, 'status');
    const adminNote = req.body?.adminNote !== undefined
      ? cleanString(req.body.adminNote, { max: 2000, allowEmpty: true })
      : existing.adminNote;
    const rewardExperience = req.body?.rewardExperience !== undefined
      ? cleanInteger(req.body.rewardExperience, { min: 0, max: 100_000, fallback: 0, field: 'rewardExperience' })
      : existing.rewardExperience;
    const rewardSpins = req.body?.rewardSpins !== undefined
      ? cleanInteger(req.body.rewardSpins, { min: 0, max: 100, fallback: 0, field: 'rewardSpins' })
      : existing.rewardSpins;
    const rewardNote = req.body?.rewardNote !== undefined
      ? cleanString(req.body.rewardNote, { max: 300, allowEmpty: true })
      : existing.rewardNote;

    const reviewerId = req.user?.discordId || 'system';
    const reviewerName = req.user?.username || 'Admin';

    // Chỉ cộng thêm phần chênh lệch EXP nếu trước đó chưa cộng hoặc tăng mức thưởng
    const expDelta = Math.max(0, rewardExperience - (Number(existing.rewardExperience) || 0));
    let expAwardResult = null;

    if (expDelta > 0 && ['APPROVED', 'IMPLEMENTED'].includes(status) && /^\d{15,22}$/.test(existing.authorId)) {
      const targetGuildId = /^\d{15,22}$/.test(existing.guildId)
        ? existing.guildId
        : (process.env.GUILD_ID || '100000000000000000');
      if (/^\d{15,22}$/.test(targetGuildId)) {
        try {
          const chatCfg = await loadGuildChatLevelConfig(targetGuildId);
          expAwardResult = await addChatExperience({
            guildId: targetGuildId,
            userId: existing.authorId,
            experience: expDelta,
            config: chatCfg,
          });
        } catch (err) {
          console.warn('[SUGGESTION REWARD EXP WARN]', err.message);
        }
      }
    }

    const updated = await prisma.suggestion.update({
      where: { id },
      data: {
        status,
        adminNote: adminNote || null,
        rewardExperience,
        rewardSpins,
        rewardNote: rewardNote || null,
        reviewerId,
        reviewerName,
        reviewedAt: new Date(),
      },
    });

    // Cập nhật lại Embed trên kênh Discord nếu đã đăng
    if (
      process.env.BOT_TOKEN &&
      updated.discordChannelId &&
      updated.discordMessageId &&
      /^\d{15,22}$/.test(updated.discordChannelId)
    ) {
      const payload = buildSuggestionEmbedPayload(updated);
      await editChannelMessage(updated.discordChannelId, updated.discordMessageId, payload).catch(() => {});
    }

    // Gửi DM thông báo kết quả duyệt & phần thưởng cho người đóng góp
    if (process.env.BOT_TOKEN && /^\d{15,22}$/.test(updated.authorId)) {
      const statusMeta = SUGGESTION_STATUS_META[updated.status] || SUGGESTION_STATUS_META.APPROVED;
      const dmRewardLines = [];
      if (updated.rewardExperience > 0) dmRewardLines.push(`✨ **+${updated.rewardExperience} EXP** Level Chat Discord`);
      if (updated.rewardSpins > 0) dmRewardLines.push(`🎰 **+${updated.rewardSpins} Lượt quay** In-game`);
      if (updated.rewardNote) dmRewardLines.push(`🎁 **Quà bổ sung:** ${updated.rewardNote}`);

      await sendDM(updated.authorId, {
        embeds: [
          {
            color: statusMeta.color,
            title: `📣 KẾT QUẢ DUYỆT ĐÓNG GÓP: ${statusMeta.label}`,
            description: [
              `Xin chào **${updated.authorName}**! Đóng góp của bạn cho cụm **${updated.cluster}** đã được Ban Quản Trị phản hồi:`,
              '',
              `**Tiêu đề:** ${updated.title}`,
              updated.adminNote ? `\n> 🛡️ **Phản hồi từ ${reviewerName}:**\n> ${updated.adminNote}` : '',
            ].filter(Boolean).join('\n'),
            fields: dmRewardLines.length
              ? [{ name: '🎁 Phần thưởng đóng góp của bạn', value: dmRewardLines.join('\n'), inline: false }]
              : [],
            footer: { text: 'Cảm ơn bạn đã đồng hành xây dựng cộng đồng!' },
            timestamp: new Date().toISOString(),
          },
        ],
      }).catch(() => {});
    }

    emit('suggestion:updated', updated);

    await logAudit({
      action: 'suggestion.review',
      actorId: reviewerId,
      actorName: reviewerName,
      metadata: {
        id: updated.id,
        status: updated.status,
        rewardExperience: updated.rewardExperience,
        rewardSpins: updated.rewardSpins,
        expDelta,
      },
    });

    res.json({
      success: true,
      data: updated,
      expAwarded: expDelta,
      levelProfile: expAwardResult?.profile || null,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * DELETE /api/community/suggestions/:id
 */
export const deleteSuggestion = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.suggestion.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy góp ý' });
    }
    await prisma.suggestion.delete({ where: { id } });
    emit('suggestion:deleted', { id });
    res.json({ success: true, message: 'Đã xóa mục góp ý' });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/suggestions/publish-panel
 * Đăng Bảng Thu Thập Góp Ý & Báo Lỗi lên kênh Discord
 */
export const publishSuggestionPanel = async (req, res, next) => {
  try {
    const discordChannelId = cleanString(req.body?.discordChannelId || req.body?.channelId, {
      field: 'discordChannelId',
      min: 5,
      max: 32,
      allowEmpty: false,
    });
    const cluster = cleanString(req.body?.cluster || 'Toàn Server', { max: 60 }) || 'Toàn Server';
    const rewardHint = cleanString(req.body?.rewardHint || '+100 ~ 500 EXP & Quà In-game', { max: 120 });

    const payload = buildSuggestionPanelPayload({ cluster, rewardHint });
    let discordMessageId = null;

    if (process.env.BOT_TOKEN && /^\d{15,22}$/.test(discordChannelId)) {
      const sent = await sendChannelMessage(discordChannelId, payload);
      discordMessageId = sent?.id || null;
      if (discordMessageId) {
        await addMessageReactions(discordChannelId, discordMessageId, ['👍', '👎']).catch(() => {});
      }
    }

    await logAudit({
      action: 'suggestion.publish_panel',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { discordChannelId, discordMessageId, cluster },
    });

    res.json({
      success: true,
      discordChannelId,
      discordMessageId,
      payload,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// ============================================================================
// GIFTCODE & EVENT DROP CENTER
// ============================================================================

function normalizeCodeString(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  if (cleaned.length < 3 || cleaned.length > 40) {
    throw new ValidationError('Mã Giftcode phải từ 3–40 ký tự (chữ in hoa, số, gạch ngang hoặc gạch dưới)');
  }
  return cleaned;
}

/**
 * GET /api/community/giftcodes
 */
export const listGiftcodes = async (req, res, next) => {
  try {
    const status = req.query.status ? cleanString(req.query.status, { max: 32 }) : null;
    const where = {};
    if (status && status !== 'ALL') where.status = status;

    const items = await prisma.giftcode.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        redemptions: {
          orderBy: { redeemedAt: 'desc' },
          take: 25,
        },
      },
    });

    res.json({
      success: true,
      data: items,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/giftcodes
 * Tạo mã Giftcode mới và tùy chọn Drop ngay lên kênh Discord
 */
export const createGiftcode = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const rawCode = req.body?.code || `GIFT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const code = normalizeCodeString(rawCode);
    const title = cleanString(req.body?.title || `Sự kiện Giftcode ${code}`, { field: 'title', min: 2, max: 200 });
    const description = req.body?.description
      ? cleanString(req.body.description, { max: 2000, allowEmpty: true })
      : null;
    const cluster = cleanString(req.body?.cluster || 'Toàn Server', { max: 60 }) || 'Toàn Server';
    const maxUses = cleanInteger(req.body?.maxUses ?? 50, { min: 1, max: 100_000, fallback: 50, field: 'maxUses' });
    const rewardExperience = cleanInteger(req.body?.rewardExperience ?? 100, { min: 0, max: 100_000, fallback: 100, field: 'rewardExperience' });
    const rewardSpins = cleanInteger(req.body?.rewardSpins ?? 0, { min: 0, max: 100, fallback: 0, field: 'rewardSpins' });
    const rewardCommand = req.body?.rewardCommand
      ? cleanString(req.body.rewardCommand, { max: 500, allowEmpty: true })
      : null;
    const minChatLevel = cleanInteger(req.body?.minChatLevel ?? 0, { min: 0, max: 1000, fallback: 0, field: 'minChatLevel' });
    const expiresAt = req.body?.expiresAt ? cleanDate(req.body.expiresAt, 'expiresAt') : null;
    const discordChannelId = req.body?.discordChannelId
      ? cleanString(req.body.discordChannelId, { max: 32, allowEmpty: true })
      : null;
    const mentionText = req.body?.mentionText
      ? cleanString(req.body.mentionText, { max: 120, allowEmpty: true })
      : '';

    const duplicate = await prisma.giftcode.findUnique({ where: { code } });
    if (duplicate) {
      return res.status(409).json({ success: false, message: `Mã Giftcode "${code}" đã tồn tại` });
    }

    let created = await prisma.giftcode.create({
      data: {
        guildId,
        code,
        title,
        description,
        cluster,
        maxUses,
        rewardExperience,
        rewardSpins,
        rewardCommand,
        minChatLevel,
        expiresAt,
        discordChannelId,
        status: 'ACTIVE',
        creatorId: req.user?.discordId || 'system',
        creatorName: req.user?.username || 'Admin',
      },
      include: { redemptions: true },
    });

    if (process.env.BOT_TOKEN && discordChannelId && /^\d{15,22}$/.test(discordChannelId)) {
      try {
        const payload = buildGiftcodeDropEmbedPayload(created, { mentionText });
        const sent = await sendChannelMessage(discordChannelId, payload);
        if (sent?.id) {
          created = await prisma.giftcode.update({
            where: { id: created.id },
            data: { discordMessageId: sent.id },
            include: { redemptions: true },
          });
          await addMessageReactions(discordChannelId, sent.id, ['👍', '👎']).catch(() => {});
        }
      } catch (err) {
        console.warn('[GIFTCODE DROP DISCORD WARN]', err.message);
      }
    }

    emit('giftcode:created', created);

    await logAudit({
      action: 'giftcode.create',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: created.id, code: created.code, maxUses, rewardExperience, discordChannelId },
    });

    res.status(201).json({
      success: true,
      data: created,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * PATCH /api/community/giftcodes/:id
 */
export const updateGiftcode = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.giftcode.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giftcode' });
    }

    const data = {};
    if (req.body?.status !== undefined) {
      data.status = cleanEnum(String(req.body.status).toUpperCase(), GIFTCODE_STATUSES, 'status');
    }
    if (req.body?.maxUses !== undefined) {
      data.maxUses = cleanInteger(req.body.maxUses, { min: 1, max: 100_000, field: 'maxUses' });
    }
    if (req.body?.title !== undefined) {
      data.title = cleanString(req.body.title, { min: 2, max: 200, field: 'title' });
    }
    if (req.body?.expiresAt !== undefined) {
      data.expiresAt = req.body.expiresAt ? cleanDate(req.body.expiresAt, 'expiresAt') : null;
    }

    const updated = await prisma.giftcode.update({
      where: { id },
      data,
      include: { redemptions: { orderBy: { redeemedAt: 'desc' }, take: 25 } },
    });

    if (
      process.env.BOT_TOKEN &&
      updated.discordChannelId &&
      updated.discordMessageId &&
      /^\d{15,22}$/.test(updated.discordChannelId)
    ) {
      const payload = buildGiftcodeDropEmbedPayload(updated);
      await editChannelMessage(updated.discordChannelId, updated.discordMessageId, payload).catch(() => {});
    }

    emit('giftcode:updated', updated);

    res.json({ success: true, data: updated });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/community/giftcodes/:id/broadcast
 * Drop / Phát sóng lại Giftcode lên kênh Discord kèm Reaction 👍 / 👎
 */
export const broadcastGiftcode = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.giftcode.findUnique({
      where: { id },
      include: { redemptions: { orderBy: { redeemedAt: 'desc' }, take: 25 } },
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giftcode' });
    }

    const discordChannelId = cleanString(
      req.body?.discordChannelId || req.body?.channelId || existing.discordChannelId,
      { field: 'discordChannelId', min: 5, max: 32, allowEmpty: false }
    );
    const mentionText = req.body?.mentionText
      ? cleanString(req.body.mentionText, { max: 120, allowEmpty: true })
      : '';

    let discordMessageId = existing.discordMessageId;
    if (process.env.BOT_TOKEN && /^\d{15,22}$/.test(discordChannelId)) {
      const payload = buildGiftcodeDropEmbedPayload(existing, { mentionText });
      const sent = await sendChannelMessage(discordChannelId, payload);
      if (sent?.id) {
        discordMessageId = sent.id;
        await addMessageReactions(discordChannelId, sent.id, ['👍', '👎']).catch(() => {});
      }
    }

    const updated = await prisma.giftcode.update({
      where: { id },
      data: { discordChannelId, discordMessageId },
      include: { redemptions: { orderBy: { redeemedAt: 'desc' }, take: 25 } },
    });

    res.json({
      success: true,
      data: updated,
      discordMessageId,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/community/giftcodes/redeem
 * Người chơi nhập Giftcode (kiểm tra nguyên tử, chống trùng, cộng EXP tự động)
 */
export const redeemGiftcode = async (req, res, next) => {
  try {
    const code = normalizeCodeString(req.body?.code);
    const minecraftName = cleanString(req.body?.minecraftName, {
      field: 'minecraftName',
      min: 2,
      max: 32,
      allowEmpty: false,
    });
    const userId = cleanString(req.body?.userId || req.user?.discordId, {
      field: 'userId',
      min: 1,
      max: 32,
      allowEmpty: false,
    });
    const userName = cleanString(req.body?.userName || req.user?.username || 'Player', {
      field: 'userName',
      max: 100,
    });

    const giftcode = await prisma.giftcode.findUnique({ where: { code } });
    if (!giftcode) {
      return res.status(404).json({ success: false, code: 'GIFTCODE_NOT_FOUND', message: `Mã Giftcode "${code}" không tồn tại!` });
    }

    if (giftcode.status !== 'ACTIVE') {
      return res.status(409).json({ success: false, code: 'GIFTCODE_INACTIVE', message: `Mã Giftcode "${code}" hiện đã ngừng hoạt động hoặc hết lượt!` });
    }

    if (giftcode.expiresAt && new Date(giftcode.expiresAt).getTime() <= Date.now()) {
      await prisma.giftcode.update({ where: { id: giftcode.id }, data: { status: 'EXPIRED' } }).catch(() => {});
      return res.status(409).json({ success: false, code: 'GIFTCODE_EXPIRED', message: `Mã Giftcode "${code}" đã hết hạn sử dụng!` });
    }

    if (giftcode.usedCount >= giftcode.maxUses) {
      await prisma.giftcode.update({ where: { id: giftcode.id }, data: { status: 'DEPLETED' } }).catch(() => {});
      return res.status(409).json({ success: false, code: 'GIFTCODE_DEPLETED', message: `Mã Giftcode "${code}" đã hết sạch lượt nhập (${giftcode.maxUses}/${giftcode.maxUses})!` });
    }

    // Kiểm tra Level Chat tối thiểu nếu có cấu hình chống clone
    const targetGuildId = /^\d{15,22}$/.test(giftcode.guildId)
      ? giftcode.guildId
      : (process.env.GUILD_ID || giftcode.guildId);

    if (giftcode.minChatLevel > 0 && /^\d{15,22}$/.test(targetGuildId) && /^\d{15,22}$/.test(userId)) {
      const profile = await prisma.chatLevelProfile.findUnique({
        where: { guildId_userId: { guildId: targetGuildId, userId } },
      });
      const currentLevel = profile?.level || 0;
      if (currentLevel < giftcode.minChatLevel) {
        return res.status(403).json({
          success: false,
          code: 'LEVEL_TOO_LOW',
          message: `Bạn cần đạt tối thiểu Level Chat ${giftcode.minChatLevel} để nhập mã này (Level hiện tại: ${currentLevel}).`,
        });
      }
    }

    let txResult;
    try {
      txResult = await prisma.$transaction(async (tx) => {
        const existingRedemption = await tx.giftcodeRedemption.findUnique({
          where: { giftcodeId_userId: { giftcodeId: giftcode.id, userId } },
        });
        if (existingRedemption) {
          const dupErr = new Error('Bạn đã nhập mã Giftcode này trước đó rồi!');
          dupErr.code = 'ALREADY_REDEEMED';
          throw dupErr;
        }

        const fresh = await tx.giftcode.findUnique({ where: { id: giftcode.id } });
        if (!fresh || fresh.status !== 'ACTIVE' || fresh.usedCount >= fresh.maxUses) {
          const fullErr = new Error('Mã Giftcode vừa hết lượt nhập!');
          fullErr.code = 'GIFTCODE_DEPLETED';
          throw fullErr;
        }

        const newUsedCount = fresh.usedCount + 1;
        const newStatus = newUsedCount >= fresh.maxUses ? 'DEPLETED' : 'ACTIVE';

        const updatedGiftcode = await tx.giftcode.update({
          where: { id: giftcode.id },
          data: {
            usedCount: newUsedCount,
            status: newStatus,
          },
        });

        const redemption = await tx.giftcodeRedemption.create({
          data: {
            giftcodeId: giftcode.id,
            guildId: String(targetGuildId),
            userId,
            userName,
            minecraftName,
            awardedExperience: giftcode.rewardExperience,
            awardedSpins: giftcode.rewardSpins,
          },
        });

        return { updatedGiftcode, redemption };
      });
    } catch (txErr) {
      if (txErr.code === 'ALREADY_REDEEMED' || txErr.code === 'GIFTCODE_DEPLETED') {
        return res.status(409).json({ success: false, code: txErr.code, message: txErr.message });
      }
      throw txErr;
    }

    // Cộng thưởng EXP Discord tự động nếu có
    let levelProfile = null;
    if (giftcode.rewardExperience > 0 && /^\d{15,22}$/.test(targetGuildId) && /^\d{15,22}$/.test(userId)) {
      try {
        const chatCfg = await loadGuildChatLevelConfig(targetGuildId);
        const awardRes = await addChatExperience({
          guildId: targetGuildId,
          userId,
          experience: giftcode.rewardExperience,
          config: chatCfg,
        });
        levelProfile = awardRes?.profile || null;
      } catch (err) {
        console.warn('[GIFTCODE REWARD EXP WARN]', err.message);
      }
    }

    // Cập nhật lại số lượt còn lại trên Embed Discord nếu có
    if (
      process.env.BOT_TOKEN &&
      txResult.updatedGiftcode.discordChannelId &&
      txResult.updatedGiftcode.discordMessageId &&
      /^\d{15,22}$/.test(txResult.updatedGiftcode.discordChannelId)
    ) {
      const payload = buildGiftcodeDropEmbedPayload(txResult.updatedGiftcode);
      await editChannelMessage(
        txResult.updatedGiftcode.discordChannelId,
        txResult.updatedGiftcode.discordMessageId,
        payload
      ).catch(() => {});
    }

    emit('giftcode:redeemed', {
      giftcode: txResult.updatedGiftcode,
      redemption: txResult.redemption,
    });

    res.status(201).json({
      success: true,
      message: `Chúc mừng! Bạn đã nhập mã "${code}" thành công cho nhân vật ${minecraftName}.`,
      data: {
        redemption: txResult.redemption,
        giftcode: txResult.updatedGiftcode,
        levelProfile,
      },
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * DELETE /api/community/giftcodes/:id
 */
export const deleteGiftcode = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.giftcode.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giftcode' });
    }
    await prisma.giftcode.delete({ where: { id } });
    emit('giftcode:deleted', { id });
    res.json({ success: true, message: 'Đã xóa Giftcode thành công' });
  } catch (error) {
    next(error);
  }
};

// ============================================================================
// COMMUNITY GIVEAWAY BOT ENGINE (1-Click 🎉 Entry, Countdown, Auto-Draw, Reroll)
// ============================================================================

function parseJsonArraySafe(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function pickRandomWinners(entries, count) {
  const pool = [...entries];
  const winners = [];
  const target = Math.min(pool.length, Math.max(1, Number(count) || 1));
  while (winners.length < target && pool.length > 0) {
    const idx = crypto.randomInt(0, pool.length);
    winners.push(pool.splice(idx, 1)[0]);
  }
  return winners;
}

/**
 * Xây dựng Discord Embed & Buttons chuẩn phong cách GiveawayBot cộng đồng
 */
export function buildGiveawayEmbedPayload(giveaway, { mentionText = '' } = {}) {
  const isEnded = giveaway.status !== 'ACTIVE';
  const endUnix = Math.floor(new Date(giveaway.endsAt || Date.now()).getTime() / 1000);
  const endedUnix = giveaway.endedAt
    ? Math.floor(new Date(giveaway.endedAt).getTime() / 1000)
    : endUnix;
  const hostDisplay = /^\d{15,22}$/.test(String(giveaway.hostId || ''))
    ? `<@${giveaway.hostId}>`
    : `**${giveaway.hostName || 'Admin'}**`;

  const winnerIds = parseJsonArraySafe(giveaway.winnerIds);
  const winnerNames = parseJsonArraySafe(giveaway.winnerNames);
  const winnerMentions = winnerIds.length
    ? winnerIds.map((uid, idx) => (/^\d{15,22}$/.test(String(uid)) ? `<@${uid}>` : `**${winnerNames[idx] || uid}**`)).join(', ')
    : '*(Chưa có người tham gia đủ điều kiện)*';

  const descLines = [];
  if (giveaway.description && String(giveaway.description).trim()) {
    descLines.push(String(giveaway.description).trim());
    descLines.push('');
  }

  if (!isEnded) {
    descLines.push('👉 Nhấn vào nút **🎉 Tham Gia Giveaway** bên dưới để đăng ký quay thưởng!');
    descLines.push('');
    descLines.push(`⏰ **Kết thúc:** <t:${endUnix}:R> (<t:${endUnix}:f>)`);
    descLines.push(`👑 **Tổ chức bởi:** ${hostDisplay}`);
    descLines.push(`🌐 **Cụm áp dụng:** \`${giveaway.cluster || 'Toàn Server'}\``);
    descLines.push(`🏆 **Số lượng giải:** **${giveaway.winnerCount}** người trúng giải`);
    descLines.push(`👥 **Đã tham gia:** **${giveaway.entriesCount || 0}** thành viên`);
  } else {
    descLines.push(`🏆 **Người trúng giải (${winnerIds.length}/${giveaway.winnerCount}):** ${winnerMentions}`);
    descLines.push(`👑 **Tổ chức bởi:** ${hostDisplay}`);
    descLines.push(`🌐 **Cụm áp dụng:** \`${giveaway.cluster || 'Toàn Server'}\``);
    descLines.push(`👥 **Tổng người tham gia:** **${giveaway.entriesCount || 0}** thành viên`);
    descLines.push(`🕒 **Đã kết thúc lúc:** <t:${endedUnix}:f> (<t:${endedUnix}:R>)`);
  }

  const fields = [];
  if (giveaway.rewardExperience > 0 || giveaway.rewardSpins > 0) {
    const bonusParts = [];
    if (giveaway.rewardExperience > 0) bonusParts.push(`✨ **+${giveaway.rewardExperience} EXP** Level Chat`);
    if (giveaway.rewardSpins > 0) bonusParts.push(`🎰 **+${giveaway.rewardSpins} Lượt quay** In-game`);
    fields.push({
      name: '🎁 Phần thưởng tự động cộng thêm khi trúng',
      value: bonusParts.join(' • '),
      inline: false,
    });
  }

  if (giveaway.minChatLevel > 0 || giveaway.requiredRoleId) {
    const reqParts = [];
    if (giveaway.minChatLevel > 0) reqParts.push(`Đạt **Level Chat ≥ ${giveaway.minChatLevel}**`);
    if (giveaway.requiredRoleId) reqParts.push(`Có Role <@&${giveaway.requiredRoleId}>`);
    fields.push({
      name: '🛡️ Điều kiện tham gia (Chống Clone)',
      value: reqParts.join(' • '),
      inline: false,
    });
  }

  const embed = {
    color: !isEnded ? 0x5865F2 : (winnerIds.length ? 0x30D158 : 0x8E8E93),
    title: !isEnded
      ? `🎉 GIVEAWAY: ${giveaway.title} 🎉`.slice(0, 250)
      : `🎊 [ĐÃ KẾT THÚC] GIVEAWAY: ${giveaway.title}`.slice(0, 250),
    description: descLines.join('\n').slice(0, 3900),
    fields,
    footer: {
      text: !isEnded
        ? `Mã Giveaway: #${String(giveaway.id).slice(-6)} • Bấm nút 🎉 bên dưới để tham gia!`
        : `Mã Giveaway: #${String(giveaway.id).slice(-6)} • Đã quay thưởng tự động công bằng`,
    },
    timestamp: new Date(giveaway.endsAt || Date.now()).toISOString(),
  };

  if (giveaway.bannerUrl) {
    embed.image = { url: giveaway.bannerUrl };
  }

  const components = [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: !isEnded ? 1 : 2, // Primary Blurple when active, Secondary Gray when ended
          custom_id: `giveaway_enter:${giveaway.id}`,
          label: !isEnded
            ? `🎉 Tham Gia Giveaway (${giveaway.entriesCount || 0})`
            : `🎊 Đã Kết Thúc (${giveaway.entriesCount || 0} người tham gia)`,
          disabled: isEnded,
        },
        {
          type: 2,
          style: 2,
          custom_id: `giveaway_participants:${giveaway.id}`,
          label: '👥 Danh sách tham gia',
        },
      ],
    },
  ];

  const payload = { embeds: [embed], components };
  if (mentionText && String(mentionText).trim()) {
    payload.content = String(mentionText).trim();
  } else if (!isEnded) {
    payload.content = '🎉 **GIVEAWAY SỰ KIỆN MỚI ĐANG DIỄN RA!** 🎉';
  } else {
    payload.content = '🎊 **GIVEAWAY ĐÃ KẾT THÚC!** 🎊';
  }
  return payload;
}

/**
 * Thực thi quay số kết thúc 1 Giveaway (dùng chung cho cả nút bấm Admin, lệnh /giveaway end và Scheduler tự động)
 */
export async function executeGiveawayDraw(giveawayId, { actorId = 'system', actorName = 'GiveawayBot' } = {}) {
  const existing = await prisma.giveaway.findUnique({
    where: { id: giveawayId },
    include: { entries: true },
  });
  if (!existing) return null;
  if (existing.status !== 'ACTIVE') return existing;

  const winners = pickRandomWinners(existing.entries || [], existing.winnerCount);
  const winnerIds = winners.map((w) => w.userId);
  const winnerNames = winners.map((w) => w.userName);

  const updated = await prisma.$transaction(async (tx) => {
    if (winnerIds.length > 0) {
      await tx.giveawayEntry.updateMany({
        where: { giveawayId: existing.id, userId: { in: winnerIds } },
        data: { isWinner: true },
      });
    }
    return tx.giveaway.update({
      where: { id: existing.id },
      data: {
        status: 'ENDED',
        endedAt: new Date(),
        winnerIds: JSON.stringify(winnerIds),
        winnerNames: JSON.stringify(winnerNames),
      },
      include: { entries: { orderBy: { enteredAt: 'desc' }, take: 50 } },
    });
  });

  // Cộng thưởng EXP Discord tự động cho từng người trúng giải
  const targetGuildId = /^\d{15,22}$/.test(updated.guildId)
    ? updated.guildId
    : (process.env.GUILD_ID || updated.guildId);

  if (updated.rewardExperience > 0 && /^\d{15,22}$/.test(targetGuildId)) {
    const chatCfg = await loadGuildChatLevelConfig(targetGuildId);
    for (const w of winners) {
      if (/^\d{15,22}$/.test(w.userId)) {
        await addChatExperience({
          guildId: targetGuildId,
          userId: w.userId,
          experience: updated.rewardExperience,
          config: chatCfg,
        }).catch(() => {});
      }
    }
  }

  // Cập nhật Embed gốc trên Discord & Gửi thông báo chúc mừng công khai
  if (process.env.BOT_TOKEN && updated.discordChannelId && /^\d{15,22}$/.test(updated.discordChannelId)) {
    if (updated.discordMessageId) {
      const endedPayload = buildGiveawayEmbedPayload(updated);
      await editChannelMessage(updated.discordChannelId, updated.discordMessageId, endedPayload).catch(() => {});
    }

    if (winners.length > 0) {
      const mentions = winners
        .map((w) => (/^\d{15,22}$/.test(w.userId) ? `<@${w.userId}>` : `**${w.userName}**`))
        .join(', ');
      const bonusNote = updated.rewardExperience > 0 ? ` (Đã tự động cộng **+${updated.rewardExperience} EXP**!)` : '';
      await sendChannelMessage(updated.discordChannelId, {
        content: `🎉 Chúc mừng ${mentions}! Bạn đã trúng giải **${updated.title}** (${updated.cluster})!${bonusNote} 🥳`,
        embeds: [
          {
            color: 0x30D158,
            title: `🏆 KẾT QUẢ QUAY THƯỞNG GIVEAWAY: ${updated.title}`,
            description: [
              `• **Người trúng giải (${winners.length}/${updated.winnerCount}):** ${mentions}`,
              `• **Tổng người tham gia:** **${updated.entriesCount}** thành viên`,
              `• **Người tổ chức:** ${/^\d{15,22}$/.test(updated.hostId) ? `<@${updated.hostId}>` : updated.hostName}`,
              '',
              '👉 Người trúng giải vui lòng liên hệ Ban Quản Trị hoặc tạo Ticket nhận thưởng!',
            ].join('\n'),
            footer: { text: `Mã Giveaway #${String(updated.id).slice(-6)} • Quay thưởng tự động` },
            timestamp: new Date().toISOString(),
          },
        ],
      }).catch(() => {});

      // Gửi DM riêng báo tin mừng cho từng người trúng
      for (const w of winners) {
        if (/^\d{15,22}$/.test(w.userId)) {
          await sendDM(w.userId, {
            embeds: [
              {
                color: 0x30D158,
                title: `🎉 CHÚC MỪNG BẠN ĐÃ TRÚNG GIVEAWAY!`,
                description: [
                  `Xin chúc mừng **${w.userName}**! Bạn là người may mắn trúng phần thưởng:`,
                  `### 🎁 ${updated.title} (${updated.cluster})`,
                  updated.rewardExperience > 0 ? `✨ Hệ thống đã tự động cộng **+${updated.rewardExperience} EXP** vào hồ sơ Level Chat của bạn!` : '',
                  '',
                  'Hãy kiểm tra kênh sự kiện trên Discord hoặc mở Ticket hỗ trợ để nhận phần thưởng In-game nhé!',
                ].filter(Boolean).join('\n'),
                timestamp: new Date().toISOString(),
              },
            ],
          }).catch(() => {});
        }
      }
    } else {
      await sendChannelMessage(updated.discordChannelId, {
        content: `ℹ️ Giveaway **${updated.title}** đã kết thúc nhưng không có thành viên nào tham gia.`,
      }).catch(() => {});
    }
  }

  emit('giveaway:updated', updated);

  await logAudit({
    action: 'giveaway.draw',
    actorId,
    actorName,
    metadata: { id: updated.id, title: updated.title, winnerIds, entriesCount: updated.entriesCount },
  }).catch(() => {});

  return updated;
}

/**
 * GET /api/community/giveaways
 */
export const listGiveaways = async (req, res, next) => {
  try {
    const status = req.query.status ? cleanString(req.query.status, { max: 32 }) : null;
    const where = {};
    if (status && status !== 'ALL') where.status = status;

    const items = await prisma.giveaway.findMany({
      where,
      orderBy: [{ status: 'asc' }, { endsAt: 'asc' }, { createdAt: 'desc' }],
      include: {
        entries: {
          orderBy: { enteredAt: 'desc' },
          take: 50,
        },
      },
    });

    res.json({
      success: true,
      data: items,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/giveaways
 * Tạo Giveaway mới & đăng Embed có nút 🎉 Tham Gia lên kênh Discord
 */
export const createGiveaway = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const title = cleanString(req.body?.title, { field: 'title', min: 2, max: 200, allowEmpty: false });
    const description = req.body?.description
      ? cleanString(req.body.description, { max: 2000, allowEmpty: true })
      : null;
    const cluster = cleanString(req.body?.cluster || 'Toàn Server', { max: 60 }) || 'Toàn Server';
    const winnerCount = cleanInteger(req.body?.winnerCount ?? 1, { min: 1, max: 50, fallback: 1, field: 'winnerCount' });
    const rewardExperience = cleanInteger(req.body?.rewardExperience ?? 0, { min: 0, max: 100_000, fallback: 0, field: 'rewardExperience' });
    const rewardSpins = cleanInteger(req.body?.rewardSpins ?? 0, { min: 0, max: 100, fallback: 0, field: 'rewardSpins' });
    const minChatLevel = cleanInteger(req.body?.minChatLevel ?? 0, { min: 0, max: 1000, fallback: 0, field: 'minChatLevel' });
    const requiredRoleId = req.body?.requiredRoleId
      ? cleanString(req.body.requiredRoleId, { max: 32, allowEmpty: true })
      : null;
    const bannerUrl = req.body?.bannerUrl
      ? cleanString(req.body.bannerUrl, { max: 500, allowEmpty: true })
      : null;
    const discordChannelId = req.body?.discordChannelId
      ? cleanString(req.body.discordChannelId, { max: 32, allowEmpty: true })
      : null;
    const mentionText = req.body?.mentionText
      ? cleanString(req.body.mentionText, { max: 120, allowEmpty: true })
      : '';

    let endsAt;
    if (req.body?.endsAt) {
      endsAt = cleanDate(req.body.endsAt, 'endsAt');
    } else {
      const durationMinutes = cleanInteger(req.body?.durationMinutes ?? 60, {
        min: 1,
        max: 43_200, // tối đa 30 ngày
        fallback: 60,
        field: 'durationMinutes',
      });
      endsAt = new Date(Date.now() + durationMinutes * 60 * 1000);
    }

    const hostId = cleanString(req.body?.hostId || req.user?.discordId || 'system', { max: 32 });
    const hostName = cleanString(req.body?.hostName || req.user?.username || 'Admin', { max: 100 });

    let created = await prisma.giveaway.create({
      data: {
        guildId,
        title,
        description,
        cluster,
        winnerCount,
        rewardExperience,
        rewardSpins,
        minChatLevel,
        requiredRoleId: requiredRoleId || null,
        bannerUrl: bannerUrl || null,
        endsAt,
        status: 'ACTIVE',
        discordChannelId: discordChannelId || null,
        hostId,
        hostName,
      },
      include: { entries: true },
    });

    if (process.env.BOT_TOKEN && discordChannelId && /^\d{15,22}$/.test(discordChannelId)) {
      try {
        const payload = buildGiveawayEmbedPayload(created, { mentionText });
        const sent = await sendChannelMessage(discordChannelId, payload);
        if (sent?.id) {
          created = await prisma.giveaway.update({
            where: { id: created.id },
            data: { discordMessageId: sent.id },
            include: { entries: true },
          });
          await addMessageReactions(discordChannelId, sent.id, ['🎉', '👍']).catch(() => {});
        }
      } catch (err) {
        console.warn('[GIVEAWAY DISCORD SEND WARN]', err.message);
      }
    }

    emit('giveaway:created', created);

    await logAudit({
      action: 'giveaway.create',
      actorId: hostId,
      actorName: hostName,
      metadata: { id: created.id, title, winnerCount, endsAt, discordChannelId },
    });

    res.status(201).json({
      success: true,
      data: created,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * POST /api/community/giveaways/:id/enter
 * Thành viên bấm nút 🎉 Tham Gia Giveaway trên Discord (1-Click Entry)
 */
export const enterGiveaway = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const userId = cleanString(req.body?.userId || req.user?.discordId, {
      field: 'userId',
      min: 1,
      max: 32,
      allowEmpty: false,
    });
    const userName = cleanString(req.body?.userName || req.user?.username || 'Member', {
      field: 'userName',
      max: 100,
    });
    const memberRoleIds = Array.isArray(req.body?.memberRoleIds)
      ? req.body.memberRoleIds.map((r) => String(r))
      : [];

    const giveaway = await prisma.giveaway.findUnique({ where: { id } });
    if (!giveaway) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy sự kiện Giveaway này!' });
    }

    if (giveaway.status !== 'ACTIVE' || new Date(giveaway.endsAt).getTime() <= Date.now()) {
      return res.status(409).json({
        success: false,
        code: 'GIVEAWAY_ENDED',
        message: 'Sự kiện Giveaway này đã kết thúc thời gian tham gia!',
      });
    }

    if (giveaway.requiredRoleId && !memberRoleIds.includes(String(giveaway.requiredRoleId))) {
      return res.status(403).json({
        success: false,
        code: 'MISSING_REQUIRED_ROLE',
        message: `Bạn cần có Role <@&${giveaway.requiredRoleId}> để tham gia Giveaway này!`,
      });
    }

    const targetGuildId = /^\d{15,22}$/.test(giveaway.guildId)
      ? giveaway.guildId
      : (process.env.GUILD_ID || giveaway.guildId);

    if (giveaway.minChatLevel > 0 && /^\d{15,22}$/.test(targetGuildId) && /^\d{15,22}$/.test(userId)) {
      const profile = await prisma.chatLevelProfile.findUnique({
        where: { guildId_userId: { guildId: targetGuildId, userId } },
      });
      const currentLevel = profile?.level || 0;
      if (currentLevel < giveaway.minChatLevel) {
        return res.status(403).json({
          success: false,
          code: 'LEVEL_TOO_LOW',
          message: `Giveaway này yêu cầu đạt **Level Chat ≥ ${giveaway.minChatLevel}** để chống tài khoản clone (Level hiện tại của bạn: **${currentLevel}**).`,
        });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const existingEntry = await tx.giveawayEntry.findUnique({
        where: { giveawayId_userId: { giveawayId: id, userId } },
      });

      if (existingEntry) {
        const currentGiveaway = await tx.giveaway.findUnique({ where: { id } });
        return { alreadyEntered: true, updatedGiveaway: currentGiveaway, entry: existingEntry };
      }

      const entry = await tx.giveawayEntry.create({
        data: {
          giveawayId: id,
          guildId: String(targetGuildId),
          userId,
          userName,
        },
      });

      const entriesCount = await tx.giveawayEntry.count({ where: { giveawayId: id } });
      const updatedGiveaway = await tx.giveaway.update({
        where: { id },
        data: { entriesCount },
      });

      return { alreadyEntered: false, updatedGiveaway, entry };
    });

    if (
      !result.alreadyEntered &&
      process.env.BOT_TOKEN &&
      result.updatedGiveaway.discordChannelId &&
      result.updatedGiveaway.discordMessageId &&
      /^\d{15,22}$/.test(result.updatedGiveaway.discordChannelId)
    ) {
      const payload = buildGiveawayEmbedPayload(result.updatedGiveaway);
      await editChannelMessage(
        result.updatedGiveaway.discordChannelId,
        result.updatedGiveaway.discordMessageId,
        payload
      ).catch(() => {});
    }

    emit('giveaway:updated', result.updatedGiveaway);

    res.json({
      success: true,
      alreadyEntered: result.alreadyEntered,
      message: result.alreadyEntered
        ? `Bạn đã có tên trong danh sách tham gia Giveaway "${giveaway.title}" rồi! (Tổng: ${result.updatedGiveaway.entriesCount} người)`
        : `🎉 Đăng ký tham gia Giveaway "${giveaway.title}" thành công! Chúc bạn may mắn!`,
      data: result.updatedGiveaway,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * GET /api/community/giveaways/:id/participants
 */
export const getGiveawayParticipants = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const giveaway = await prisma.giveaway.findUnique({
      where: { id },
      include: {
        entries: {
          orderBy: { enteredAt: 'desc' },
          take: 100,
        },
      },
    });
    if (!giveaway) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giveaway' });
    }
    res.json({
      success: true,
      data: giveaway,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/giveaways/:id/draw
 * Kết thúc sớm & Quay thưởng ngay lập tức
 */
export const drawGiveawayWinners = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.giveaway.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giveaway' });
    }

    const updated = await executeGiveawayDraw(id, {
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
    });

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/giveaways/:id/reroll
 * Quay lại người trúng giải mới (Reroll) giống các Bot Giveaway cộng đồng
 */
export const rerollGiveawayWinners = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const rerollCount = cleanInteger(req.body?.count ?? 1, { min: 1, max: 20, fallback: 1, field: 'count' });

    const existing = await prisma.giveaway.findUnique({
      where: { id },
      include: { entries: true },
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giveaway' });
    }
    if (!existing.entries?.length) {
      return res.status(409).json({ success: false, message: 'Giveaway này không có người tham gia để Reroll!' });
    }

    // Ưu tiên chọn những người chưa từng trúng trước đó; nếu hết thì lấy toàn bộ danh sách
    const nonWinners = existing.entries.filter((e) => !e.isWinner);
    const pool = nonWinners.length >= rerollCount ? nonWinners : existing.entries;
    const newWinners = pickRandomWinners(pool, rerollCount);
    const newWinnerIds = newWinners.map((w) => w.userId);
    const newWinnerNames = newWinners.map((w) => w.userName);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.giveawayEntry.updateMany({
        where: { giveawayId: id, userId: { in: newWinnerIds } },
        data: { isWinner: true },
      });
      return tx.giveaway.update({
        where: { id },
        data: {
          status: 'ENDED',
          endedAt: existing.endedAt || new Date(),
          winnerIds: JSON.stringify(newWinnerIds),
          winnerNames: JSON.stringify(newWinnerNames),
        },
        include: { entries: { orderBy: { enteredAt: 'desc' }, take: 50 } },
      });
    });

    if (process.env.BOT_TOKEN && updated.discordChannelId && /^\d{15,22}$/.test(updated.discordChannelId)) {
      if (updated.discordMessageId) {
        const payload = buildGiveawayEmbedPayload(updated);
        await editChannelMessage(updated.discordChannelId, updated.discordMessageId, payload).catch(() => {});
      }

      const mentions = newWinners
        .map((w) => (/^\d{15,22}$/.test(w.userId) ? `<@${w.userId}>` : `**${w.userName}**`))
        .join(', ');

      await sendChannelMessage(updated.discordChannelId, {
        content: `🎲 **REROLL GIVEAWAY!** Xin chúc mừng người trúng giải mới của **${updated.title}**: ${mentions}! 🥳`,
      }).catch(() => {});
    }

    emit('giveaway:updated', updated);

    await logAudit({
      action: 'giveaway.reroll',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: updated.id, title: updated.title, newWinnerIds },
    });

    res.json({
      success: true,
      data: updated,
      newWinners,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/giveaways/tick-due
 * Được gọi định kỳ bởi Bot Scheduler để tự động quay số các Giveaway đã hết hạn
 */
export const processDueGiveaways = async (req, res, next) => {
  try {
    const now = new Date();
    const dueList = await prisma.giveaway.findMany({
      where: {
        status: 'ACTIVE',
        endsAt: { lte: now },
      },
      take: 10,
    });

    const drawn = [];
    for (const g of dueList) {
      const result = await executeGiveawayDraw(g.id, { actorId: 'scheduler', actorName: 'GiveawayAutoDraw' });
      if (result) drawn.push(result.id);
    }

    res.json({
      success: true,
      drawnCount: drawn.length,
      drawnIds: drawn,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/community/giveaways/:id
 */
export const deleteGiveaway = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.giveaway.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy Giveaway' });
    }
    await prisma.giveaway.delete({ where: { id } });
    emit('giveaway:deleted', { id });
    res.json({ success: true, message: 'Đã xóa Giveaway thành công' });
  } catch (error) {
    next(error);
  }
};

// ============================================================================
// MOD BLACKLIST & TRA CỨU MOD (DISCORD COMPONENTS V2 - BUTTON LIỀN EMBED)
// ============================================================================

/**
 * GET /api/community/mod-blacklist
 */
export const listModBlacklist = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const panel = await ensureModBlacklistInitialized(guildId);

    const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : null;
    const categoryFilter = req.query.category ? String(req.query.category).toUpperCase() : null;
    const search = req.query.search ? String(req.query.search).trim().toLowerCase() : '';

    const where = { guildId };
    if (statusFilter && MOD_STATUSES.includes(statusFilter)) where.status = statusFilter;
    if (categoryFilter && MOD_CATEGORIES.includes(categoryFilter)) where.category = categoryFilter;

    let entries = await prisma.modBlacklistEntry.findMany({
      where,
      orderBy: [{ status: 'asc' }, { category: 'asc' }, { name: 'asc' }],
    });

    if (search) {
      entries = entries.filter(
        (e) =>
          e.name.toLowerCase().includes(search) ||
          String(e.aliases || '').toLowerCase().includes(search) ||
          String(e.reason || '').toLowerCase().includes(search)
      );
    }

    const allEntries = await prisma.modBlacklistEntry.findMany({
      where: { guildId },
      orderBy: { name: 'asc' },
    });

    const stats = {
      total: allEntries.length,
      banned: allEntries.filter((e) => e.status === 'BANNED').length,
      bannedClients: allEntries.filter((e) => e.status === 'BANNED' && e.category === 'HACK_CLIENT').length,
      bannedModules: allEntries.filter((e) => e.status === 'BANNED' && e.category === 'HACK_MODULE').length,
      conditional: allEntries.filter((e) => e.status === 'CONDITIONAL').length,
      allowed: allEntries.filter((e) => e.status === 'ALLOWED').length,
    };

    res.json({
      success: true,
      data: {
        entries,
        panel,
        stats,
        previewV2Payload: buildModBlacklistPanelV2Payload(allEntries, panel),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/mod-blacklist/lookup
 * Tra cứu Mod theo tên, từ khóa phụ (alias) hoặc ID mục
 */
export const lookupModBlacklist = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const panel = await ensureModBlacklistInitialized(guildId);
    const entries = await prisma.modBlacklistEntry.findMany({
      where: { guildId },
      orderBy: { name: 'asc' },
    });

    const entryId = req.body?.entryId || req.query?.entryId || null;
    const rawQuery = cleanString(req.body?.query || req.query?.query || '', {
      min: 0,
      max: 100,
      field: 'query',
      allowEmpty: true,
    });

    let primary = null;
    let related = [];

    if (entryId) {
      primary = entries.find((e) => e.id === String(entryId)) || null;
    } else if (rawQuery) {
      const matched = findMatchingMods(entries, rawQuery);
      primary = matched.primary;
      related = matched.related;
    }

    const v2Payload = buildModLookupResultV2Payload(
      primary?.name || rawQuery || 'Mod',
      primary,
      related,
      panel
    );

    res.json({
      success: true,
      data: {
        query: rawQuery,
        primary,
        related,
        panel,
        v2Payload,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/community/mod-blacklist/rules
 * Lấy Components V2 Payload cho nút "📖 Quy định"
 */
export const getModRulesPayload = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const panel = await ensureModBlacklistInitialized(guildId);
    const v2Payload = buildModRulesV2Payload(panel);

    res.json({
      success: true,
      data: {
        panel,
        v2Payload,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/community/mod-blacklist/filter/:status
 * Lấy Components V2 Payload khi bấm xem nhanh nhóm CONDITIONAL hoặc ALLOWED
 */
export const getModFilterPayload = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const status = cleanEnum(String(req.params.status || 'CONDITIONAL').toUpperCase(), MOD_STATUSES, {
      field: 'status',
      defaultValue: 'CONDITIONAL',
    });
    const panel = await ensureModBlacklistInitialized(guildId);
    const entries = await prisma.modBlacklistEntry.findMany({
      where: { guildId },
      orderBy: { name: 'asc' },
    });

    const v2Payload = buildModStatusGroupV2Payload(status, entries, panel);

    res.json({
      success: true,
      data: {
        status,
        panel,
        v2Payload,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/mod-blacklist/entries
 * Thêm mới hoặc cập nhật 1 Mod/Client trong danh sách
 */
export const createOrUpdateModEntry = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    await ensureModBlacklistInitialized(guildId);

    const name = cleanString(req.body?.name, { min: 1, max: 80, field: 'name' });
    const aliases = cleanString(req.body?.aliases || '', {
      min: 0,
      max: 250,
      field: 'aliases',
      allowEmpty: true,
    });
    const category = cleanEnum(String(req.body?.category || 'HACK_CLIENT').toUpperCase(), MOD_CATEGORIES, {
      field: 'category',
      defaultValue: 'HACK_CLIENT',
    });
    const status = cleanEnum(String(req.body?.status || 'BANNED').toUpperCase(), MOD_STATUSES, {
      field: 'status',
      defaultValue: 'BANNED',
    });
    const reason = cleanString(
      req.body?.reason || 'Client hỗ trợ các module cheat; không cho phép sử dụng trên server.',
      { min: 3, max: 1000, field: 'reason' }
    );
    const punishment = cleanString(
      req.body?.punishment || 'Ban 1–3 ngày tùy bằng chứng và mức độ.',
      { min: 2, max: 300, field: 'punishment' }
    );

    const entry = await prisma.modBlacklistEntry.upsert({
      where: {
        guildId_name: {
          guildId,
          name,
        },
      },
      update: {
        aliases,
        category,
        status,
        reason,
        punishment,
      },
      create: {
        guildId,
        name,
        aliases,
        category,
        status,
        reason,
        punishment,
        createdBy: req.user?.username || req.body?.createdBy || 'Admin',
      },
    });

    const syncInfo = await syncPublishedModBlacklistPanel(guildId);
    emit('modblacklist:updated', { entry, syncInfo });

    await logAudit({
      action: 'modblacklist.entry.upsert',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: entry.id, name: entry.name, status: entry.status, category: entry.category },
    });

    res.status(201).json({
      success: true,
      data: entry,
      syncInfo,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/community/mod-blacklist/entries/:id
 */
export const updateModEntryById = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.modBlacklistEntry.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy mục Mod/Client này' });
    }

    const data = {};
    if (req.body?.name !== undefined) {
      data.name = cleanString(req.body.name, { min: 1, max: 80, field: 'name' });
    }
    if (req.body?.aliases !== undefined) {
      data.aliases = cleanString(req.body.aliases, { min: 0, max: 250, field: 'aliases', allowEmpty: true });
    }
    if (req.body?.category !== undefined) {
      data.category = cleanEnum(String(req.body.category).toUpperCase(), MOD_CATEGORIES, { field: 'category' });
    }
    if (req.body?.status !== undefined) {
      data.status = cleanEnum(String(req.body.status).toUpperCase(), MOD_STATUSES, { field: 'status' });
    }
    if (req.body?.reason !== undefined) {
      data.reason = cleanString(req.body.reason, { min: 3, max: 1000, field: 'reason' });
    }
    if (req.body?.punishment !== undefined) {
      data.punishment = cleanString(req.body.punishment, { min: 2, max: 300, field: 'punishment' });
    }

    const updated = await prisma.modBlacklistEntry.update({
      where: { id },
      data,
    });

    const syncInfo = await syncPublishedModBlacklistPanel(existing.guildId);
    emit('modblacklist:updated', { entry: updated, syncInfo });

    res.json({
      success: true,
      data: updated,
      syncInfo,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/community/mod-blacklist/entries/:id
 */
export const deleteModEntryById = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.modBlacklistEntry.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy mục Mod/Client này' });
    }

    await prisma.modBlacklistEntry.delete({ where: { id } });
    const syncInfo = await syncPublishedModBlacklistPanel(existing.guildId);
    emit('modblacklist:deleted', { id, syncInfo });

    res.json({
      success: true,
      message: `Đã xóa "${existing.name}" khỏi danh sách Mod`,
      syncInfo,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/mod-blacklist/reset-defaults
 * Khôi phục bộ 59 Mod/Client tiêu chuẩn
 */
export const resetModBlacklistDefaults = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    await ensureModBlacklistInitialized(guildId);

    const seedItems = buildDefaultModSeedList(guildId);
    for (const item of seedItems) {
      await prisma.modBlacklistEntry.upsert({
        where: {
          guildId_name: {
            guildId,
            name: item.name,
          },
        },
        update: {
          aliases: item.aliases,
          category: item.category,
          status: item.status,
          reason: item.reason,
          punishment: item.punishment,
        },
        create: item,
      });
    }

    const syncInfo = await syncPublishedModBlacklistPanel(guildId);
    emit('modblacklist:reset', { guildId, count: seedItems.length, syncInfo });

    res.json({
      success: true,
      message: `Đã khôi phục đầy đủ ${seedItems.length} Mod/Client tiêu chuẩn!`,
      syncInfo,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/community/mod-blacklist/panel
 * Cập nhật cấu hình tiêu đề, quy định, màu sắc của bảng Mod Blacklist
 */
export const updateModBlacklistPanel = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    await ensureModBlacklistInitialized(guildId);

    const data = {};
    if (req.body?.brandTitle !== undefined) {
      data.brandTitle = cleanString(req.body.brandTitle, { min: 2, max: 100, field: 'brandTitle' });
    }
    if (req.body?.headerSubtitle !== undefined) {
      data.headerSubtitle = cleanString(req.body.headerSubtitle, { min: 2, max: 100, field: 'headerSubtitle' });
    }
    if (req.body?.policyBanSummary !== undefined) {
      data.policyBanSummary = cleanString(req.body.policyBanSummary, { min: 2, max: 200, field: 'policyBanSummary' });
    }
    if (req.body?.policyNote !== undefined) {
      data.policyNote = cleanString(req.body.policyNote, { min: 2, max: 250, field: 'policyNote' });
    }
    if (req.body?.footerBrand !== undefined) {
      data.footerBrand = cleanString(req.body.footerBrand, { min: 1, max: 50, field: 'footerBrand' });
    }
    if (req.body?.accentColor !== undefined) {
      const rawColor = req.body.accentColor;
      const parsedColor =
        typeof rawColor === 'string' && rawColor.startsWith('#')
          ? parseInt(rawColor.slice(1), 16)
          : Number(rawColor);
      if (!Number.isNaN(parsedColor) && parsedColor >= 0 && parsedColor <= 0xffffff) {
        data.accentColor = parsedColor;
      }
    }
    if (req.body?.rulesContent !== undefined) {
      data.rulesContent = cleanString(req.body.rulesContent, {
        min: 0,
        max: 3500,
        field: 'rulesContent',
        allowEmpty: true,
      });
    }

    const updated = await prisma.modBlacklistPanel.update({
      where: { guildId },
      data,
    });

    const syncInfo = await syncPublishedModBlacklistPanel(guildId);
    emit('modblacklist:panel_updated', { panel: updated, syncInfo });

    res.json({
      success: true,
      data: updated,
      syncInfo,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/community/mod-blacklist/publish
 * Đăng hoặc cập nhật bảng Mod Blacklist (Discord Components V2 - Nút liền trong khung) lên kênh Discord
 */
export const publishModBlacklistPanel = async (req, res, next) => {
  try {
    const guildId = resolveGuildId(req);
    const channelId = cleanString(req.body?.channelId || req.body?.discordChannelId, {
      min: 15,
      max: 25,
      field: 'channelId',
    });

    if (!/^\d{15,22}$/.test(channelId)) {
      throw new ValidationError('ID kênh Discord không hợp lệ', [{ field: 'channelId' }]);
    }

    const result = await publishModBlacklistPanelToChannel(guildId, channelId);
    emit('modblacklist:published', result);

    await logAudit({
      action: 'modblacklist.panel.publish',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { channelId, messageId: result.messageId, totalEntries: result.totalEntries },
    });

    res.json({
      success: true,
      message: 'Đã đăng bảng Mod Blacklist & Tra cứu Mod (Components V2) lên kênh Discord!',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};


