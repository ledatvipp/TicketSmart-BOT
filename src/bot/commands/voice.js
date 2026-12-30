// ========================
// Slash Command: /voice
// Quản lý phòng Voice tạm thời (TempVoice-compatible, 23 subcommands)
// ========================

import {
  ChannelType,
  SlashCommandBuilder,
} from 'discord.js';
import {
  TEMPVOICE_BITRATES,
  TEMPVOICE_REGIONS,
} from '../services/tempVoiceCore.js';
import {
  applyPrivacyMode,
  assertRoomOwner,
  blockUsers,
  claimRoom,
  deleteRoom,
  ensureTempVoiceSetup,
  findMemberTempRoom,
  getPermissionsCheckSummary,
  inviteUsers,
  isTempVoiceAdmin,
  kickMember,
  openOrCreatePrivateChat,
  renameRoom,
  resetUserPrefs,
  setRoomBitrate,
  setRoomLimit,
  setRoomRegion,
  toggleWaitingRoom,
  transferRoom,
  trustUsers,
  unblockUsers,
  untrustUsers,
  updateGuildVoiceSettings,
} from '../services/tempVoiceService.js';
import { buildRoomInfoEmbed } from '../ui/tempVoice-presentation.js';
import logger from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('voice')
  .setDescription('Quản lý phòng Voice tạm thời (TempVoice)')
  .setDMPermission(false)
  .addSubcommand((sc) =>
    sc.setName('name').setDescription('Đổi tên phòng Voice tạm thời của bạn')
      .addStringOption((o) => o.setName('ten').setDescription('Tên phòng mới').setRequired(true).setMaxLength(100)),
  )
  .addSubcommand((sc) =>
    sc.setName('limit').setDescription('Đặt giới hạn người dùng (0 = không giới hạn)')
      .addIntegerOption((o) => o.setName('so_luong').setDescription('Số người tối đa (0–99)').setRequired(true).setMinValue(0).setMaxValue(99)),
  )
  .addSubcommand((sc) => sc.setName('lock').setDescription('Khóa phòng Voice'))
  .addSubcommand((sc) => sc.setName('unlock').setDescription('Mở khóa phòng Voice'))
  .addSubcommand((sc) => sc.setName('hide').setDescription('Ẩn phòng Voice khỏi thành viên thường'))
  .addSubcommand((sc) => sc.setName('show').setDescription('Hiện lại phòng Voice'))
  .addSubcommand((sc) => sc.setName('waiting').setDescription('Bật / tắt phòng chờ (Waiting Room)'))
  .addSubcommand((sc) => sc.setName('chat').setDescription('Mở hoặc tạo thread chat riêng cho phòng Voice'))
  .addSubcommand((sc) =>
    sc.setName('trust').setDescription('Tin cậy một thành viên (vào được kể cả khi Khóa/Ẩn)')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Thành viên cần Tin cậy').setRequired(true)),
  )
  .addSubcommand((sc) =>
    sc.setName('untrust').setDescription('Gỡ tin cậy khỏi một thành viên')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Thành viên cần gỡ').setRequired(true)),
  )
  .addSubcommand((sc) =>
    sc.setName('block').setDescription('Chặn và đuổi một thành viên khỏi phòng')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Thành viên cần chặn').setRequired(true)),
  )
  .addSubcommand((sc) =>
    sc.setName('unblock').setDescription('Bỏ chặn một thành viên')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Thành viên cần bỏ chặn').setRequired(true)),
  )
  .addSubcommand((sc) =>
    sc.setName('kick').setDescription('Đuổi một thành viên đang ở trong phòng')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Thành viên cần đuổi').setRequired(true)),
  )
  .addSubcommand((sc) =>
    sc.setName('invite').setDescription('Mời một thành viên vào phòng qua DM')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Thành viên cần mời').setRequired(true)),
  )
  .addSubcommand((sc) =>
    sc.setName('region').setDescription('Đổi vùng máy chủ Voice (RTC Region)')
      .addStringOption((o) =>
        o.setName('vung').setDescription('Vùng máy chủ').setRequired(true)
          .addChoices(...TEMPVOICE_REGIONS.map((r) => ({ name: `${r.emoji} ${r.label}`, value: r.value }))),
      ),
  )
  .addSubcommand((sc) =>
    sc.setName('bitrate').setDescription('Chỉnh chất lượng âm thanh phòng Voice (kbps)')
      .addIntegerOption((o) =>
        o.setName('kbps').setDescription('Mức bitrate mong muốn').setRequired(true)
          .addChoices(...TEMPVOICE_BITRATES.map((b) => ({ name: b.label, value: b.kbps }))),
      ),
  )
  .addSubcommand((sc) => sc.setName('reset').setDescription('Đặt lại cài đặt ghi nhớ cá nhân TempVoice của bạn'))
  .addSubcommand((sc) => sc.setName('claim').setDescription('Nhận quyền chủ phòng khi chủ cũ đã rời'))
  .addSubcommand((sc) =>
    sc.setName('transfer').setDescription('Chuyển quyền chủ phòng cho thành viên đang trong phòng')
      .addUserOption((o) => o.setName('nguoi_dung').setDescription('Chủ phòng mới').setRequired(true)),
  )
  .addSubcommand((sc) => sc.setName('delete').setDescription('Xóa phòng Voice tạm thời ngay'))
  .addSubcommand((sc) => sc.setName('info').setDescription('Xem thông tin và trạng thái phòng Voice hiện tại'))
  .addSubcommand((sc) =>
    sc.setName('setup').setDescription('[Admin] Cài đặt / làm mới kênh Join-to-Create & TempVoice Interface')
      .addChannelOption((o) =>
        o.setName('kenh_interface').setDescription('Kênh text đặt bảng điều khiển TempVoice').addChannelTypes(ChannelType.GuildText),
      )
      .addChannelOption((o) =>
        o.setName('danh_muc').setDescription('Danh mục chứa kênh tạo phòng & phòng tạm').addChannelTypes(ChannelType.GuildCategory),
      )
      .addBooleanOption((o) => o.setName('dang_lai').setDescription('Đăng lại tin nhắn giao diện mới')),
  )
  .addSubcommand((sc) =>
    sc.setName('config').setDescription('[Admin] Chỉnh cấu hình mặc định hệ thống TempVoice')
      .addBooleanOption((o) => o.setName('bat_tat').setDescription('Bật hoặc tắt hệ thống TempVoice'))
      .addStringOption((o) => o.setName('ten_tao_phong').setDescription('Tên kênh Join-to-Create').setMaxLength(100))
      .addStringOption((o) => o.setName('mau_ten').setDescription('Mẫu tên phòng mặc định (dùng {user})').setMaxLength(100))
      .addIntegerOption((o) => o.setName('gioi_han_mac_dinh').setDescription('Giới hạn người mặc định (0–99)').setMinValue(0).setMaxValue(99)),
  );

