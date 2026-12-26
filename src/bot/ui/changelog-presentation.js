import {
  AttachmentBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import {
  CHANGELOG_IMAGE_SOURCE_CHANNEL_ID,
  MAX_CHANGELOG_IMAGES,
  extractBannerFromChangelog,
  extractClusterLabels,
  extractScheduleMetaFromChangelog,
  formatChangelogMentionDisplay,
  isChangelogPinned,
  sanitizeDiscordText,
} from '../services/changelogStudioService.js';
import { normalizeDiscordEmbedMarkdown } from '../../lib/discord.js';

export const CHANGELOG_CATEGORY_META = Object.freeze({
  FEATURE: { label: 'Tính năng mới', emoji: '✨', color: 0x0A84FF },
  IMPROVEMENT: { label: 'Cải tiến & Tối ưu', emoji: '⚡', color: 0x30D158 },
  BUGFIX: { label: 'Sửa lỗi & Vá hệ thống', emoji: '🐛', color: 0xFF9F0A },
  SECURITY: { label: 'Bảo mật & Chống gian lận', emoji: '🛡️', color: 0xEF4444 },
  BALANCE: { label: 'Cân bằng & Gameplay', emoji: '⚖️', color: 0x8B5CF6 },
  EVENT: { label: 'Sự kiện & Giải đấu', emoji: '🎉', color: 0xEC4899 },
  GENERAL: { label: 'Cập nhật chung', emoji: '📢', color: 0x5865F2 },
});

const STATUS_META = Object.freeze({
  PUBLISHED: { label: 'Đã phát sóng', badge: '✅ PUBLISHED', emoji: '✅' },
  DRAFT: { label: 'Bản nháp', badge: '📝 DRAFT', emoji: '📝' },
  SCHEDULED: { label: 'Đã hẹn giờ', badge: '⏰ SCHEDULED', emoji: '⏰' },
  ARCHIVED: { label: 'Đã lưu trữ', badge: '📦 ARCHIVED', emoji: '📦' },
});

function truncateText(value, maxLen) {
  return sanitizeDiscordText(value, maxLen, { trim: true });
}

function parseColorHex(color, fallback = 0x0A84FF) {
  if (typeof color === 'number' && Number.isFinite(color)) return color;
  const cleaned = String(color || '').replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return Number.parseInt(cleaned, 16);
  }
  return fallback;
}

function embedCharacterCount(embed) {
  const json = typeof embed?.toJSON === 'function' ? embed.toJSON() : embed || {};
  let total = 0;
  total += String(json.title || '').length;
  total += String(json.description || '').length;
  total += String(json.footer?.text || '').length;
  total += String(json.author?.name || '').length;
  for (const field of json.fields || []) {
    total += String(field.name || '').length + String(field.value || '').length;
  }
  return total;
}

function formatDiscordTimestamp(value, fallback = 'Chưa có') {
  if (!value) return fallback;
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return fallback;
  const sec = Math.floor(ms / 1000);
  return `<t:${sec}:f> (<t:${sec}:R>)`;
}

/**
 * Hàng nút hành động ngay dưới thông báo đã lưu bản nháp Changelog
 */
export function buildChangelogSavedActionRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('changelog_studio_open')
      .setLabel('🎛️ Mở Broadcast Studio')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('changelog_studio_open_ai')
      .setLabel('✨ AI Summary & Xem trước')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('changelog_open_modal:FEATURE')
      .setLabel('📝 Ghi thêm Cụm khác')
      .setStyle(ButtonStyle.Secondary),
  );
}

/**
 * Xây dựng Embed nhắc nhở định kỳ 3 ngày cho Admin ghi nhận Changelog / Update
 */
