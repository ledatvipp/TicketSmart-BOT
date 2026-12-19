// ========================
// Slash Command: /changelog
// Broadcast Changelog Studio & Quản lý Nhật ký Cập nhật theo Cụm ngay trong Discord
// ========================

import {
  AttachmentBuilder,
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
} from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import { normalizeDiscordEmbedMarkdown } from '../../lib/discord.js';
import {
  renderAiSummaryCardPng,
  renderChangelogBannerPng,
} from '../utils/changelog-banner.js';
import {
  buildBotActorHeaders,
  verifyChangelogAdmin,
  invalidateAdminDmCache,
  extractClusterLabels,
  todayVersionTag,
  sanitizeDiscordText,
  getClusterAutocompleteChoices,
  getChangelogAutocompleteChoices,
  getDraftVersionAutocompleteChoices,
} from '../services/changelogStudioService.js';
import {
  buildRecordChangelogModal,
  openChangelogStudioInteraction,
  openEditChangelogStudioInteraction,
} from '../handlers/changelogInteractionHandler.js';
import {
  buildChangelogSavedActionRow,
  CHANGELOG_CATEGORY_META,
  buildChangelogHistoryPresentation,
  buildScheduleConfigPresentation,
  buildChangelogStatsPresentation,
} from '../ui/changelog-presentation.js';

const CATEGORY_CHOICES = [
  { name: '✨ Tính năng mới (FEATURE)', value: 'FEATURE' },
  { name: '⚡ Cải tiến / Tối ưu (IMPROVEMENT)', value: 'IMPROVEMENT' },
  { name: '🐛 Sửa lỗi (BUGFIX)', value: 'BUGFIX' },
  { name: '🛡️ Bảo mật (SECURITY)', value: 'SECURITY' },
  { name: '⚖️ Cân bằng (BALANCE)', value: 'BALANCE' },
  { name: '🎉 Sự kiện (EVENT)', value: 'EVENT' },
  { name: '📢 Cập nhật chung (GENERAL)', value: 'GENERAL' },
];

const HISTORY_STATUS_CHOICES = [
  { name: '📋 Tất cả bản tin', value: 'ALL' },
  { name: '📝 Bản nháp (DRAFT)', value: 'DRAFT' },
  { name: '⏰ Đã hẹn giờ (SCHEDULED)', value: 'SCHEDULED' },
  { name: '📣 Đã phát sóng (PUBLISHED)', value: 'PUBLISHED' },
  { name: '📦 Đã lưu trữ (ARCHIVED)', value: 'ARCHIVED' },
];

const BANNER_THEME_CHOICES = [
  { name: '🔥 Vàng Cam Hoàng Kim (Mặc định)', value: 'amber' },
  { name: '🌅 Cam Cháy Rực Lửa (Sunset)', value: 'sunset' },
  { name: '✨ Vàng Hoàng Gia (Royal Gold)', value: 'gold' },
  { name: '🌿 Xanh Ngọc (Emerald)', value: 'emerald' },
  { name: '🌊 Xanh Dương (Classic Blue)', value: 'blue' },
  { name: '🔮 Tím Arcane (Purple)', value: 'purple' },
  { name: '🌸 Đỏ Hồng (Crimson Rose)', value: 'rose' },
];

const BANNER_STYLE_CHOICES = [
  { name: '🖼️ Banner Update Log (1200×420)', value: 'banner' },
  { name: '✨ Thẻ AI Summary Infographic (1200×620)', value: 'summary_card' },
];

const PING_CHOICES = [
  { name: '🐟 @Cá Con (Mặc định)', value: 'ca_con' },
  { name: '🔕 Không ping', value: 'none' },
  { name: '📢 @everyone', value: 'everyone' },
  { name: '📍 @here', value: 'here' },
];

