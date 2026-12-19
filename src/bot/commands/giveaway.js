import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';

/**
 * Chuyển đổi chuỗi thời lượng kiểu GiveawayBot ("10m", "2h", "1d", "3d", "45") sang số phút
 */
export function parseDurationToMinutes(raw) {
  const str = String(raw || '').trim().toLowerCase();
  if (!str) return 60;
  const match = /^(\d+)\s*(m|min|p|phut|h|hr|g|gio|d|day|ngay)?$/i.exec(str);
  if (!match) return 60;
  const val = Math.max(1, Number.parseInt(match[1], 10) || 60);
  const unit = (match[2] || 'm').toLowerCase();
  if (unit.startsWith('d') || unit.startsWith('n')) return Math.min(43_200, val * 1440);
  if (unit.startsWith('h') || unit.startsWith('g')) return Math.min(43_200, val * 60);
  return Math.min(43_200, val);
}

export const data = new SlashCommandBuilder()
  .setName('giveaway')
  .setDescription('🎉 Quản lý sự kiện Giveaway quay thưởng tự động (Start / End / Reroll)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('start')
      .setDescription('🎉 Bắt đầu một sự kiện Giveaway mới ngay tại kênh này')
      .addStringOption((opt) =>
        opt.setName('prize').setDescription('Tên phần thưởng (VD: Rank VIP 30 Ngày + 500.000 Xu)').setRequired(true)
      )
      .addStringOption((opt) =>
        opt.setName('duration').setDescription('Thời lượng (VD: 15m, 1h, 6h, 1d, 3d)').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('winners').setDescription('Số người trúng giải (mặc định: 1)').setMinValue(1).setMaxValue(50)
      )
      .addStringOption((opt) =>
        opt.setName('cluster').setDescription('Cụm máy chủ áp dụng (VD: Skyblock, Survival, Toàn Server)')
      )
      .addIntegerOption((opt) =>
        opt.setName('min_level').setDescription('Yêu cầu Level Chat tối thiểu để chống clone (mặc định: 0)').setMinValue(0)
      )
      .addIntegerOption((opt) =>
        opt.setName('bonus_exp').setDescription('EXP Discord tự động thưởng thêm cho người trúng').setMinValue(0)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('end')
      .setDescription('⏹️ Kết thúc sớm và quay số trao giải ngay lập tức')
      .addStringOption((opt) =>
        opt.setName('id').setDescription('ID đầy đủ của Giveaway (hoặc để trống sẽ lấy Giveaway mới nhất)').setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('reroll')
      .setDescription('🎲 Quay lại người trúng giải mới (Reroll)')
      .addStringOption((opt) =>
        opt.setName('id').setDescription('ID đầy đủ của Giveaway (hoặc để trống sẽ lấy Giveaway vừa kết thúc)').setRequired(false)
      )
      .addIntegerOption((opt) =>
        opt.setName('count').setDescription('Số lượng người muốn quay lại (mặc định: 1)').setMinValue(1).setMaxValue(20)
      )
  );

export async function execute(interaction) {
  const sub = interaction.options.getSubcommand();
  await interaction.deferReply({ ephemeral: true });

  try {
    if (sub === 'start') {
      const prize = interaction.options.getString('prize', true);
      const durationStr = interaction.options.getString('duration', true);
      const winnerCount = interaction.options.getInteger('winners') || 1;
      const cluster = interaction.options.getString('cluster') || 'Toàn Server';
      const minChatLevel = interaction.options.getInteger('min_level') || 0;
      const rewardExperience = interaction.options.getInteger('bonus_exp') || 0;
      const durationMinutes = parseDurationToMinutes(durationStr);

      const resp = await apiClient.post('/api/community/giveaways', {
        guildId: interaction.guildId || process.env.GUILD_ID || 'global',
        title: prize,
        cluster,
        winnerCount,
        durationMinutes,
        minChatLevel,
        rewardExperience,
        discordChannelId: interaction.channelId,
        hostId: interaction.user.id,
        hostName: interaction.user.displayName || interaction.user.username || 'Admin',
      });

      const created = resp.data?.data;
      await interaction.editReply({
        content: `✅ **Đã khởi tạo và đăng sự kiện Giveaway thành công!**\n• **Mã Giveaway:** \`${created?.id}\`\n• **Phần thưởng:** ${prize} (${winnerCount} giải)\n• **Thời lượng:** ${durationMinutes} phút`,
      });
      return;
    }

    if (sub === 'end') {
      let targetId = interaction.options.getString('id')?.trim();
      if (!targetId) {
        const listResp = await apiClient.get('/api/community/giveaways?status=ACTIVE');
        const activeList = listResp.data?.data || [];
        targetId = activeList[0]?.id;
      }
      if (!targetId) {
        await interaction.editReply({ content: '❌ Không tìm thấy sự kiện Giveaway nào đang diễn ra để kết thúc.' });
        return;
      }

      const resp = await apiClient.post(`/api/community/giveaways/${encodeURIComponent(targetId)}/draw`, {});
      const drawn = resp.data?.data;
      await interaction.editReply({
        content: `🎊 **Đã kết thúc và quay thưởng thành công Giveaway:** **${drawn?.title || targetId}**! Kết quả đã được công bố trên kênh.`,
      });
      return;
    }

    if (sub === 'reroll') {
      let targetId = interaction.options.getString('id')?.trim();
      const count = interaction.options.getInteger('count') || 1;
      if (!targetId) {
        const listResp = await apiClient.get('/api/community/giveaways?status=ENDED');
        const endedList = listResp.data?.data || [];
        targetId = endedList[0]?.id;
      }
      if (!targetId) {
        await interaction.editReply({ content: '❌ Không tìm thấy sự kiện Giveaway nào đã kết thúc để Reroll.' });
        return;
      }

      const resp = await apiClient.post(`/api/community/giveaways/${encodeURIComponent(targetId)}/reroll`, { count });
      const newWinners = resp.data?.newWinners || [];
      const names = newWinners.map((w) => `<@${w.userId}>`).join(', ');
      await interaction.editReply({
        content: `🎲 **Đã Reroll thành công!** Người trúng giải mới: ${names || 'Không có'}`,
      });
    }
  } catch (error) {
    logger.error('[GiveawayCmd] Lỗi thực thi lệnh /giveaway:', error.message);
    const msg = error.response?.data?.message || 'Không thể thực hiện lệnh Giveaway lúc này.';
    await interaction.editReply({ content: `❌ ${msg}` });
  }
}