export async function execute(interaction) {
  if (!interaction.guild || !interaction.member) {
    return interaction.reply({ content: '❌ Lệnh `/voice` chỉ dùng trong máy chủ Discord.', ephemeral: true });
  }

  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ ephemeral: true });

  try {
    // Admin commands
    if (sub === 'setup') {
      if (!isTempVoiceAdmin(interaction.member)) {
        return interaction.editReply({ content: '⛔ Chỉ Quản trị viên (Administrator) mới có quyền dùng `/voice setup`.' });
      }
      const interfaceCh = interaction.options.getChannel('kenh_interface');
      const categoryCh = interaction.options.getChannel('danh_muc');
      const forceRepost = Boolean(interaction.options.getBoolean('dang_lai'));

      const { interfaceChannel, creatorChannel } = await ensureTempVoiceSetup(
        interaction.guild,
        interaction.client,
        {
          interfaceChannelId: interfaceCh?.id,
          categoryId: categoryCh?.id,
          forceRepost,
        },
      );
      const missingPerms = getPermissionsCheckSummary(interaction.guild);
      const warnText = missingPerms.length
        ? `\n⚠️ Bot đang thiếu quyền: \`${missingPerms.join(', ')}\`.`
        : '';

      return interaction.editReply({
        content: [
          '✅ **Đã thiết lập hệ thống TempVoice hoàn tất!**',
          `• Kênh tạo phòng tự động: <#${creatorChannel.id}>`,
          `• Bảng điều khiển (15 nút): <#${interfaceChannel.id}>`,
          warnText,
        ].filter(Boolean).join('\n'),
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'config') {
      if (!isTempVoiceAdmin(interaction.member)) {
        return interaction.editReply({ content: '⛔ Chỉ Quản trị viên (Administrator) mới có quyền dùng `/voice config`.' });
      }
      const patch = {};
      const enabled = interaction.options.getBoolean('bat_tat');
      const creatorName = interaction.options.getString('ten_tao_phong');
      const template = interaction.options.getString('mau_ten');
      const defaultLimit = interaction.options.getInteger('gioi_han_mac_dinh');
      if (enabled !== null) patch.enabled = enabled;
      if (creatorName !== null) patch.creatorChannelName = creatorName;
      if (template !== null) patch.defaultRoomTemplate = template;
      if (defaultLimit !== null) patch.defaultUserLimit = defaultLimit;

      const updated = await updateGuildVoiceSettings(interaction.guildId, patch);
      return interaction.editReply({
        content: [
          '✅ **Cấu hình TempVoice hiện tại:**',
          `• Trạng thái: **${updated.enabled ? '🟢 Đang bật' : '🔴 Đang tắt'}**`,
          `• Kênh tạo phòng: \`${updated.creatorChannelName}\` (${updated.creatorChannelId ? `<#${updated.creatorChannelId}>` : 'Chưa tạo'})`,
          `• Mẫu tên phòng: \`${updated.defaultRoomTemplate}\``,
          `• Giới hạn mặc định: **${updated.defaultUserLimit === 0 ? 'Không giới hạn' : `${updated.defaultUserLimit} người`}**`,
        ].join('\n'),
        allowedMentions: { parse: [] },
      });
    }

    // User preference command (works outside voice channel)
    if (sub === 'reset') {
      const res = await resetUserPrefs(interaction.guildId, interaction.user.id);
      return interaction.editReply({ content: res.message, allowedMentions: { parse: [] } });
    }

    // Room-member commands
    const ctx = await findMemberTempRoom(interaction.member);
    if (!ctx) {
      return interaction.editReply({ content: 'ℹ️ Bạn cần vào một **phòng Voice tạm thời** trước khi sử dụng lệnh này.' });
    }

    if (sub === 'info') {
      return interaction.editReply({
        embeds: [buildRoomInfoEmbed(ctx.channel, ctx.room)],
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'claim') {
      const res = await claimRoom(ctx.channel, ctx.room, interaction.member);
      return interaction.editReply({ content: res.message, allowedMentions: { parse: [] } });
    }

    // Owner-only commands
    const auth = assertRoomOwner(interaction.member, ctx.room);
    if (!auth.ok) {
      return interaction.editReply({ content: auth.message, allowedMentions: { parse: [] } });
    }

    let res;
    switch (sub) {
      case 'name':
        res = await renameRoom(ctx.channel, ctx.room, interaction.options.getString('ten', true), ctx.config);
        break;
      case 'limit':
        res = await setRoomLimit(ctx.channel, ctx.room, interaction.options.getInteger('so_luong', true), ctx.config);
        break;
      case 'bitrate':
        res = await setRoomBitrate(ctx.channel, ctx.room, interaction.options.getInteger('kbps', true), ctx.config);
        break;
      case 'lock':
        res = await applyPrivacyMode(ctx.channel, ctx.room, 'lock');
        break;
      case 'unlock':
        res = await applyPrivacyMode(ctx.channel, ctx.room, 'unlock');
        break;
      case 'hide':
        res = await applyPrivacyMode(ctx.channel, ctx.room, 'invisible');
        break;
      case 'show':
        res = await applyPrivacyMode(ctx.channel, ctx.room, 'visible');
        break;
      case 'waiting':
        res = await toggleWaitingRoom(ctx.channel, ctx.room, ctx.config);
        break;
      case 'chat':
        res = await openOrCreatePrivateChat(ctx.channel, ctx.room, ctx.config);
        break;
      case 'trust':
        res = await trustUsers(ctx.channel, ctx.room, [interaction.options.getUser('nguoi_dung', true).id], ctx.config);
        break;
      case 'untrust':
        res = await untrustUsers(ctx.channel, ctx.room, [interaction.options.getUser('nguoi_dung', true).id], ctx.config);
        break;
      case 'block':
        res = await blockUsers(ctx.channel, ctx.room, [interaction.options.getUser('nguoi_dung', true).id], ctx.config);
        break;
      case 'unblock':
        res = await unblockUsers(ctx.channel, ctx.room, [interaction.options.getUser('nguoi_dung', true).id], ctx.config);
        break;
      case 'kick':
        res = await kickMember(ctx.channel, ctx.room, interaction.options.getUser('nguoi_dung', true).id);
        break;
      case 'invite':
        res = await inviteUsers(ctx.channel, ctx.room, [interaction.options.getUser('nguoi_dung', true).id], interaction.member);
        break;
      case 'region':
        res = await setRoomRegion(ctx.channel, ctx.room, interaction.options.getString('vung', true), ctx.config);
        break;
      case 'transfer':
        res = await transferRoom(ctx.channel, ctx.room, interaction.options.getUser('nguoi_dung', true).id);
        break;
      case 'delete':
        res = await deleteRoom(interaction.guild, ctx.config, ctx.roomId);
        break;
      default:
        res = { message: `❌ Subcommand không được hỗ trợ: \`${sub}\`.` };
    }

    return interaction.editReply({ content: res.message, allowedMentions: { parse: [] } });
  } catch (err) {
    logger?.error?.(`[VoiceCommand] Lỗi /voice ${sub}: ${err.message}`);
    return interaction.editReply({
      content: `❌ Lỗi thực thi \`/voice ${sub}\`: ${err.message}`,
      allowedMentions: { parse: [] },
    });
  }
}

export default { data, execute };