export function buildChangelogReminderPresentation(schedule = {}) {
  const rawDays = Number(schedule.intervalDays);
  const intervalDays = !rawDays || rawDays === 10 ? 3 : Math.max(1, rawDays);

  const embed = new EmbedBuilder()
    .setColor(0x0A84FF)
    .setTitle(`🗓️ THU THẬP CHANGELOG & UPDATE THEO CỤM (${intervalDays} NGÀY)`)
    .setDescription(
      [
        'Xin chào **Quản trị viên (Admin)**! Hệ thống gửi tin nhắn riêng (DM) này để bạn ghi nhận nhanh các cập nhật mới của cụm mình phụ trách.',
        '',
        '### 📌 Quy trình cập nhật & phát sóng trực tiếp trên Discord:',
        '1️⃣ Nhấn **📝 Ghi Nhận Changelog / Update** bên dưới để điền **Tên Cụm**, **Phiên bản**, **Tiêu đề** và **Chi tiết thay đổi** — Bot tự lưu bản nháp vào Database.',
        '2️⃣ Nhấn **🎛️ Mở Broadcast Studio** ngay bên dưới (hoặc dùng `/changelog studio` trong Server) để xem và chọn các bản nháp theo từng Cụm.',
        '3️⃣ Bấm **✨ AI Summary** (hoặc gom theo Cụm), gắn **🖼️ Ảnh Banner & Ping**, gửi thử DM kiểm tra rồi nhấn **📢 Phát Thông Báo** lên kênh!',
      ].join('\n'),
    )
    .addFields({
      name: '⏱️ Hình thức nhắc',
      value: `Gửi **Discord DM** riêng cho từng Admin (${intervalDays} ngày/lần)`,
      inline: false,
    })
    .setFooter({ text: 'Hệ thống Quản lý Changelog & Broadcast theo Cụm • Thao tác 100% trong Discord' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('changelog_open_modal:FEATURE')
      .setLabel('📝 Ghi Nhận Changelog / Update')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('changelog_studio_open')
      .setLabel('🎛️ Mở Broadcast Studio')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

/**
 * Dựng toàn bộ giao diện Discord Broadcast Changelog Studio (2 Embeds + tối đa 4 ActionRows)
 */
export function buildStudioPresentation(session, { channels = [], editorName = 'Admin' } = {}) {
  const isEditPublished = session?.mode === 'edit_published';
  const drafts = Array.isArray(session?.drafts) ? session.drafts : [];
  const selectedIds = new Set((session?.selectedIds || []).map((id) => String(id)));
  const selectedDrafts = drafts.filter((d) => selectedIds.has(String(d.id)));

  const clusterSet = new Set();
  for (const draft of selectedDrafts) {
    const labels = extractClusterLabels(draft);
    if (labels.length) labels.forEach((l) => clusterSet.add(sanitizeDiscordText(l, 40)));
    else clusterSet.add('Toàn Server');
  }
  const clusterSummary = isEditPublished
    ? 'Đang sửa bài đã phát sóng'
    : clusterSet.size
      ? [...clusterSet].join(', ')
      : 'Chưa có cụm nào được chọn';

  const extraCount = Array.isArray(session?.extraImageFiles) ? session.extraImageFiles.length : 0;
  const totalAttachedImages = (session?.imageFile ? 1 : 0) + extraCount;
  const bannerStatus = session?.bannerAutoGenerated && session?.bannerThemeName
    ? `✅ Tự tạo (${truncateText(session.bannerThemeName, 36)})`
    : session?.bannerFileName
      ? extraCount > 0
        ? `✅ ${totalAttachedImages}/${MAX_CHANGELOG_IMAGES} ảnh đính kèm (\`${truncateText(session.bannerFileName, 24)}\` +${extraCount})`
        : `✅ Ảnh tải lên: \`${truncateText(session.bannerFileName, 45)}\``
      : session?.bannerUrl
        ? '✅ URL ảnh Banner đã gắn'
        : 'Chưa đính kèm';

  const channelDisplay = session?.discordChannelId
    ? `<#${session.discordChannelId}> (\`${session.discordChannelId}\`)`
    : '⚠️ Chưa chọn kênh phát';

  const threadStatus = isEditPublished
    ? 'Không áp dụng khi sửa bài'
    : session?.createThread
      ? '🟢 Tự mở Thread thảo luận'
      : '⚪ Tắt';

  const pinStatus = session?.pinMessage ? '📌 Ghim bài sau đăng' : '⚪ Không ghim';

  const editModeText = isEditPublished
    ? `🛠️ Live Edit bài \`${truncateText(session?.targetChangelogId || '', 30)}\` (không spam ping lại)`
    : session?.aiSynthesized
      ? `✨ AI Summary (${truncateText(session?.modelUsed || 'AI', 40)})`
      : '🗂️ Gom tự động theo Cụm';

  const hasContent = Boolean(sanitizeDiscordText(session?.content || '', 0, { trim: true }));

  const controlEmbed = new EmbedBuilder()
    .setColor(isEditPublished ? 0xF59E0B : 0x1E293B)
    .setTitle(
      isEditPublished
        ? '🛠️ CHỈNH SỬA BẢN TIN ĐÃ PHÁT SÓNG (LIVE EDIT)'
        : '🎛️ BROADCAST CHANGELOG STUDIO (DISCORD)',
    )
    .setDescription(
      isEditPublished
        ? 'Chế độ **Chỉnh sửa trực tiếp**: Dùng **✨ AI Summary**, **✏️ Sửa Nội Dung** hoặc **🖼️ Banner & Ping**, kiểm tra trước qua **🧪 Gửi thử DM**, sau đó bấm **💾 Cập Nhật Bài Đã Đăng** để sửa ngay tin nhắn cũ trên Discord.'
        : drafts.length === 0 && !hasContent
          ? 'Hiện chưa có bản nháp `DRAFT` nào trong Database. Hãy nhấn **📝 Ghi thêm Cụm** để tạo bản nháp mới hoặc **✏️ Sửa Nội Dung** để soạn trực tiếp.'
          : 'Chọn các bản nháp cụm muốn gộp, chọn kênh Discord phát sóng, tinh chỉnh bằng **✨ AI Summary** / **✏️ Sửa Nội Dung**, xem trước bản tin bên dưới và nhấn **📢 Phát Thông Báo**.',
    )
    .addFields(
      {
        name: isEditPublished ? '📌 Bản tin mục tiêu' : '📦 Nháp đang chọn',
        value: isEditPublished
          ? `ID: \`${truncateText(session?.targetChangelogId || '-', 32)}\`\nChế độ: **Sửa tại chỗ**`
          : `**${selectedDrafts.length}/${drafts.length}** bản nháp\nCụm: \`${truncateText(clusterSummary, 160)}\``,
        inline: true,
      },
      {
        name: '📣 Kênh phát mục tiêu',
        value: channelDisplay,
        inline: true,
      },
      {
        name: '🔔 Ping, Banner & ghim',
        value: [
          `Ping: ${formatChangelogMentionDisplay(session?.mentionText)}`,
          `Banner: ${bannerStatus}`,
          `Thread: ${threadStatus}`,
          `Ghim: ${pinStatus}`,
        ].join('\n'),
        inline: true,
      },
      {
        name: '🪄 Trạng thái biên tập',
        value: editModeText,
        inline: false,
      },
    )
    .setFooter({ text: `Phiên Studio #${truncateText(session?.id || 'live', 16)} • Thao tác 100% trên Discord` });

  // Tính giới hạn ký tự an toàn để tổng cả 2 embed luôn < 5200 ký tự
  const controlChars = embedCharacterCount(controlEmbed);

  const previewVersion = truncateText(session?.version || 'v1.0.0', 40) || 'v1.0.0';
  const previewTitle = truncateText(session?.title || 'Chưa có tiêu đề bản cập nhật', 180) || 'Chưa có tiêu đề';
  const categoryKey = CHANGELOG_CATEGORY_META[session?.category] ? session.category : 'FEATURE';
  const catMeta = CHANGELOG_CATEGORY_META[categoryKey];
  const embedColor = parseColorHex(session?.color, catMeta.color);

  const summaryText = truncateText(session?.summary || '', 400);
  const summaryPrefix = summaryText ? `> 💡 **Tóm tắt:** *${summaryText}*\n\n` : '';
  const rawBody =
    normalizeDiscordEmbedMarkdown(sanitizeDiscordText(session?.content || '', 0, { trim: true })) ||
    '*Chưa có nội dung bản cập nhật. Hãy chọn bản nháp hoặc bấm **✏️ Sửa Nội Dung**.*';

  const fixedPreviewOverhead =
    `👁️ [XEM TRƯỚC] 🚀 [${previewVersion}] ${previewTitle}`.length +
    summaryPrefix.length +
    200;
  const maxBodyLen = Math.min(2800, Math.max(400, 4800 - controlChars - fixedPreviewOverhead));
  const safeTruncatedBody =
    rawBody.length > maxBodyLen
      ? `${truncateText(rawBody, maxBodyLen - 50)}\n\n*(… còn ${rawBody.length - (maxBodyLen - 50)} ký tự, sẽ gửi đầy đủ khi Broadcast)*`
      : rawBody;

  const previewEmbed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle(truncateText(`👁️ [XEM TRƯỚC] 🚀 [${previewVersion}] ${previewTitle}`, 250))
    .setDescription(truncateText(`${summaryPrefix}${safeTruncatedBody}`, 3900))
    .addFields(
      { name: '🏷️ Phiên bản', value: `\`${previewVersion}\``, inline: true },
      { name: '📂 Phân loại', value: `${catMeta.emoji} ${catMeta.label}`, inline: true },
      { name: '👤 Biên tập', value: truncateText(editorName || 'Admin', 80) || 'Admin', inline: true },
    )
    .setFooter({ text: `Xem trước bản tin Broadcast • ${previewVersion} • Tự động tách 2 Embed nếu >3800 ký tự` })
    .setTimestamp();

  const files = [];
  const previewImg = String(session?.bannerPreviewUrl || session?.bannerUrl || '').trim();
  const dataUriMatch = String(session?.imageFile || '').trim().match(/^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/i);
  if (/^https?:\/\/\S+$/i.test(previewImg)) {
    previewEmbed.setImage(previewImg);
  } else if (dataUriMatch) {
    const ext = dataUriMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : dataUriMatch[1].toLowerCase();
    const attachmentName = `studio_banner_preview.${ext}`;
    files.push(new AttachmentBuilder(Buffer.from(dataUriMatch[2], 'base64'), { name: attachmentName }));
    previewEmbed.setImage(`attachment://${attachmentName}`);
  }

  const rows = [];

  // Hàng 1: Chọn bản nháp cụm muốn gộp (KHÔNG set default:true nhiều option vì Discord API type 3 chỉ hỗ trợ 1 default)
  if (!isEditPublished && drafts.length > 0) {
    const visibleDrafts = [];
    const seenDraftIds = new Set();
    for (const d of drafts) {
      const id = String(d?.id || '').trim();
      if (!id || seenDraftIds.has(id)) continue;
      seenDraftIds.add(id);
      visibleDrafts.push(d);
      if (visibleDrafts.length >= 25) break;
    }

    if (visibleDrafts.length > 0) {
      const selectedVisibleCount = visibleDrafts.filter((d) => selectedIds.has(String(d.id))).length;
      const draftMenu = new StringSelectMenuBuilder()
        .setCustomId(`changelog_studio_drafts:${session.id}`)
        .setPlaceholder(
          truncateText(
            `📦 Đang gộp ${selectedVisibleCount}/${visibleDrafts.length} bản nháp Cụm (bấm để chọn lại)...`,
            150,
          ),
        )
        .setMinValues(1)
        .setMaxValues(visibleDrafts.length);

      const draftOptions = visibleDrafts.map((d) => {
        const id = String(d.id);
        const isPicked = selectedIds.has(id);
        const clusters = extractClusterLabels(d);
        const clusterTag = clusters.length ? `[${clusters.map((c) => truncateText(c, 25)).join(', ')}] ` : '';
        const prefixIcon = isPicked ? '✅ ' : '⬜ ';
        const label =
          truncateText(`${prefixIcon}${clusterTag}${d.version || ''} — ${d.title || 'Bản nháp'}`, 100) ||
          `${prefixIcon}Nháp ${id}`;
        const desc = truncateText(`${d.category || 'FEATURE'} • Tác giả: ${d.authorName || 'Admin'}`, 100);
        const opt = new StringSelectMenuOptionBuilder().setLabel(label).setValue(id);
        if (desc) opt.setDescription(desc);
        return opt;
      });

      draftMenu.addOptions(draftOptions);
      rows.push(new ActionRowBuilder().addComponents(draftMenu));
    }
  }

  // Hàng 2: Chọn kênh phát Discord (chỉ tối đa 1 option có default:true)
  if (Array.isArray(channels) && channels.length > 0) {
    const visibleChannels = [];
    const seenChIds = new Set();
    for (const ch of channels) {
      const cid = String(ch?.id || '').trim();
      if (!cid || seenChIds.has(cid)) continue;
      seenChIds.add(cid);
      visibleChannels.push(ch);
      if (visibleChannels.length >= 25) break;
    }

    if (visibleChannels.length > 0) {
      const channelMenu = new StringSelectMenuBuilder()
        .setCustomId(`changelog_studio_channel:${session.id}`)
        .setPlaceholder('📣 Chọn kênh Discord để phát Changelog...');

      let defaultAssigned = false;
      const channelOptions = visibleChannels.map((ch) => {
        const cid = String(ch.id);
        const prefix = ch.isAnnouncement ? '📢' : '💬';
        const label = truncateText(`${prefix} #${ch.name}`, 100) || `#${cid}`;
        const descText = ch.parentName
          ? `Danh mục: ${ch.parentName}${ch.isAnnouncement ? ' (Kênh Thông Báo)' : ''}`
          : ch.isAnnouncement
            ? 'Kênh Thông Báo (Announcement)'
            : `ID: ${cid}`;
        const isMatch = !defaultAssigned && cid === String(session?.discordChannelId || '');
        if (isMatch) defaultAssigned = true;
        const opt = new StringSelectMenuOptionBuilder()
          .setLabel(label)
          .setValue(cid)
          .setDefault(isMatch);
        const truncatedDesc = truncateText(descText, 100);
        if (truncatedDesc) opt.setDescription(truncatedDesc);
        return opt;
      });

      channelMenu.addOptions(channelOptions);
      rows.push(new ActionRowBuilder().addComponents(channelMenu));
    }
  }

  // Hàng 3: Công cụ AI, Sửa nội dung, Media, Thread & Gom cụm
  const canSynthesize = selectedDrafts.length > 0 || hasContent;
  const rowEdit = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_studio_ai:${session.id}`)
      .setLabel('✨ AI Summary')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!canSynthesize),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_edit:${session.id}`)
      .setLabel('✏️ Sửa Nội Dung')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_media:${session.id}`)
      .setLabel('🖼️ Banner & Ping')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_thread:${session.id}`)
      .setLabel(session?.createThread ? '🧵 Thread: Bật' : '🧵 Thread: Tắt')
      .setStyle(session?.createThread ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(isEditPublished),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_regroup:${session.id}`)
      .setLabel('🔄 Gom theo Cụm')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(selectedDrafts.length === 0),
  );
  rows.push(rowEdit);

  // Hàng 4: Phát thông báo / Cập nhật bài, Gửi thử DM, Ghi thêm & Quản lý nháp
  const canPublish = Boolean(String(session?.discordChannelId || '').trim()) && hasContent;
  const rowPublish = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_studio_publish:${session.id}`)
      .setLabel(isEditPublished ? '💾 Cập Nhật Bài Đã Đăng' : '📢 Phát Thông Báo')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!canPublish),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_test_dm:${session.id}`)
      .setLabel('🧪 Gửi thử DM')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!hasContent),
    new ButtonBuilder()
      .setCustomId('changelog_open_modal:FEATURE')
      .setLabel('📝 Ghi thêm Cụm')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_refresh:${session.id}`)
      .setLabel('🔄 Làm mới')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isEditPublished),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_delete:${session.id}`)
      .setLabel('🗑️ Xóa nháp chọn')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(selectedDrafts.length === 0 || isEditPublished),
  );
  rows.push(rowPublish);

  // Hàng 5: Công cụ nâng cao (Tự tạo Banner PNG, Hẹn giờ đăng, Ghim bài, Chọn hết/1 nháp, Xuất Markdown)
  const visibleDraftCount = drafts.slice(0, 25).length;
  const allDraftsSelected = visibleDraftCount > 0 && drafts.slice(0, 25).every((d) => selectedIds.has(String(d.id)));
  const rowPowerTools = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_studio_autobanner:${session.id}`)
      .setLabel('🎨 Tự Tạo Banner')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_schedule:${session.id}`)
      .setLabel('⏰ Hẹn Giờ Đăng')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isEditPublished || !canPublish),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_pin:${session.id}`)
      .setLabel(session?.pinMessage ? '📌 Ghim: Bật' : '📌 Ghim: Tắt')
      .setStyle(session?.pinMessage ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_select_toggle:${session.id}`)
      .setLabel(allDraftsSelected ? '⬜ Chỉ chọn 1 nháp' : '☑️ Chọn hết nháp')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isEditPublished || drafts.length === 0),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_export:${session.id}`)
      .setLabel('📄 Xuất .md')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!hasContent),
  );
  rows.push(rowPowerTools);

  return {
    embeds: [controlEmbed, previewEmbed],
    components: rows,
    ...(files.length > 0 ? { files } : {}),
  };
}