export const data = new SlashCommandBuilder()
  .setName('changelog')
  .setDescription('Quản lý, ghi nhận và phát sóng Changelog / Update theo từng Cụm máy chủ')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setDMPermission(true)
  .addSubcommand((sub) =>
    sub
      .setName('studio')
      .setDescription('Mở Broadcast Changelog Studio để gộp cụm, viết AI, xem trước và phát thông báo')
      .addChannelOption((opt) =>
        opt
          .setName('kenh')
          .setDescription('Kênh Discord mặc định để phát thông báo Changelog')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false)
      )
      .addAttachmentOption((opt) =>
        opt
          .setName('banner')
          .setDescription('Ảnh banner đính kèm cho bản tin Broadcast')
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName('ping')
          .setDescription('Kiểu ping khi phát thông báo (mặc định tag @Cá Con)')
          .setRequired(false)
          .addChoices(...PING_CHOICES)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('tu_dong_ai')
          .setDescription('Tự động tổng hợp AI ngay khi mở Studio')
          .setRequired(false)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('lay_anh_kenh')
          .setDescription('Tự lấy ảnh mới nhất từ kênh kho ảnh Discord (1390995261177987086)')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('ghi')
      .setDescription('Mở form ghi nhận nhanh Changelog / Update cho một cụm máy chủ')
      .addStringOption((opt) =>
        opt
          .setName('cum')
          .setDescription('Tên cụm máy chủ (vd: Skyblock, SMP, Toàn Hệ Thống)')
          .setRequired(false)
          .setAutocomplete(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('phan_loai')
          .setDescription('Danh mục thay đổi mặc định')
          .setRequired(false)
          .addChoices(...CATEGORY_CHOICES)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('nhanh')
      .setDescription('Ghi nhận Changelog 1 dòng siêu nhanh không cần mở popup (có autocomplete)')
      .addStringOption((opt) =>
        opt
          .setName('cum')
          .setDescription('Tên cụm máy chủ (gõ để gợi ý)')
          .setRequired(true)
          .setAutocomplete(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('noi_dung')
          .setDescription('Nội dung cập nhật (dùng dấu ; hoặc | để tự tách thành nhiều dòng)')
          .setRequired(true)
          .setMaxLength(1800)
      )
      .addStringOption((opt) =>
        opt
          .setName('tieu_de')
          .setDescription('Tiêu đề ngắn gọn (bỏ trống sẽ tự tạo theo cụm)')
          .setRequired(false)
          .setMaxLength(120)
      )
      .addStringOption((opt) =>
        opt
          .setName('phien_ban')
          .setDescription('Mã phiên bản (mặc định dùng tag ngày hiện tại)')
          .setRequired(false)
          .setMaxLength(40)
          .setAutocomplete(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('phan_loai')
          .setDescription('Danh mục cập nhật (mặc định: FEATURE)')
          .setRequired(false)
          .addChoices(...CATEGORY_CHOICES)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('tach_dong')
          .setDescription('Tự tách dấu ; hoặc | thành danh sách gạch đầu dòng (mặc định: Bật)')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('sua')
      .setDescription('Mở lại Studio để chỉnh sửa bản tin nháp hoặc bản tin đã phát lên Discord')
      .addStringOption((opt) =>
        opt
          .setName('ma_ban_tin')
          .setDescription('Chọn bản tin Changelog cần chỉnh sửa (gõ để tìm)')
          .setRequired(true)
          .setAutocomplete(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('lich-su')
      .setDescription('Xem danh sách lịch sử Changelog, lọc trạng thái, sửa Live hoặc khôi phục')
      .addStringOption((opt) =>
        opt
          .setName('trang_thai')
          .setDescription('Lọc theo trạng thái bản tin')
          .setRequired(false)
          .addChoices(...HISTORY_STATUS_CHOICES)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('lich-nhac')
      .setDescription('Xem, cấu hình chu kỳ nhắc DM và thêm/gỡ Sub-Admin phụ trách Changelog')
      .addBooleanOption((opt) =>
        opt
          .setName('bat_tat')
          .setDescription('Bật hoặc tắt lịch nhắc DM định kỳ')
          .setRequired(false)
      )
      .addIntegerOption((opt) =>
        opt
          .setName('chu_ky_ngay')
          .setDescription('Chu kỳ nhắc lại (từ 1 đến 90 ngày)')
          .setRequired(false)
          .setMinValue(1)
          .setMaxValue(90)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('gui_ngay')
          .setDescription('Gửi DM nhắc ngay lập tức cho Admin đang phụ trách')
          .setRequired(false)
      )
      .addUserOption((opt) =>
        opt
          .setName('them_admin')
          .setDescription('Thêm thành viên (Sub-Admin) nhận DM nhắc và dùng /changelog')
          .setRequired(false)
      )
      .addUserOption((opt) =>
        opt
          .setName('go_admin')
          .setDescription('Gỡ quyền Sub-Admin bổ sung khỏi danh sách nhận DM')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('nhap')
      .setDescription('Xem danh sách các bản nháp Changelog đang chờ phát sóng theo Cụm')
  )
  .addSubcommand((sub) =>
    sub
      .setName('nhac-admin')
      .setDescription('Gửi DM nhắc nhở Admin nộp Changelog / Update cho cụm phụ trách')
      .addUserOption((opt) =>
        opt
          .setName('admin')
          .setDescription('Admin cụ thể cần gửi nhắc (bỏ trống sẽ gửi toàn bộ Admin cấu hình)')
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('thong-ke')
      .setDescription('Xem thống kê Changelog theo Cụm, Danh mục và lượt bình chọn 👍/👎')
  )
  .addSubcommand((sub) =>
    sub
      .setName('banner')
      .setDescription('Tạo nhanh ảnh Banner PNG Update Log hoặc Thẻ AI Summary tông Vàng Cam')
      .addStringOption((opt) =>
        opt
          .setName('tieu_de')
          .setDescription('Tiêu đề chính hiển thị trên Banner')
          .setRequired(true)
          .setMaxLength(120)
      )
      .addStringOption((opt) =>
        opt
          .setName('cum')
          .setDescription('Tên Cụm máy chủ (gõ để gợi ý hoặc nhập nhiều cụm ngăn bằng dấu phẩy)')
          .setRequired(false)
          .setAutocomplete(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('phien_ban')
          .setDescription('Mã phiên bản (mặc định dùng tag ngày hôm nay)')
          .setRequired(false)
          .setMaxLength(40)
          .setAutocomplete(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('phan_loai')
          .setDescription('Danh mục thay đổi (mặc định FEATURE)')
          .setRequired(false)
          .addChoices(...CATEGORY_CHOICES)
      )
      .addStringOption((opt) =>
        opt
          .setName('chu_de_mau')
          .setDescription('Bảng màu nền Banner (mặc định Vàng Cam Hoàng Kim)')
          .setRequired(false)
          .addChoices(...BANNER_THEME_CHOICES)
      )
      .addStringOption((opt) =>
        opt
          .setName('mo_ta')
          .setDescription('Tóm tắt hoặc nhiều điểm nhấn (ngăn bằng dấu ; để tách từng dòng)')
          .setRequired(false)
          .setMaxLength(400)
      )
      .addStringOption((opt) =>
        opt
          .setName('kieu_anh')
          .setDescription('Kiểu ảnh xuất ra (mặc định Banner 1200x420)')
          .setRequired(false)
          .addChoices(...BANNER_STYLE_CHOICES)
      )
  );

/**
 * Chuẩn hóa nội dung ghi nhanh thành danh sách gạch đầu dòng sạch.
 */
export function formatQuickChangelogContent(rawContent, autoSplit = true) {
  const cleaned = sanitizeDiscordText(rawContent || '', 3500, { trim: true });
  if (!cleaned) return '';

  const segments =
    autoSplit === false
      ? cleaned.split(/\r?\n/)
      : cleaned.split(/\r?\n|[;|]+/);

  const lines = segments
    .map((line) => sanitizeDiscordText(line, 1000, { trim: true }))
    .filter(Boolean)
    .map((line) => (/^([-*•]|\d+[.)])\s+/.test(line) ? line : `- ${line}`));

  return sanitizeDiscordText(lines.join('\n'), 3500, { trim: true });
}

/**
 * Tạo Embed liệt kê danh sách bản nháp Changelog đang chờ phát.
 */
export function buildDraftListEmbed(drafts = []) {
  const safeDrafts = Array.isArray(drafts) ? drafts : [];
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`📝 BẢN NHÁP CHANGELOG ĐANG CHỜ PHÁT (${safeDrafts.length})`)
    .setTimestamp();

  if (safeDrafts.length === 0) {
    embed.setDescription(
      'Hiện chưa có bản nháp `DRAFT` nào trong Database.\n' +
        '👉 Dùng `/changelog ghi` hoặc `/changelog nhanh` để tạo bản nháp mới!'
    );
    return embed;
  }

  const lines = safeDrafts.slice(0, 15).map((draft, index) => {
    const meta = CHANGELOG_CATEGORY_META[draft?.category] || CHANGELOG_CATEGORY_META.FEATURE;
    const clusters = extractClusterLabels(draft);
    const clusterBadge = clusters.length > 0
      ? `**[${sanitizeDiscordText(clusters[0], 40)}]** `
      : '';
    const version = sanitizeDiscordText(draft?.version || 'N/A', 40) || 'N/A';
    const title = sanitizeDiscordText(draft?.title || '(Không tiêu đề)', 90) || '(Không tiêu đề)';
    const author = sanitizeDiscordText(draft?.authorName || 'Admin', 40) || 'Admin';
    const snippet = sanitizeDiscordText(
      String(draft?.content || '').replace(/\s+/g, ' '),
      110
    );

    return (
      `**${index + 1}.** ${meta.emoji} ${clusterBadge}\`${version}\` — **${title}**\n` +
      `└ *${author}*${snippet ? ` • ${snippet}` : ''}`
    );
  });

  if (safeDrafts.length > 15) {
    lines.push(`\n*...và ${safeDrafts.length - 15} bản nháp khác (dùng Broadcast Studio để xem toàn bộ).*`);
  }

  embed.setDescription(sanitizeDiscordText(lines.join('\n\n'), 3900));
  embed.setFooter({ text: 'Dùng /changelog studio để gom cụm, chạy AI Summary & phát thông báo' });
  return embed;
}

function buildDeferOptions(interaction) {
  return interaction?.inGuild?.() ? { ephemeral: true } : {};
}

async function safeEphemeralError(interaction, message) {
  const content = sanitizeDiscordText(message || '❌ Đã xảy ra lỗi không xác định.', 1900);
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply({ content, embeds: [], components: [] });
  }
  return interaction.reply({
    content,
    ...(interaction?.inGuild?.() ? { ephemeral: true } : {}),
  });
}

export async function autocomplete(interaction, { clientApi = apiClient } = {}) {
  try {
    const focused = interaction.options.getFocused(true);
    const fieldName = focused?.name;
    const query = typeof focused?.value === 'string' ? focused.value : String(focused?.value || '');

    let choices = [];
    if (fieldName === 'cum') {
      choices = await getClusterAutocompleteChoices(query, { clientApi });
    } else if (fieldName === 'phien_ban') {
      choices = await getDraftVersionAutocompleteChoices(query, { clientApi });
    } else if (fieldName === 'ma_ban_tin') {
      choices = await getChangelogAutocompleteChoices(query, { clientApi });
    }

    await interaction.respond(Array.isArray(choices) ? choices.slice(0, 25) : []);
  } catch (err) {
    logger?.warn?.(`[ChangelogAutocomplete] Lỗi autocomplete: ${err.message}`);
    await interaction.respond([]).catch(() => {});
  }
}

async function handleGhiSubcommand(interaction) {
  const defaultCluster = sanitizeDiscordText(
    interaction.options.getString('cum') || '',
    60,
    { trim: true }
  );
  const defaultCategory = interaction.options.getString('phan_loai') || 'FEATURE';

  const modal = buildRecordChangelogModal({
    defaultCategory,
    defaultCluster,
  });
  return interaction.showModal(modal);
}

async function handleStudioSubcommand(interaction, clientApi) {
  const channelOpt = interaction.options.getChannel('kenh');
  const bannerAttachment = interaction.options.getAttachment('banner');
  const ping = interaction.options.getString('ping');
  const autoAi = Boolean(interaction.options.getBoolean('tu_dong_ai'));
  const useLatestChannelImage = Boolean(interaction.options.getBoolean('lay_anh_kenh'));

  return openChangelogStudioInteraction(interaction, {
    autoAi,
    useLatestChannelImage,
    initialChannelId: channelOpt?.id || null,
    bannerAttachment: bannerAttachment || null,
    initialMention: ping ?? undefined,
    clientApi,
  });
}

async function handleNhanhSubcommand(interaction, clientApi) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const rawCluster = sanitizeDiscordText(
    interaction.options.getString('cum', true),
    100,
    { trim: true }
  );
  const rawContent = interaction.options.getString('noi_dung', true);
  const autoSplit = interaction.options.getBoolean('tach_dong');
  const rawVersion = interaction.options.getString('phien_ban');
  const rawCategory = interaction.options.getString('phan_loai') || 'FEATURE';
  const rawTitle = interaction.options.getString('tieu_de');

  const content = formatQuickChangelogContent(rawContent, autoSplit !== false);
  if (!rawCluster || !content) {
    return interaction.editReply({
      content: '❌ Vui lòng nhập đầy đủ tên **Cụm** và **Nội dung cập nhật** hợp lệ.',
    });
  }

  const version = sanitizeDiscordText(rawVersion || todayVersionTag(), 40, { trim: true }) || todayVersionTag();
  const firstLineSnippet = sanitizeDiscordText(
    content.split('\n')[0].replace(/^[-*•]\s+/, ''),
    65,
    { trim: true }
  );
  const defaultTitle = `[${rawCluster}] ${firstLineSnippet || `Cập nhật ${version}`}`;
  const title = sanitizeDiscordText(
    rawTitle
      ? (rawTitle.includes(`[${rawCluster}]`) ? rawTitle : `[${rawCluster}] ${rawTitle}`)
      : defaultTitle,
    120,
    { trim: true }
  );

  const actorHeaders = buildBotActorHeaders(interaction.user);
  const response = await clientApi.post(
    '/api/changelogs/bot/record',
    {
      cluster: rawCluster,
      version,
      title,
      rawNotes: content,
      content,
      category: rawCategory,
      tags: [`Cụm: ${rawCluster}`],
    },
    { headers: actorHeaders }
  );

  const payload = response.data || {};
  const saved = payload.data || payload;
  const isAppended =
    Boolean(payload.patched) || payload.mode === 'appended' || payload.action === 'updated';
  const actionLabel = isAppended
    ? 'đã được **gộp vào bản nháp cùng cụm & phiên bản**'
    : 'đã được **lưu mới thành bản nháp**';
  const meta = CHANGELOG_CATEGORY_META[rawCategory] || CHANGELOG_CATEGORY_META.FEATURE;

  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle('✅ Ghi nhận nhanh Changelog thành công!')
    .setDescription(
      `Bản tin của cụm **${rawCluster}** ${actionLabel}.\n\n` +
        `**${meta.emoji} [${version}] ${sanitizeDiscordText(saved?.title || title, 100)}**\n` +
        `${sanitizeDiscordText(normalizeDiscordEmbedMarkdown(saved?.content || content), 1200)}`
    )
    .setFooter({ text: 'Bấm Mở Broadcast Studio bên dưới để kiểm tra, chạy AI hoặc phát thông báo' });

  return interaction.editReply({
    embeds: [embed],
    components: [buildChangelogSavedActionRow()],
  });
}

async function handleSuaSubcommand(interaction, clientApi) {
  const changelogId = sanitizeDiscordText(
    interaction.options.getString('ma_ban_tin', true),
    80,
    { trim: true }
  );

  if (!changelogId) {
    return safeEphemeralError(interaction, '❌ Vui lòng chọn một bản tin hợp lệ từ danh sách gợi ý.');
  }

  return openEditChangelogStudioInteraction(interaction, changelogId, { clientApi });
}

async function handleLichSuSubcommand(interaction, clientApi) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const statusFilter = interaction.options.getString('trang_thai') || 'ALL';
  const normalizedStatus = ['ALL', 'PUBLISHED', 'DRAFT', 'SCHEDULED', 'ARCHIVED'].includes(
    String(statusFilter || '').toUpperCase()
  )
    ? String(statusFilter).toUpperCase()
    : 'ALL';
  const actorHeaders = buildBotActorHeaders(interaction.user);
  const qs =
    normalizedStatus === 'ALL'
      ? 'page=1&limit=8'
      : `status=${encodeURIComponent(normalizedStatus)}&page=1&limit=8`;

  const response = await clientApi.get(`/api/changelogs?${qs}`, {
    timeout: 10_000,
    headers: actorHeaders,
  });

  const body = response.data || {};
  const items = Array.isArray(body.data) ? body.data : Array.isArray(body.items) ? body.items : [];
  const pagination = body.pagination || {
    page: 1,
    limit: 8,
    total: items.length,
    totalPages: 1,
  };

  const presentation = buildChangelogHistoryPresentation({
    items,
    pagination,
    statusFilter: normalizedStatus,
  });

  return interaction.editReply(presentation);
}

async function handleLichNhacSubcommand(interaction, clientApi) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const toggle = interaction.options.getBoolean('bat_tat');
  const intervalDays = interaction.options.getInteger('chu_ky_ngay');
  const triggerNow = Boolean(interaction.options.getBoolean('gui_ngay'));
  const addAdminUser = interaction.options.getUser?.('them_admin') || null;
  const removeAdminUser = interaction.options.getUser?.('go_admin') || null;
  const actorHeaders = buildBotActorHeaders(interaction.user);

  let scheduleData = null;
  let adminNotice = '';

  const hasSubAdminChange = Boolean(addAdminUser || removeAdminUser);
  if (toggle !== null || intervalDays !== null || hasSubAdminChange) {
    const patchBody = {};
    if (toggle !== null) patchBody.enabled = toggle;
    if (intervalDays !== null) patchBody.intervalDays = intervalDays;

    if (hasSubAdminChange) {
      const currentRes = await clientApi.get('/api/changelogs/schedule/config', {
        headers: actorHeaders,
      });
      const currentSchedule = currentRes.data?.data || currentRes.data || {};
      const existingIds = String(currentSchedule.channelId || '')
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{15,22}$/.test(s));
      const idSet = new Set(existingIds);

      if (addAdminUser) {
        if (addAdminUser.bot) {
          adminNotice += `\n⚠️ Không thể thêm tài khoản Bot (<@${addAdminUser.id}>) làm Sub-Admin.`;
        } else if (/^\d{15,22}$/.test(String(addAdminUser.id || ''))) {
          idSet.add(String(addAdminUser.id));
          adminNotice += `\n➕ Đã thêm <@${addAdminUser.id}> vào danh sách **Sub-Admin Changelog** (nhận DM nhắc & dùng được \`/changelog\`).`;
        }
      }
      if (removeAdminUser && /^\d{15,22}$/.test(String(removeAdminUser.id || ''))) {
        const had = idSet.delete(String(removeAdminUser.id));
        adminNotice += had
          ? `\n➖ Đã gỡ <@${removeAdminUser.id}> khỏi danh sách **Sub-Admin bổ sung**.`
          : `\nℹ️ <@${removeAdminUser.id}> không nằm trong danh sách ID bổ sung (có thể họ đang có quyền Admin mặc định trên Server).`;
      }
      patchBody.channelId = [...idSet].join(',');
    }

    const updateRes = await clientApi.put('/api/changelogs/schedule/config', patchBody, {
      headers: actorHeaders,
    });
    scheduleData = updateRes.data?.data || updateRes.data;
    if (hasSubAdminChange) {
      invalidateAdminDmCache();
    }
  } else {
    const getRes = await clientApi.get('/api/changelogs/schedule/config', {
      headers: actorHeaders,
    });
    scheduleData = getRes.data?.data || getRes.data;
  }

  let extraNotice = adminNotice;
  if (triggerNow) {
    const remindRes = await clientApi.post(
      '/api/changelogs/schedule/remind-now',
      {},
      { headers: actorHeaders }
    );
    const remindBody = remindRes.data || {};
    const remindStats = remindBody.dmSummary || remindBody.data?.dmSummary || remindBody.data || remindBody;
    const sentCount = remindStats.sentCount ?? remindStats.sent ?? 0;
    const totalCount =
      remindStats.totalTargets ?? remindStats.totalAdmins ?? remindStats.total ?? sentCount;
    extraNotice += `\n\n📣 **Đã kích hoạt nhắc ngay:** gửi thành công **${sentCount}/${totalCount}** DM cho Admin.`;
    if (!scheduleData && remindBody.data) {
      scheduleData = remindBody.data;
    }
  }

  const presentation = buildScheduleConfigPresentation(scheduleData);
  if (extraNotice && presentation.content !== undefined) {
    presentation.content = sanitizeDiscordText(`${presentation.content}${extraNotice}`, 1950);
  } else if (extraNotice && Array.isArray(presentation.embeds) && presentation.embeds[0]) {
    const firstEmbed = EmbedBuilder.from(presentation.embeds[0]);
    const prevDesc = firstEmbed.data?.description || '';
    firstEmbed.setDescription(sanitizeDiscordText(`${prevDesc}${extraNotice}`, 3900));
    presentation.embeds[0] = firstEmbed;
  }

  return interaction.editReply(presentation);
}

async function handleNhapSubcommand(interaction, clientApi) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const actorHeaders = buildBotActorHeaders(interaction.user);
  const response = await clientApi.get('/api/changelogs?status=DRAFT&limit=25', {
    timeout: 10_000,
    headers: actorHeaders,
  });

  const body = response.data || {};
  const drafts = Array.isArray(body.data) ? body.data : Array.isArray(body.items) ? body.items : [];
  const embed = buildDraftListEmbed(drafts);

  return interaction.editReply({
    embeds: [embed],
    components: [buildChangelogSavedActionRow()],
  });
}

async function handleNhacAdminSubcommand(interaction, clientApi) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const targetUser = interaction.options.getUser('admin');
  const actorHeaders = buildBotActorHeaders(interaction.user);
  const payload = targetUser ? { adminIds: [targetUser.id], targetUserId: targetUser.id } : {};

  const response = await clientApi.post('/api/changelogs/schedule/remind-now', payload, {
    headers: actorHeaders,
  });

  const body = response.data || {};
  const result = body.dmSummary || body.data?.dmSummary || body.data || body;
  const sent = result.sentCount ?? result.sent ?? 0;
  const failed = result.failedCount ?? result.failed ?? 0;
  const total = result.totalTargets ?? result.totalAdmins ?? result.total ?? sent + failed;

  const targetDesc = targetUser
    ? `Admin <@${targetUser.id}>`
    : `**${total} Admin** được cấu hình`;

  const embed = new EmbedBuilder()
    .setColor(sent > 0 ? 0x57f287 : 0xfee75c)
    .setTitle('📬 Kết quả gửi DM nhắc Changelog')
    .setDescription(
      `Đã thực hiện gửi DM nhắc tới ${targetDesc}:\n` +
        `• ✅ Gửi thành công: **${sent}/${total}** DM\n` +
        `• ⚠️ Thất bại / Chặn DM: **${failed}**`
    )
    .setTimestamp();

  return interaction.editReply({ embeds: [embed] });
}

async function handleThongKeSubcommand(interaction, clientApi) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const actorHeaders = buildBotActorHeaders(interaction.user);
  const response = await clientApi.get('/api/changelogs/stats', {
    timeout: 15_000,
    headers: actorHeaders,
  });

  const statsData = response.data?.data || response.data || {};
  return interaction.editReply(buildChangelogStatsPresentation(statsData));
}

async function handleBannerSubcommand(interaction) {
  await interaction.deferReply(buildDeferOptions(interaction));

  const title = sanitizeDiscordText(interaction.options.getString('tieu_de', true), 120, { trim: true });
  const rawCluster = sanitizeDiscordText(interaction.options.getString('cum') || '', 60, { trim: true });
  const version =
    sanitizeDiscordText(interaction.options.getString('phien_ban') || todayVersionTag(), 40, { trim: true }) ||
    todayVersionTag();
  const category = interaction.options.getString('phan_loai') || 'FEATURE';
  const theme = interaction.options.getString('chu_de_mau') || 'amber';
  const rawDesc = sanitizeDiscordText(interaction.options.getString('mo_ta') || '', 400, { trim: true });
  const imageStyle = interaction.options.getString('kieu_anh') || 'banner';

  const clusters = rawCluster
    ? rawCluster
        .split(/[,&|]+/)
        .map((s) => sanitizeDiscordText(s, 35, { trim: true }))
        .filter(Boolean)
    : ['Toàn Hệ Thống'];

  const highlights = rawDesc
    ? rawDesc.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean)
    : [];

  const authorName =
    interaction.member?.displayName ||
    interaction.user?.displayName ||
    interaction.user?.globalName ||
    interaction.user?.username ||
    '';

  const rendered =
    imageStyle === 'summary_card'
      ? await renderAiSummaryCardPng({
          title,
          channelTag: version,
          subtitle: `Cụm: ${clusters.join(', ')}`,
          summary: highlights[0] || `Tổng hợp cập nhật ${version} cho ${clusters.join(', ')}.`,
          keyPoints: highlights.length ? highlights : [`Áp dụng cho cụm: ${clusters.join(', ')}`],
          recommendation: `Phát hành qua Broadcast Changelog Studio (${version}).`,
          metrics: [
            { label: 'CỤM', value: String(clusters.length).padStart(2, '0') },
            { label: 'MỤC', value: String(Math.max(1, highlights.length)).padStart(2, '0') },
          ],
          statusLabel: category,
          modelUsed: authorName || 'Changelog Studio',
          theme,
        })
      : await renderChangelogBannerPng({
          version,
          title,
          subtitle: highlights[0] || '',
          highlights,
          clusters,
          category,
          authorName,
          theme,
        });

  const file = new AttachmentBuilder(rendered.buffer, { name: rendered.fileName });
  const meta = CHANGELOG_CATEGORY_META[category] || CHANGELOG_CATEGORY_META.FEATURE;
  const embedHex = String(rendered.theme?.embedColor || '#F59E0B').replace(/^#/, '');
  const embedColor = /^[0-9a-f]{6}$/i.test(embedHex) ? Number.parseInt(embedHex, 16) : meta.color;

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle(
      imageStyle === 'summary_card'
        ? `✨ Thẻ AI Summary ${rendered.width}×${rendered.height} — [${version}]`
        : `🎨 Banner PNG ${rendered.width}×${rendered.height} — [${version}]`,
    )
    .setDescription(
      [
        `• **Tiêu đề:** **${sanitizeDiscordText(title, 120)}**`,
        `• **Cụm:** \`${clusters.join(', ')}\` • **Loại:** ${meta.emoji} \`${category}\``,
        `• **Theme màu:** \`${rendered.theme?.name || rendered.theme?.key || theme}\``,
        '👉 Bạn có thể chuột phải **Lưu ảnh** hoặc dùng nút **🎨 Tự Tạo Banner** trực tiếp trong `/changelog studio`!',
      ].join('\n'),
    )
    .setImage(`attachment://${rendered.fileName}`)
    .setTimestamp();

  return interaction.editReply({
    embeds: [embed],
    files: [file],
  });
}

export async function execute(interaction, { clientApi = apiClient } = {}) {
  try {
    const auth = await verifyChangelogAdmin(interaction, { clientApi });
    const isAllowed = typeof auth === 'boolean' ? auth : Boolean(auth?.ok ?? auth?.allowed);
    if (!isAllowed) {
      return safeEphemeralError(
        interaction,
        auth?.error || auth?.reason || auth?.message || '⛔ Bạn không có quyền sử dụng lệnh `/changelog`.'
      );
    }

    const subcommand = interaction.options.getSubcommand();
    switch (subcommand) {
      case 'ghi':
        return await handleGhiSubcommand(interaction);
      case 'studio':
        return await handleStudioSubcommand(interaction, clientApi);
      case 'nhanh':
        return await handleNhanhSubcommand(interaction, clientApi);
      case 'sua':
        return await handleSuaSubcommand(interaction, clientApi);
      case 'lich-su':
        return await handleLichSuSubcommand(interaction, clientApi);
      case 'lich-nhac':
        return await handleLichNhacSubcommand(interaction, clientApi);
      case 'nhap':
        return await handleNhapSubcommand(interaction, clientApi);
      case 'nhac-admin':
        return await handleNhacAdminSubcommand(interaction, clientApi);
      case 'thong-ke':
        return await handleThongKeSubcommand(interaction, clientApi);
      case 'banner':
        return await handleBannerSubcommand(interaction);
      default:
        return safeEphemeralError(interaction, `❌ Subcommand \`${subcommand}\` chưa được hỗ trợ.`);
    }
  } catch (err) {
    logger?.error?.(`[ChangelogCommand] Lỗi thực thi /changelog: ${err.message}`, {
      stack: err.stack,
    });
    const apiMessage = err?.response?.data?.message || err?.response?.data?.error || err.message;
    return safeEphemeralError(interaction, `❌ Không thể xử lý lệnh \`/changelog\`: ${apiMessage}`);
  }
}

export default {
  data,
  autocomplete,
  execute,
};
