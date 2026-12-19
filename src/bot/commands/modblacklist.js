import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
} from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import { replyWithComponentsV2 } from '../handlers/communityInteractionHandler.js';

export const data = new SlashCommandBuilder()
  .setName('mod')
  .setDescription('🛡️ Hệ thống Mod Blacklist & Tra cứu Mod/Client hợp lệ trên Server')
  .addSubcommand((sub) =>
    sub
      .setName('check')
      .setDescription('🔎 Tra cứu nhanh trạng thái Cấm / Có điều kiện / Cho phép của 1 Mod hoặc Client')
      .addStringOption((opt) =>
        opt
          .setName('ten')
          .setDescription('Tên Mod hoặc Client cần tra cứu (VD: Meteor Client, Litematica, Xaero, OptiFine)')
          .setRequired(true)
          .setAutocomplete(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('panel')
      .setDescription('🛡️ [Admin] Đăng hoặc cập nhật bảng Mod Blacklist (Components V2 nút liền khung) vào kênh/thread')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Kênh hoặc Thread Discord hiển thị bảng Mod Blacklist (mặc định là kênh/thread hiện tại)')
          .addChannelTypes(
            ChannelType.GuildText,
            ChannelType.GuildAnnouncement,
            ChannelType.PublicThread,
            ChannelType.PrivateThread,
            ChannelType.AnnouncementThread
          )
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('add')
      .setDescription('➕ [Admin] Thêm hoặc cập nhật 1 Mod/Client vào danh sách và đồng bộ bảng tự động')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Tên hiển thị (VD: Meteor Client, Litematica)').setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('status')
          .setDescription('Trạng thái cho phép')
          .setRequired(true)
          .addChoices(
            { name: '⛔ CẤM (BANNED)', value: 'BANNED' },
            { name: '⚠️ CÓ ĐIỀU KIỆN (CONDITIONAL)', value: 'CONDITIONAL' },
            { name: '✅ CHO PHÉP (ALLOWED)', value: 'ALLOWED' }
          )
      )
      .addStringOption((opt) =>
        opt
          .setName('category')
          .setDescription('Phân loại Mod / Client')
          .setRequired(true)
          .addChoices(
            { name: '💻 Hack Client', value: 'HACK_CLIENT' },
            { name: '⚙️ Module Hack', value: 'HACK_MODULE' },
            { name: '🧩 Mod thông thường / Tối ưu', value: 'MOD' }
          )
      )
      .addStringOption((opt) =>
        opt.setName('reason').setDescription('Lý do cấm hoặc điều kiện sử dụng').setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('punishment')
          .setDescription('Hình thức xử lý (mặc định: Ban 1–3 ngày tùy bằng chứng và mức độ.)')
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName('aliases')
          .setDescription('Các từ khóa tìm kiếm phụ cách nhau bởi dấu phẩy (VD: meteor, meteorclient)')
          .setRequired(false)
      )
  );

export async function autocomplete(interaction) {
  try {
    const focused = interaction.options.getFocused() || '';
    const guildId = interaction.guildId || process.env.GUILD_ID || 'global';
    const resp = await apiClient.get('/api/community/mod-blacklist', {
      params: { guildId, search: focused },
    });
    const entries = resp.data?.data?.entries || [];
    const statusIcon = { BANNED: '⛔', CONDITIONAL: '⚠️', ALLOWED: '✅' };
    const choices = entries.slice(0, 25).map((e) => ({
      name: `${statusIcon[e.status] || '•'} ${e.name} (${e.status === 'BANNED' ? 'CẤM' : e.status === 'CONDITIONAL' ? 'CÓ ĐIỀU KIỆN' : 'CHO PHÉP'})`.slice(0, 100),
      value: e.name,
    }));
    await interaction.respond(choices);
  } catch {
    await interaction.respond([]).catch(() => {});
  }
}

export async function execute(interaction) {
  const sub = interaction.options.getSubcommand();
  const guildId = interaction.guildId || process.env.GUILD_ID || 'global';

  if (sub === 'check') {
    const query = interaction.options.getString('ten', true).trim();
    try {
      const resp = await apiClient.post('/api/community/mod-blacklist/lookup', {
        guildId,
        query,
      });
      const v2Payload = resp.data?.data?.v2Payload;
      if (v2Payload) {
        await replyWithComponentsV2(interaction, v2Payload);
        return;
      }
      await interaction.reply({ content: '❌ Không tìm thấy dữ liệu tra cứu.', ephemeral: true });
    } catch (error) {
      logger.error('[/mod check] Lỗi:', error.message);
      await interaction.reply({
        content: '❌ Không thể thực hiện tra cứu Mod lúc này.',
        ephemeral: true,
      }).catch(() => {});
    }
    return;
  }

  // Các lệnh quản trị bên dưới yêu cầu quyền ManageGuild hoặc Administrator
  if (
    !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) &&
    !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  ) {
    await interaction.reply({
      content: '❌ Bạn cần quyền **Quản lý Máy chủ (Manage Server)** để sử dụng lệnh quản trị Mod Blacklist!',
      ephemeral: true,
    });
    return;
  }

  if (sub === 'panel') {
    const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
    await interaction.deferReply({ ephemeral: true });
    try {
      const resp = await apiClient.post('/api/community/mod-blacklist/publish', {
        guildId,
        channelId: targetChannel.id,
      });
      const data = resp.data?.data;
      await interaction.editReply({
        content: `✅ **Đã đăng bảng Mod Blacklist & Tra cứu Mod (Components V2 - Nút liền khung)** tại kênh <#${targetChannel.id}>!\n• Tổng số mục: **${data?.totalEntries || 59}** mục.\n• Mọi thay đổi danh sách trên Web Dashboard hoặc qua \`/mod add\` sẽ tự động đồng bộ vào bảng này.`,
      });
    } catch (error) {
      const msg = error.response?.data?.message || error.message;
      await interaction.editReply({ content: `❌ **Lỗi đăng bảng Mod Blacklist:** ${msg}` });
    }
    return;
  }

  if (sub === 'add') {
    await interaction.deferReply({ ephemeral: true });
    const name = interaction.options.getString('name', true).trim();
    const status = interaction.options.getString('status', true);
    const category = interaction.options.getString('category', true);
    const reason = interaction.options.getString('reason', true).trim();
    const punishment =
      interaction.options.getString('punishment')?.trim() || 'Ban 1–3 ngày tùy bằng chứng và mức độ.';
    const aliases = interaction.options.getString('aliases')?.trim() || '';

    try {
      const resp = await apiClient.post('/api/community/mod-blacklist/entries', {
        guildId,
        name,
        status,
        category,
        reason,
        punishment,
        aliases,
        createdBy: interaction.user.username,
      });
      const entry = resp.data?.data;
      const synced = resp.data?.syncInfo?.synced;
      await interaction.editReply({
        content: [
          `✅ **Đã lưu mục Mod/Client thành công!**`,
          `• **Tên:** \`${entry?.name}\` (${entry?.status})`,
          `• **Lý do / Điều kiện:** ${entry?.reason}`,
          `• **Xử lý:** ${entry?.punishment}`,
          synced ? '• 🔄 Đã tự động cập nhật trực tiếp lên bảng Mod Blacklist trên Discord!' : '',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    } catch (error) {
      const msg = error.response?.data?.message || error.message;
      await interaction.editReply({ content: `❌ **Lỗi lưu Mod/Client:** ${msg}` });
    }
  }
}