/**
 * Dựng khung chọn ảnh trực tiếp từ kênh kho ảnh Discord (mặc định 1390995261177987086)
 * để gắn vào AI Summary / Broadcast Changelog mà không cần upload link ngoài.
 */
export function buildChannelImagePickerPresentation(
  session,
  images = [],
  { channelId = CHANGELOG_IMAGE_SOURCE_CHANNEL_ID, notice = '' } = {},
) {
  const safeImages = Array.isArray(images) ? images.slice(0, 25) : [];
  const selectedIdSet = new Set(
    (Array.isArray(session?.selectedChannelImageIds) ? session.selectedChannelImageIds : []).map(String),
  );
  const maxSelectable = Math.min(MAX_CHANGELOG_IMAGES, safeImages.length);
  const embed = new EmbedBuilder()
    .setColor(0xF59E0B)
    .setTitle(`🖼️ Chọn Ảnh Banner Từ Kênh Discord (tối đa ${MAX_CHANGELOG_IMAGES} ảnh)`)
    .setDescription(
      [
        notice || null,
        `Nguồn ảnh: <#${channelId}> (\`${channelId}\`)`,
        safeImages.length
          ? `Tìm thấy **${safeImages.length}** ảnh gần nhất (**đang chọn ${selectedIdSet.size}/${MAX_CHANGELOG_IMAGES} ảnh**). Bạn có thể **chọn cùng lúc tối đa ${MAX_CHANGELOG_IMAGES} ảnh** — ảnh đầu tiên làm Banner chính của Embed, các ảnh còn lại đính kèm chung trong bài đăng.`
          : '⚠️ Chưa tìm thấy ảnh hợp lệ (PNG/JPG/WEBP/GIF, ≤5MB) nào trong kênh này. Hãy gửi ảnh vào kênh rồi bấm **🔄 Tải lại ảnh**.',
        '💡 *Mẹo: Trong modal **🖼️ Banner & Ping**, bạn cũng có thể gõ `moi` để lấy nhanh ảnh mới nhất hoặc dán ID / link tin nhắn Discord.*',
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
    .setFooter({ text: `Phiên Studio #${truncateText(session?.id || 'live', 16)} • Chọn tối đa ${MAX_CHANGELOG_IMAGES} ảnh` })
    .setTimestamp();

  const components = [];
  if (safeImages.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`changelog_studio_channel_img:${session.id}`)
      .setPlaceholder(`🖼️ Chọn 1–${maxSelectable} ảnh từ kênh cho AI Summary...`)
      .setMinValues(1)
      .setMaxValues(maxSelectable);

    const options = safeImages.map((img, idx) => {
      const dateStr = img.createdTimestamp
        ? new Date(img.createdTimestamp).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
        : '';
      const isPicked = selectedIdSet.has(String(img.id));
      const prefix = isPicked ? '✅ ' : idx === 0 ? '🆕 ' : '';
      const labelBase = img.caption
        ? `${prefix}${img.caption}`
        : `${prefix}${img.fileName}`;
      const sizeKb = img.size ? `${Math.max(1, Math.round(img.size / 1024))}KB` : '';
      const desc = [img.fileName, sizeKb, img.authorName, dateStr].filter(Boolean).join(' • ');
      const opt = new StringSelectMenuOptionBuilder()
        .setLabel(truncateText(labelBase, 100) || `Ảnh #${idx + 1}`)
        .setValue(String(img.id));
      if (desc) opt.setDescription(truncateText(desc, 100));
      return opt;
    });

    select.addOptions(options);
    components.push(new ActionRowBuilder().addComponents(select));
  }

  const actionsRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_studio_channel_img_refresh:${session.id}`)
      .setLabel('🔄 Tải lại ảnh kênh')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_channel_img_latest:${session.id}`)
      .setLabel('🆕 Dùng ảnh mới nhất')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(safeImages.length === 0),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_channel_img_ai:${session.id}`)
      .setLabel('🎨 Dùng lại Banner AI')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`changelog_studio_channel_img_clear:${session.id}`)
      .setLabel('🗑️ Xóa ảnh')
      .setStyle(ButtonStyle.Danger),
  );
  components.push(actionsRow);

  return { embeds: [embed], components };
}

/**
 * Giao diện kết quả sau khi Phát Thông Báo (Broadcast) hoặc Cập Nhật Trực Tiếp thành công lên Discord
 */
export function buildStudioPublishedPresentation({
  record,
  discordChannelId,
  discordMessageId,
  guildId,
  archivedCount = 0,
  bannerUrl = '',
  mentionText = '',
  updatedInPlace = false,
  crossposted = false,
  threadCreated = false,
  pinned = false,
} = {}) {
  const version = truncateText(record?.version || 'v1.0.0', 40) || 'v1.0.0';
  const title = truncateText(record?.title || 'Bản cập nhật hệ thống', 180) || 'Bản cập nhật hệ thống';

  const embed = new EmbedBuilder()
    .setColor(0x30D158)
    .setTitle(
      updatedInPlace
        ? '✅ ĐÃ CẬP NHẬT TRỰC TIẾP BÀI CHANGELOG TRÊN DISCORD!'
        : '✅ ĐÃ PHÁT THÔNG BÁO CHANGELOG LÊN DISCORD!',
    )
    .setDescription(
      [
        updatedInPlace
          ? `Bản tin **[${version}] ${title}** đã được cập nhật ngay tại tin nhắn cũ trên Discord (không tạo tin nhắn mới, không ping lặp).`
          : `Bản tin **[${version}] ${title}** đã được phát sóng công khai kèm reaction 👍 / 👎 để người chơi đánh giá.`,
        '',
        `• **Kênh phát sóng:** <#${discordChannelId}>`,
        !updatedInPlace && mentionText
          ? `• **🔔 Tag người chơi:** ${formatChangelogMentionDisplay(mentionText)}`
          : null,
        archivedCount > 0 || !updatedInPlace
          ? `• **Số bản nháp đã gộp & lưu trữ (ARCHIVED):** \`${archivedCount}\``
          : null,
        bannerUrl ? '• **Ảnh Banner:** ✅ Đã đính kèm vào bài viết' : null,
        pinned ? '• **📌 Ghim tin nhắn:** ✅ Đã ghim lên đầu kênh phát sóng' : null,
        crossposted ? '• **📣 Auto-Crosspost:** ✅ Đã xuất bản sang các máy chủ theo dõi' : null,
        threadCreated ? '• **🧵 Chủ đề thảo luận:** ✅ Đã tạo tự động dưới bài đăng' : null,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .setFooter({ text: 'Broadcast Changelog Studio • Dữ liệu đã lưu vào Database & Nhật ký Audit' })
    .setTimestamp();

  const row = new ActionRowBuilder();
  if (guildId && discordChannelId && discordMessageId) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel('🔗 Xem bài đăng trên Discord')
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/channels/${guildId}/${discordChannelId}/${discordMessageId}`),
    );
  }
  if (record?.id) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`changelog_history_edit:${record.id}`)
        .setLabel('🛠️ Sửa lại bài vừa đăng')
        .setStyle(ButtonStyle.Secondary),
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId('changelog_studio_open')
      .setLabel('🎛️ Mở phiên Studio mới')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('changelog_open_modal:FEATURE')
      .setLabel('📝 Ghi bản nháp mới')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

function splitTestDmDescription(fullDescription, maxFirstLen = 3500, maxTotalLen = 5000) {
  const text = sanitizeDiscordText(fullDescription, 0, { trim: true });
  if (text.length <= 3800) {
    return [text];
  }

  const clamped = sanitizeDiscordText(text, maxTotalLen, { trim: true });
  const searchSlice = clamped.slice(0, maxFirstLen);
  let splitAt = searchSlice.lastIndexOf('\n### ');
  if (splitAt < 800) splitAt = searchSlice.lastIndexOf('\n');
  if (splitAt < 800) splitAt = maxFirstLen;

  const part1 = sanitizeDiscordText(clamped.slice(0, splitAt), maxFirstLen);
  const part2 = sanitizeDiscordText(clamped.slice(splitAt), maxTotalLen - part1.length);
  return part2 ? [part1, part2] : [part1];
}

/**
 * Tạo payload bản xem thử giống hệt khi Broadcast lên kênh để gửi riêng vào DM của Admin (không ping thật).
 */
export function buildChangelogTestDmPayload(session, { editorName = 'Admin' } = {}) {
  const version = truncateText(session?.version || 'v1.0.0', 40) || 'v1.0.0';
  const title = truncateText(session?.title || 'Bản Cập Nhật Hệ Thống', 180) || 'Bản Cập Nhật Hệ Thống';
  const catKey = CHANGELOG_CATEGORY_META[session?.category] ? session.category : 'GENERAL';
  const catMeta = CHANGELOG_CATEGORY_META[catKey];
  const embedColor = parseColorHex(session?.color, catMeta.color);
  const safeEditor = truncateText(editorName || 'Admin', 80) || 'Admin';

  const summaryText = truncateText(session?.summary || '', 400);
  const contentText = normalizeDiscordEmbedMarkdown(sanitizeDiscordText(session?.content || '', 0, { trim: true }));
  const fullDesc = summaryText ? `> 💡 **Tóm tắt:** *${summaryText}*\n\n${contentText}` : contentText;
  const segments = splitTestDmDescription(fullDesc);

  const files = [];
  let bannerImageUrl = null;
  const rawImageFile = String(session?.imageFile || '');
  const dataMatch = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(rawImageFile);
  if (dataMatch) {
    const ext = dataMatch[1].toLowerCase() === 'jpg' ? 'jpg' : dataMatch[1].toLowerCase();
    const safeFileName = `changelog_preview.${ext}`;
    files.push({ attachment: Buffer.from(dataMatch[2], 'base64'), name: safeFileName });
    bannerImageUrl = `attachment://${safeFileName}`;
  } else {
    const urlCandidate = String(session?.bannerUrl || session?.bannerPreviewUrl || '').trim();
    if (/^https?:\/\/\S+$/i.test(urlCandidate)) {
      bannerImageUrl = urlCandidate;
    }
  }

  const extraImages = Array.isArray(session?.extraImageFiles) ? session.extraImageFiles.slice(0, MAX_CHANGELOG_IMAGES - 1) : [];
  extraImages.forEach((rawExtra, idx) => {
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(String(rawExtra || ''));
    if (!match) return;
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    files.push({
      attachment: Buffer.from(match[2], 'base64'),
      name: `changelog_extra_${idx + 1}.${ext}`,
    });
  });

  const embedTitle = truncateText(`🚀 [${version}] ${title}`, 250);
  const fields = [
    { name: '🏷️ Phiên bản', value: `\`${version}\``, inline: true },
    { name: '📂 Phân loại', value: `${catMeta.emoji} ${catMeta.label}`, inline: true },
    { name: '👤 Biên tập', value: safeEditor, inline: true },
  ];
  const footerText = `Bản tin Cập nhật Chính thức • ${version} • Hãy thả 👍 hoặc 👎 để đánh giá!`;

  const embeds = [];
  if (segments.length === 1) {
    const embed = new EmbedBuilder()
      .setColor(embedColor)
      .setTitle(embedTitle)
      .setDescription(segments[0] || '*(Trống)*')
      .addFields(fields)
      .setFooter({ text: footerText })
      .setTimestamp();
    if (bannerImageUrl) embed.setImage(bannerImageUrl);
    embeds.push(embed);
  } else {
    embeds.push(
      new EmbedBuilder()
        .setColor(embedColor)
        .setTitle(embedTitle)
        .setDescription(segments[0]),
    );
    const tailEmbed = new EmbedBuilder()
      .setColor(embedColor)
      .setDescription(segments[1])
      .addFields(fields)
      .setFooter({ text: footerText })
      .setTimestamp();
    if (bannerImageUrl) tailEmbed.setImage(bannerImageUrl);
    embeds.push(tailEmbed);
  }

  const metaNotes = ['🧪 **[BẢN XEM THỬ TRONG DM — CHƯA ĐĂNG LÊN KÊNH]**'];
  if (session?.discordChannelId) metaNotes.push(`• Kênh phát dự kiến: <#${session.discordChannelId}>`);
  if (session?.mentionText) {
    metaNotes.push(`• Ping khi phát thật: ${formatChangelogMentionDisplay(session.mentionText)}`);
  }
  if (session?.createThread) metaNotes.push('• Tự động mở **Thread thảo luận** khi phát sóng.');

  const payload = {
    content: metaNotes.join('\n'),
    embeds,
    allowedMentions: { parse: [] },
  };
  if (files.length > 0) payload.files = files;
  return payload;
}

