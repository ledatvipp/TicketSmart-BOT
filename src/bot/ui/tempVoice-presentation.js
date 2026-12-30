// ========================
// TempVoice Presentation Builders (Embeds, 5x3 Interface, Modals, Select Menus)
// ========================

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} from 'discord.js';
import {
  TEMPVOICE_ACTIONS,
  TEMPVOICE_PRIVACY_OPTIONS,
  TEMPVOICE_REGIONS,
  getRegionMeta,
} from '../services/tempVoiceCore.js';

export const TEMPVOICE_EMBED_COLOR = 0x949AA4;

export function buildTempVoiceInterfacePayload({ emojiMap = {}, legendBuffer = null } = {}) {
  const embed = new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle('TempVoice Interface')
    .setDescription(
      'Bảng điều khiển này dùng để quản lý phòng Voice tạm thời của bạn.\nXem thêm tùy chọn với các lệnh **/voice**.',
    )
    .setFooter({ text: 'Nhấn các nút bên dưới để điều khiển phòng Voice của bạn' });

  const files = [];
  if (legendBuffer && Buffer.isBuffer(legendBuffer) && legendBuffer.length > 0) {
    files.push(new AttachmentBuilder(legendBuffer, { name: 'tempvoice-interface.png' }));
    embed.setImage('attachment://tempvoice-interface.png');
  }

  const rows = [1, 2, 3].map((rowNum) => {
    const row = new ActionRowBuilder();
    for (const action of TEMPVOICE_ACTIONS.filter((a) => a.row === rowNum)) {
      const btn = new ButtonBuilder()
        .setCustomId(`tempvoice_btn:${action.key}`)
        .setStyle(ButtonStyle.Secondary);

      const customEmoji = emojiMap?.[action.key];
      if (customEmoji?.id && customEmoji?.name) {
        btn.setEmoji({ id: String(customEmoji.id), name: String(customEmoji.name) });
      } else {
        btn.setEmoji(action.unicode);
      }
      row.addComponents(btn);
    }
    return row;
  });

  return {
    embeds: [embed],
    components: rows,
    ...(files.length > 0 ? { files } : {}),
  };
}