/**
 * Giao diện /changelog lich-su: danh sách phân trang, bộ lọc trạng thái và menu chọn xem chi tiết
 */
export function buildChangelogHistoryPresentation({
  items = [],
  pagination = {},
  statusFilter = 'ALL',
} = {}) {
  const normalizedStatus = ['ALL', 'PUBLISHED', 'DRAFT', 'SCHEDULED', 'ARCHIVED'].includes(
    String(statusFilter || '').toUpperCase(),
  )
    ? String(statusFilter).toUpperCase()
    : 'ALL';
  const page = Math.max(1, Number(pagination?.page || 1));
  const totalPages = Math.max(1, Number(pagination?.totalPages || 1));
  const total = Math.max(0, Number(pagination?.total ?? items.length));

  const lines = items.slice(0, 10).map((it, idx) => {
    const meta = STATUS_META[it.status] || { emoji: '📌', label: it.status || 'ITEM' };
    const catEmoji = CHANGELOG_CATEGORY_META[it.category]?.emoji || '📋';
    const ver = truncateText(it.version || 'v?', 25);
    const title = truncateText(it.title || 'Bản tin', 75);
    const author = truncateText(it.authorName || 'Admin', 30);
    const schedMeta = it.status === 'SCHEDULED' ? extractScheduleMetaFromChangelog(it) : null;
    const pinnedIcon = it.status === 'PUBLISHED' && isChangelogPinned(it) ? '📌 ' : '';
    const ts = schedMeta?.scheduledAt || it.publishedAt || it.updatedAt || it.createdAt;
    const ms = ts ? new Date(ts).getTime() : 0;
    const relTime = Number.isFinite(ms) && ms > 0 ? `<t:${Math.floor(ms / 1000)}:R>` : '';
    const chId = schedMeta?.channelId || it.discordChannelId;
    const chTag = chId ? ` • <#${chId}>` : '';
    const timePrefix = schedMeta ? '⏰ Dự kiến ' : '';
    return `**${idx + 1}.** ${pinnedIcon}${meta.emoji} \`${ver}\` ${catEmoji} **${title}**\n└ \`${it.status}\` • bởi **${author}** • ${timePrefix}${relTime}${chTag} • ID: \`${it.id}\``;
  });

  const embed = new EmbedBuilder()
    .setColor(0x0A84FF)
    .setTitle(`📚 LỊCH SỬ BẢN TIN CHANGELOG (${normalizedStatus})`)
    .setDescription(
      items.length
        ? truncateText(lines.join('\n\n'), 3900)
        : `Không có bản tin nào ở trạng thái \`${normalizedStatus}\`.`,
    )
    .setFooter({ text: `Trang ${page}/${totalPages} • Tổng ${total} bản tin • Chọn bên dưới để Sửa / Ghim / Xuất .md / Xóa` })
    .setTimestamp();

  const rows = [];

  if (items.length > 0) {
    const visibleItems = items.slice(0, 25);
    const select = new StringSelectMenuBuilder()
      .setCustomId(`changelog_history_select:${normalizedStatus}:${page}`)
      .setPlaceholder('🔍 Chọn một bản tin để xem chi tiết, ghim, sửa Live hoặc xóa...');

    const seen = new Set();
    const options = [];
    for (const it of visibleItems) {
      const id = String(it?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const stEmoji = STATUS_META[it.status]?.emoji || '📌';
      const label = truncateText(`${stEmoji} [${it.version || 'v?'}] ${it.title || 'Bản tin'}`, 100) || `Bản tin ${id}`;
      const desc = truncateText(`${it.status || 'ITEM'} • ${it.category || 'FEATURE'} • bởi ${it.authorName || 'Admin'}`, 100);
      const opt = new StringSelectMenuOptionBuilder().setLabel(label).setValue(id);
      if (desc) opt.setDescription(desc);
      options.push(opt);
    }

    if (options.length > 0) {
      select.addOptions(options);
      rows.push(new ActionRowBuilder().addComponents(select));
    }
  }

  const filterRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:ALL')
      .setLabel('Tất cả')
      .setStyle(normalizedStatus === 'ALL' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:PUBLISHED')
      .setLabel('✅ Đã phát')
      .setStyle(normalizedStatus === 'PUBLISHED' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:DRAFT')
      .setLabel('📝 Nháp')
      .setStyle(normalizedStatus === 'DRAFT' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:SCHEDULED')
      .setLabel('⏰ Đã hẹn')
      .setStyle(normalizedStatus === 'SCHEDULED' ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:ARCHIVED')
      .setLabel('📦 Lưu trữ')
      .setStyle(normalizedStatus === 'ARCHIVED' ? ButtonStyle.Primary : ButtonStyle.Secondary),
  );
  rows.push(filterRow);

  const pageRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_history_page:${normalizedStatus}:${Math.max(1, page - 1)}:prev`)
      .setLabel('◀ Trang trước')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`changelog_history_page:${normalizedStatus}:${Math.min(totalPages, page + 1)}:next`)
      .setLabel('Trang sau ▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages),
    new ButtonBuilder()
      .setCustomId('changelog_studio_open')
      .setLabel('🎛️ Mở Broadcast Studio')
      .setStyle(ButtonStyle.Success),
  );
  rows.push(pageRow);

  return {
    embeds: [embed],
    components: rows,
  };
}

function formatReactionSummaryField(reactions) {
  if (!reactions || typeof reactions !== 'object') return null;
  const likes = Math.max(0, Number(reactions.likes) || 0);
  const dislikes = Math.max(0, Number(reactions.dislikes) || 0);
  const totalVotes = likes + dislikes;
  if (totalVotes === 0) return '👍 0 • 👎 0 *(Chưa có vote)*';
  const pct = reactions.approvalRate != null ? Number(reactions.approvalRate) : Math.round((likes / totalVotes) * 100);
  return `👍 **${likes}** • 👎 **${dislikes}** (${pct}% tích cực)`;
}

/**
 * Giao diện chi tiết 1 bản tin Changelog (hỗ trợ Sửa Live, Ghim/Bỏ ghim, Xuất .md, Khôi phục hoặc Xóa)
 */
export function buildChangelogHistoryDetailPresentation({ item, guildId = '' } = {}) {
  const catKey = CHANGELOG_CATEGORY_META[item?.category] ? item.category : 'GENERAL';
  const catMeta = CHANGELOG_CATEGORY_META[catKey];
  const stMeta = STATUS_META[item?.status] || { badge: item?.status || 'ITEM' };
  const version = truncateText(item?.version || 'v1.0.0', 40);
  const title = truncateText(item?.title || 'Bản tin Changelog', 180);
  const bannerUrl = extractBannerFromChangelog(item);
  const pinned = isChangelogPinned(item);
  const schedMeta = item?.status === 'SCHEDULED' ? extractScheduleMetaFromChangelog(item) : null;
  const reactionsText = formatReactionSummaryField(item?.reactions);

  const summaryBlock = item?.aiSummary ? `> 💡 **Tóm tắt:** *${truncateText(item.aiSummary, 400)}*\n\n` : '';
  const body = sanitizeDiscordText(
    normalizeDiscordEmbedMarkdown(item?.content || item?.rawNotes || '(Trống)'),
    3200,
  );

  const channelFieldValue = schedMeta?.channelId
    ? `<#${schedMeta.channelId}> *(Dự kiến)*`
    : item?.discordChannelId
      ? `<#${item.discordChannelId}>${pinned ? ' (📌 Đã ghim)' : ''}`
      : 'Chưa phát sóng';

  const embedFields = [
    { name: '📌 Trạng thái', value: stMeta.badge + (pinned ? ' • 📌 Đã ghim' : ''), inline: true },
    { name: '📂 Phân loại', value: `${catMeta.emoji} ${catMeta.label}`, inline: true },
    { name: '👤 Tác giả', value: truncateText(item?.authorName || 'Admin', 80), inline: true },
    {
      name: '📣 Kênh Discord',
      value: channelFieldValue,
      inline: true,
    },
    {
      name: schedMeta ? '⏰ Dự kiến phát sóng' : '🕒 Thời gian',
      value: formatDiscordTimestamp(schedMeta?.scheduledAt || item?.publishedAt || item?.updatedAt || item?.createdAt),
      inline: true,
    },
    { name: '🆔 Mã bản tin', value: `\`${item?.id || '-'}\``, inline: true },
  ];
  if (reactionsText) {
    embedFields.push({ name: '👍 Phản hồi', value: reactionsText, inline: true });
  }

  const embed = new EmbedBuilder()
    .setColor(catMeta.color)
    .setTitle(truncateText(`📄 [${version}] ${title}`, 250))
    .setDescription(truncateText(`${summaryBlock}${body}`, 3900))
    .addFields(...embedFields)
    .setFooter({ text: 'Quản lý Changelog trực tiếp trên Discord' })
    .setTimestamp();

  if (/^https?:\/\/\S+$/i.test(bannerUrl)) {
    embed.setImage(bannerUrl);
  }

  // Tách 2 ActionRow để đảm bảo luôn <= 5 nút mỗi hàng
  const rowPrimary = new ActionRowBuilder();
  if (guildId && item?.discordChannelId && item?.discordMessageId) {
    rowPrimary.addComponents(
      new ButtonBuilder()
        .setLabel('🔗 Xem trên Discord')
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/channels/${guildId}/${item.discordChannelId}/${item.discordMessageId}`),
    );
  }
  rowPrimary.addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_history_edit:${item.id}`)
      .setLabel(item.status === 'PUBLISHED' ? '🛠️ Sửa Live trong Studio' : '🎛️ Mở trong Studio')
      .setStyle(ButtonStyle.Primary),
  );
  if (item.status === 'SCHEDULED') {
    rowPrimary.addComponents(
      new ButtonBuilder()
        .setCustomId(`changelog_history_publish_now:${item.id}`)
        .setLabel('🚀 Phát ngay')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`changelog_history_reschedule:${item.id}`)
        .setLabel('⏰ Đổi giờ hẹn')
        .setStyle(ButtonStyle.Secondary),
    );
  }
  if (item.status === 'PUBLISHED' && item?.discordChannelId && item?.discordMessageId) {
    rowPrimary.addComponents(
      new ButtonBuilder()
        .setCustomId(`changelog_history_pin:${item.id}`)
        .setLabel(pinned ? '📌 Bỏ ghim bài' : '📌 Ghim lên kênh')
        .setStyle(pinned ? ButtonStyle.Secondary : ButtonStyle.Success),
    );
  }
  rowPrimary.addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_history_export:${item.id}`)
      .setLabel('📄 Xuất .md')
      .setStyle(ButtonStyle.Secondary),
  );

  const rowManage = new ActionRowBuilder();
  if (item.status === 'ARCHIVED' || item.status === 'SCHEDULED') {
    rowManage.addComponents(
      new ButtonBuilder()
        .setCustomId(`changelog_history_restore:${item.id}`)
        .setLabel(item.status === 'SCHEDULED' ? '↩️ Hủy hẹn giờ → DRAFT' : '♻️ Khôi phục thành DRAFT')
        .setStyle(ButtonStyle.Success),
    );
  }
  rowManage.addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_history_delete:${item.id}`)
      .setLabel(item.discordMessageId ? '🗑️ Xóa & Gỡ bài Discord' : '🗑️ Xóa bản tin')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:ALL')
      .setLabel('⬅️ Danh sách')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [rowPrimary, rowManage],
  };
}

/**
 * Giao diện cấu hình & điều khiển lịch nhắc DM 3 ngày (/changelog lich-nhac)
 */
export function buildScheduleConfigPresentation(schedule = {}) {
  const enabled = Boolean(schedule?.enabled);
  const intervalDays = Math.max(1, Number(schedule?.intervalDays) || 3);
  const admins = Array.isArray(schedule?.admins) ? schedule.admins : [];
  const adminLines = admins
    .slice(0, 15)
    .map((a) => `• <@${a.discordId}> (**${truncateText(a.username || 'Admin', 40)}**)`);

  const descriptionText = truncateText(
    [
      `• **Trạng thái lịch tự động:** ${enabled ? '🟢 Đang BẬT' : '🔴 Đang TẮT'}`,
      `• **Chu kỳ nhắc:** \`${intervalDays} ngày/lần\``,
      `• **Lần nhắc gần nhất:** ${formatDiscordTimestamp(schedule?.lastRemindedAt, 'Chưa gửi lần nào')}`,
      `• **Lần nhắc dự kiến tiếp theo:** ${formatDiscordTimestamp(schedule?.nextReminderAt, 'Khi đến chu kỳ')}`,
      schedule?.channelId ? `• **ID Admin bổ sung:** \`${truncateText(schedule.channelId, 200)}\`` : null,
      '',
      `### 👥 Danh sách Quản trị viên nhận DM (${admins.length}):`,
      adminLines.length ? adminLines.join('\n') : '*Chưa phát hiện Admin nào.*',
    ]
      .filter((line) => line !== null)
      .join('\n'),
    3900,
  );

  const embed = new EmbedBuilder()
    .setColor(enabled ? 0x30D158 : 0x64748B)
    .setTitle('🗓️ CẤU HÌNH LỊCH NHẮC CHANGELOG QUA DISCORD DM')
    .setDescription(descriptionText)
    .setFooter({ text: 'Có thể bật/tắt hoặc gửi nhắc ngay bên dưới • Dùng /changelog lich-nhac để đổi chu kỳ' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('changelog_sched_toggle')
      .setLabel(enabled ? '⏸️ Tắt lịch tự động' : '▶️ Bật lịch tự động')
      .setStyle(enabled ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('changelog_sched_remind_all')
      .setLabel('📨 Gửi nhắc tất cả Admin ngay')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('changelog_studio_open')
      .setLabel('🎛️ Mở Broadcast Studio')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

/**
 * Giao diện thống kê Changelog toàn hệ thống (/changelog thong-ke) kèm reaction 👍/👎 từ Discord
 */
export function buildChangelogStatsPresentation(statsData = {}) {
  const totals = statsData?.totals || {};
  const byCategory = statsData?.byCategory || {};
  const byCluster = Array.isArray(statsData?.byCluster) ? statsData.byCluster : [];
  const recentFeedback = Array.isArray(statsData?.recentFeedback) ? statsData.recentFeedback : [];

  const totalLikes = recentFeedback.reduce((acc, r) => acc + Number(r?.likes || 0), 0);
  const totalDislikes = recentFeedback.reduce((acc, r) => acc + Number(r?.dislikes || 0), 0);
  const totalVotes = totalLikes + totalDislikes;
  const overallApproval = totalVotes > 0 ? `${Math.round((totalLikes / totalVotes) * 100)}% hài lòng` : 'Chưa có đánh giá';

  const clusterLines = byCluster.slice(0, 8).map((c) => {
    const name = truncateText(c.cluster || 'Toàn Hệ Thống', 35);
    return `• **${name}**: **${c.total || 0}** bài (✅ ${c.published || 0} • 📝 ${c.draft || 0} • ⏰ ${c.scheduled || 0}) — ${formatDiscordTimestamp(c.lastUpdatedAt, '-')}`;
  });

  const categoryLines = Object.entries(CHANGELOG_CATEGORY_META)
    .map(([key, meta]) => `${meta.emoji} ${meta.label}: **${Number(byCategory[key] || 0)}**`)
    .join('\n');

  const feedbackLines = recentFeedback.slice(0, 5).map((r) => {
    const ver = truncateText(r.version || 'v?', 20);
    const title = truncateText(r.title || 'Bản tin', 55);
    const rate = r.approvalRate !== null && r.approvalRate !== undefined ? `**${r.approvalRate}%**` : 'Chưa có vote';
    return `• \`[${ver}]\` **${title}**\n  └ 👍 **${r.likes || 0}** • 👎 **${r.dislikes || 0}** (${rate})`;
  });

  const embed = new EmbedBuilder()
    .setColor(0x0A84FF)
    .setTitle('📊 THỐNG KÊ CHANGELOG & ĐÁNH GIÁ NGƯỜI CHƠI')
    .setDescription(
      [
        `• **Tổng bản tin:** **${totals.total || 0}** bài`,
        `• **Trạng thái:** ✅ Đã phát: **${totals.published || 0}** | 📝 Nháp: **${totals.draft || 0}** | ⏰ Hẹn giờ: **${totals.scheduled || 0}** | 📦 Lưu trữ: **${totals.archived || 0}**`,
        `• **Tương tác gần đây (5 bài mới nhất):** 👍 **${totalLikes}** • 👎 **${totalDislikes}** (${overallApproval})`,
      ].join('\n'),
    )
    .addFields(
      {
        name: '🌐 Phân bổ theo Cụm máy chủ',
        value: truncateText(clusterLines.length ? clusterLines.join('\n') : '*Chưa có dữ liệu Cụm nào.*', 1000),
        inline: false,
      },
      {
        name: '📂 Theo Phân loại',
        value: truncateText(categoryLines, 1000),
        inline: true,
      },
      {
        name: '💬 Phản hồi bài đã phát mới nhất',
        value: truncateText(feedbackLines.length ? feedbackLines.join('\n') : '*Chưa có bài PUBLISHED trên Discord.*', 1000),
        inline: true,
      },
    )
    .setFooter({ text: 'Dữ liệu đồng bộ trực tiếp từ Database & Discord Reactions' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('changelog_stats_refresh')
      .setLabel('🔄 Làm mới Thống kê')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('changelog_studio_open')
      .setLabel('🎛️ Mở Broadcast Studio')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('changelog_history_filter:ALL')
      .setLabel('📚 Xem Lịch sử')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

/**
 * Giao diện công khai cho tất cả người chơi xem danh sách bản cập nhật đã phát (/updates)
 */
export function buildPublicUpdatesPresentation({
  items = [],
  pagination = {},
  cluster = '',
  category = '',
  search = '',
  stateKey = '',
  clusterOptions = [],
} = {}) {
  const page = Math.max(1, Number(pagination?.page || 1));
  const totalPages = Math.max(1, Number(pagination?.totalPages || 1));
  const total = Math.max(0, Number(pagination?.total ?? items.length));

  const activeFilters = [];
  if (cluster) activeFilters.push(`Cụm: \`${truncateText(cluster, 30)}\``);
  if (category && CHANGELOG_CATEGORY_META[category]) {
    activeFilters.push(`Loại: ${CHANGELOG_CATEGORY_META[category].emoji} \`${category}\``);
  }
  if (search) activeFilters.push(`Từ khóa: \`${truncateText(search, 35)}\``);

  const lines = items.slice(0, 6).map((it, idx) => {
    const catMeta = CHANGELOG_CATEGORY_META[it.category] || CHANGELOG_CATEGORY_META.GENERAL;
    const clusters = extractClusterLabels(it);
    const clusterBadge = clusters.length ? ` • 🌐 ${truncateText(clusters.join(', '), 35)}` : '';
    const ver = truncateText(it.version || 'v?', 24);
    const title = truncateText(it.title || 'Cập nhật mới', 80);
    const ts = formatDiscordTimestamp(it.publishedAt || it.createdAt, '');
    const snippetSource = String(it.aiSummary || it.content || '').replace(/[#>*_`]/g, ' ').replace(/\s+/g, ' ').trim();
    const snippet = truncateText(snippetSource, 110);
    return `**${idx + 1}.** ${catMeta.emoji} \`[${ver}]\` **${title}**${clusterBadge}\n└ ${ts}${snippet ? ` — *${snippet}*` : ''}`;
  });

  const filterHeader = activeFilters.length ? `🔍 **Bộ lọc:** ${activeFilters.join(' • ')}\n\n` : '';

  const embed = new EmbedBuilder()
    .setColor(0x0A84FF)
    .setTitle('📰 BẢN TIN CẬP NHẬT MÁY CHỦ (UPDATES)')
    .setDescription(
      truncateText(
        `${filterHeader}${items.length ? lines.join('\n\n') : '*Không tìm thấy bản cập nhật công khai nào khớp bộ lọc.*'}`,
        3900,
      ),
    )
    .setFooter({ text: `Trang ${page}/${totalPages} • Tổng ${total} bản cập nhật đã phát • Chọn hoặc lọc bên dưới` })
    .setTimestamp();

  const rows = [];

  if (items.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`changelog_public_select:${stateKey || 'default'}`)
      .setPlaceholder('📖 Chọn một bản cập nhật để đọc chi tiết...');

    const seen = new Set();
    const options = [];
    for (const it of items.slice(0, 25)) {
      const id = String(it?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const catMeta = CHANGELOG_CATEGORY_META[it.category] || CHANGELOG_CATEGORY_META.GENERAL;
      const label = truncateText(`${catMeta.emoji} [${it.version || 'v?'}] ${it.title || 'Cập nhật'}`, 100) || `Update ${id}`;
      const clusters = extractClusterLabels(it);
      const desc = truncateText(clusters.length ? `Cụm: ${clusters.join(', ')} • ${catMeta.label}` : catMeta.label, 100);
      const opt = new StringSelectMenuOptionBuilder().setLabel(label).setValue(id);
      if (desc) opt.setDescription(desc);
      options.push(opt);
    }

    if (options.length > 0) {
      select.addOptions(options);
      rows.push(new ActionRowBuilder().addComponents(select));
    }
  }

  // Row lọc theo Cụm máy chủ (tối đa 25 options, nhiều nhất 1 default: true)
  const mergedClusters = [];
  const seenClusterKeys = new Set();
  const pushClusterChoice = (raw) => {
    const clean = sanitizeDiscordText(raw, 80);
    if (!clean) return;
    const k = clean.toLowerCase();
    if (seenClusterKeys.has(k)) return;
    seenClusterKeys.add(k);
    mergedClusters.push(clean);
  };
  if (cluster) pushClusterChoice(cluster);
  for (const c of Array.isArray(clusterOptions) ? clusterOptions : []) pushClusterChoice(c);
  for (const it of items) {
    for (const lbl of extractClusterLabels(it)) pushClusterChoice(lbl);
  }

  let matchedClusterDefault = !cluster;
  const clusterMenuOptions = [
    new StringSelectMenuOptionBuilder()
      .setLabel('🌐 Tất cả cụm máy chủ')
      .setValue('__ALL__')
      .setDefault(matchedClusterDefault),
  ];
  for (const c of mergedClusters.slice(0, 24)) {
    const isDefault = !matchedClusterDefault && c.toLowerCase() === String(cluster).trim().toLowerCase();
    if (isDefault) matchedClusterDefault = true;
    clusterMenuOptions.push(
      new StringSelectMenuOptionBuilder()
        .setLabel(truncateText(`🌐 Cụm: ${c}`, 100))
        .setValue(truncateText(c, 100))
        .setDefault(isDefault),
    );
  }
  rows.push(
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`changelog_public_cluster:${stateKey || 'default'}`)
        .setPlaceholder('🌐 Lọc theo cụm máy chủ...')
        .addOptions(clusterMenuOptions),
    ),
  );

  // Row lọc theo Phân loại (tối đa 25 options, nhiều nhất 1 default: true)
  let matchedCatDefault = !category || !CHANGELOG_CATEGORY_META[category];
  const catMenuOptions = [
    new StringSelectMenuOptionBuilder()
      .setLabel('📂 Tất cả phân loại')
      .setValue('__ALL__')
      .setDefault(matchedCatDefault),
  ];
  for (const [catCode, meta] of Object.entries(CHANGELOG_CATEGORY_META)) {
    const isDefault = !matchedCatDefault && catCode === category;
    if (isDefault) matchedCatDefault = true;
    catMenuOptions.push(
      new StringSelectMenuOptionBuilder()
        .setLabel(truncateText(`${meta.emoji} ${meta.label}`, 100))
        .setValue(catCode)
        .setDefault(isDefault),
    );
  }
  rows.push(
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`changelog_public_category:${stateKey || 'default'}`)
        .setPlaceholder('📂 Lọc theo phân loại...')
        .addOptions(catMenuOptions.slice(0, 25)),
    ),
  );

  const hasActiveFilters = Boolean(cluster || category || search);
  if (totalPages > 1 || hasActiveFilters) {
    const navRow = new ActionRowBuilder();
    if (totalPages > 1) {
      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`changelog_public_page:${stateKey || 'default'}:${Math.max(1, page - 1)}:prev`)
          .setLabel('◀ Trang trước')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 1),
        new ButtonBuilder()
          .setCustomId(`changelog_public_page:${stateKey || 'default'}:${Math.min(totalPages, page + 1)}:next`)
          .setLabel('Trang sau ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= totalPages),
      );
    }
    if (hasActiveFilters) {
      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`changelog_public_reset:${stateKey || 'default'}`)
          .setLabel('🔄 Xóa bộ lọc')
          .setStyle(ButtonStyle.Primary),
      );
    }
    rows.push(navRow);
  }

  return {
    embeds: [embed],
    components: rows.slice(0, 5),
  };
}

/**
 * Giao diện chi tiết bản cập nhật công khai cho người chơi (/updates)
 */
export function buildPublicUpdateDetailPresentation({ item, guildId = '', stateKey = '' } = {}) {
  const catKey = CHANGELOG_CATEGORY_META[item?.category] ? item.category : 'GENERAL';
  const catMeta = CHANGELOG_CATEGORY_META[catKey];
  const version = truncateText(item?.version || 'v1.0.0', 40);
  const title = truncateText(item?.title || 'Bản cập nhật máy chủ', 180);
  const clusters = extractClusterLabels(item);
  const bannerUrl = extractBannerFromChangelog(item);
  const reactionsText = formatReactionSummaryField(item?.reactions);

  const summaryBlock = item?.aiSummary ? `> 💡 **Điểm nổi bật:** *${truncateText(item.aiSummary, 400)}*\n\n` : '';
  const body = sanitizeDiscordText(
    normalizeDiscordEmbedMarkdown(item?.content || item?.rawNotes || '(Chưa có nội dung chi tiết)'),
    3400,
  );

  const fields = [
    { name: '🏷️ Phiên bản', value: `\`${version}\``, inline: true },
    { name: '📂 Phân loại', value: `${catMeta.emoji} ${catMeta.label}`, inline: true },
    { name: '🌐 Cụm máy chủ', value: truncateText(clusters.length ? clusters.join(', ') : 'Toàn Hệ Thống', 80), inline: true },
    { name: '🕒 Phát hành', value: formatDiscordTimestamp(item?.publishedAt || item?.createdAt), inline: true },
  ];
  if (reactionsText) {
    fields.push({ name: '👍 Đánh giá Cộng đồng', value: reactionsText, inline: true });
  }

  const embed = new EmbedBuilder()
    .setColor(catMeta.color)
    .setTitle(truncateText(`🚀 [${version}] ${title}`, 250))
    .setDescription(truncateText(`${summaryBlock}${body}`, 3900))
    .addFields(...fields)
    .setFooter({ text: 'Hệ thống Cập nhật Chính thức • Dùng /updates để tra cứu bất cứ lúc nào' })
    .setTimestamp();

  if (/^https?:\/\/\S+$/i.test(bannerUrl)) {
    embed.setImage(bannerUrl);
  }

  const row = new ActionRowBuilder();
  if (guildId && item?.discordChannelId && item?.discordMessageId) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel('🔗 Xem bài gốc trên kênh')
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/channels/${guildId}/${item.discordChannelId}/${item.discordMessageId}`),
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`changelog_public_back:${stateKey || 'default'}`)
      .setLabel('⬅️ Quay lại danh sách')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}