export function buildRenameModal(currentName = '') {
  const modal = new ModalBuilder()
    .setCustomId('tempvoice_modal:name')
    .setTitle('Đổi tên phòng Voice');

  const input = new TextInputBuilder()
    .setCustomId('room_name')
    .setLabel('Tên phòng Voice mới')
    .setPlaceholder('VD: 🔊 Phòng chill cùng bạn')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(100);

  if (currentName) {
    input.setValue(String(currentName).slice(0, 100));
  }

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

export function buildLimitModal(currentLimit = 0) {
  const modal = new ModalBuilder()
    .setCustomId('tempvoice_modal:limit')
    .setTitle('Đặt giới hạn người dùng');

  const input = new TextInputBuilder()
    .setCustomId('room_limit')
    .setLabel('Giới hạn người (0 = không giới hạn)')
    .setPlaceholder('Nhập số từ 0 đến 99')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(3)
    .setValue(String(Number.isInteger(currentLimit) ? currentLimit : 0));

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

export function buildPrivacySelectPayload(room = {}) {
  const statusLine = [
    `Khóa: **${room.locked ? '🔒 Đang khóa' : '🔓 Mở'}**`,
    `Ẩn: **${room.hidden ? '👻 Đang ẩn' : '👁️ Hiện'}**`,
    `Chat: **${room.chatClosed ? '🔇 Đang tắt' : '💬 Mở'}**`,
  ].join(' • ');

  const embed = new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle('🔒 Cài đặt Quyền riêng tư (Privacy)')
    .setDescription(`Trạng thái hiện tại: ${statusLine}\n\nChọn chế độ bên dưới để áp dụng ngay cho phòng của bạn:`);

  const menu = new StringSelectMenuBuilder()
    .setCustomId('tempvoice_select:privacy')
    .setPlaceholder('Chọn chế độ riêng tư...');

  for (const opt of TEMPVOICE_PRIVACY_OPTIONS) {
    menu.addOptions(
      new StringSelectMenuOptionBuilder()
        .setValue(opt.value)
        .setLabel(opt.label)
        .setDescription(opt.description)
        .setEmoji(opt.emoji),
    );
  }

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

export function buildRegionSelectPayload(currentRegion = 'auto') {
  const currentMeta = getRegionMeta(currentRegion);
  const embed = new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle('🌐 Chọn Vùng Máy Chủ Voice (RTC Region)')
    .setDescription(`Vùng hiện tại: ${currentMeta.emoji} **${currentMeta.label}**`);

  const menu = new StringSelectMenuBuilder()
    .setCustomId('tempvoice_select:region')
    .setPlaceholder('Chọn vùng máy chủ...');

  for (const region of TEMPVOICE_REGIONS) {
    menu.addOptions(
      new StringSelectMenuOptionBuilder()
        .setValue(region.value)
        .setLabel(region.label)
        .setDescription(region.description)
        .setEmoji(region.emoji)
        .setDefault(region.value === currentMeta.value),
    );
  }

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

export function buildUserActionPickerPayload(action, title, description, placeholder, maxValues = 5) {
  const embed = new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle(title)
    .setDescription(description);

  const userSelect = new UserSelectMenuBuilder()
    .setCustomId(`tempvoice_user:${action}`)
    .setPlaceholder(placeholder)
    .setMinValues(1)
    .setMaxValues(Math.max(1, Math.min(10, maxValues)));

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(userSelect)],
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

export function buildMemberSelectPayload(action, title, description, items, placeholder, maxValues = 1) {
  const safeItems = Array.isArray(items) ? items.slice(0, 25) : [];
  if (!safeItems.length) {
    return {
      content: 'ℹ️ Hiện chưa có thành viên nào phù hợp để chọn.',
      embeds: [],
      components: [],
      ephemeral: true,
      allowedMentions: { parse: [] },
    };
  }

  const embed = new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle(title)
    .setDescription(description);

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`tempvoice_select:${action}`)
    .setPlaceholder(placeholder)
    .setMinValues(1)
    .setMaxValues(Math.max(1, Math.min(maxValues, safeItems.length)));

  for (const item of safeItems) {
    menu.addOptions(
      new StringSelectMenuOptionBuilder()
        .setValue(String(item.id))
        .setLabel(String(item.label || item.id).slice(0, 100))
        .setDescription(String(item.description || `ID: ${item.id}`).slice(0, 100)),
    );
  }

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

export function buildWaitingRoomPromptPayload({ roomId, userId, displayName, avatarUrl }) {
  const embed = new EmbedBuilder()
    .setColor(0xF59E0B)
    .setTitle('⏳ Có người đang chờ vào phòng!')
    .setDescription(`<@${userId}> (**${displayName}**) đang đợi ở phòng chờ để vào phòng Voice của bạn.`)
    .setThumbnail(avatarUrl || null)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`tempvoice_wait_accept:${roomId}:${userId}`)
      .setLabel('✅ Cho vào')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`tempvoice_wait_trust:${roomId}:${userId}`)
      .setLabel('🤝 Tin cậy & Cho vào')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`tempvoice_wait_reject:${roomId}:${userId}`)
      .setLabel('❌ Từ chối')
      .setStyle(ButtonStyle.Danger),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

export function buildRoomWelcomePayload(channel, room = {}, interfaceChannelId = '') {
  const regionMeta = getRegionMeta(room.region);
  const bitrateKbps = Math.round((channel?.bitrate || room.bitrate || 96000) / 1000);
  const limitLabel = room.userLimit > 0 ? `${room.userLimit} người` : 'Không giới hạn';
  const interfaceRef = interfaceChannelId ? `<#${interfaceChannelId}>` : 'kênh cài đặt Voice';

  const embed = new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle('🎧 Chào mừng đến phòng Voice tạm thời!')
    .setDescription(
      [
        `• **Chủ phòng:** ${room.ownerId ? `<@${room.ownerId}>` : 'Không rõ'}`,
        `• **Giới hạn:** ${limitLabel} • **Âm thanh:** ${bitrateKbps} kbps`,
        `• **Vùng SV:** ${regionMeta.emoji} ${regionMeta.label}`,
        '',
        `💡 Cài đặt của bạn sẽ được **tự động ghi nhớ** cho lần tạo phòng sau (dùng \`/voice reset\` để đặt lại).`,
        `🎛️ Bảng điều khiển đầy đủ 15 nút tại ${interfaceRef}.`,
      ].join('\n'),
    )
    .setFooter({ text: 'Dùng nhanh các nút bên dưới hoặc lệnh /voice' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvoice_btn:name')
      .setLabel('Đổi tên')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvoice_btn:quick_lock')
      .setLabel('Khóa/Mở')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvoice_btn:limit')
      .setLabel('Giới hạn')
      .setEmoji('👥')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvoice_btn:waiting')
      .setLabel('Phòng chờ')
      .setEmoji('⏳')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tempvoice_btn:info')
      .setLabel('Trạng thái')
      .setEmoji('ℹ️')
      .setStyle(ButtonStyle.Secondary),
  );

  return {
    embeds: [embed],
    components: [row],
    allowedMentions: { parse: [] },
  };
}

export function buildOwnerLeftClaimPayload(oldOwnerId) {
  const embed = new EmbedBuilder()
    .setColor(0xFACC15)
    .setTitle('👑 Chủ phòng đã rời đi')
    .setDescription(
      `Chủ phòng trước (<@${oldOwnerId}>) vừa rời khỏi phòng Voice.\nThành viên đang ở trong phòng có thể nhấn nút bên dưới để nhận quyền quản lý phòng ngay.`,
    )
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('tempvoice_btn:claim')
      .setLabel('Nhận quyền chủ phòng')
      .setEmoji('👑')
      .setStyle(ButtonStyle.Primary),
  );

  return {
    embeds: [embed],
    components: [row],
    allowedMentions: { parse: [] },
  };
}

export function buildRoomInfoEmbed(channel, room = {}) {
  const regionMeta = getRegionMeta(room.region);
  const bitrateKbps = Math.round((channel?.bitrate || room.bitrate || 96000) / 1000);
  const trusted = Array.isArray(room.trustedUserIds) && room.trustedUserIds.length
    ? room.trustedUserIds.slice(0, 15).map((id) => `<@${id}>`).join(', ')
    : 'Chưa có';
  const blocked = Array.isArray(room.blockedUserIds) && room.blockedUserIds.length
    ? room.blockedUserIds.slice(0, 15).map((id) => `<@${id}>`).join(', ')
    : 'Chưa có';

  return new EmbedBuilder()
    .setColor(TEMPVOICE_EMBED_COLOR)
    .setTitle(`🎧 Thông tin phòng: ${channel?.name || room.channelId}`)
    .addFields(
      { name: '👑 Chủ phòng', value: room.ownerId ? `<@${room.ownerId}>` : 'Không rõ', inline: true },
      { name: '👥 Giới hạn', value: room.userLimit > 0 ? `${room.userLimit} người` : 'Không giới hạn', inline: true },
      { name: '🎚️ Bitrate', value: `${bitrateKbps} kbps`, inline: true },
      { name: '🌐 Vùng SV', value: `${regionMeta.emoji} ${regionMeta.label}`, inline: true },
      {
        name: '🔐 Trạng thái',
        value: [
          `Khóa: **${room.locked ? '🔒 Có' : '🔓 Không'}**`,
          `Ẩn: **${room.hidden ? '👻 Có' : '👁️ Không'}**`,
          `Chat: **${room.chatClosed ? '🔇 Tắt' : '💬 Mở'}**`,
          `Phòng chờ: **${room.waitingEnabled && room.waitingRoomId ? `⏳ <#${room.waitingRoomId}>` : 'Tắt'}**`,
        ].join('\n'),
        inline: false,
      },
      { name: '🤝 Đã tin cậy (Trust)', value: trusted.slice(0, 1024), inline: false },
      { name: '⛔ Đã chặn (Block)', value: blocked.slice(0, 1024), inline: false },
    )
    .setFooter({ text: `Channel ID: ${channel?.id || room.channelId}` })
    .setTimestamp();
}
