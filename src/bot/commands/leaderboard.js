import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { getChatLeaderboard } from '../utils/api.js';
import { quietMentions } from '../ui/level-presentation.js';
import { getRankTier } from '../../services/chatLevelService.js';

const format = new Intl.NumberFormat('vi-VN');
const podium = ['🥇', '🥈', '🥉'];

export const data = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('Xem bảng xếp hạng chat')
  .addIntegerOption((option) => option.setName('limit').setDescription('Số hạng (1-20)').setMinValue(1).setMaxValue(20))
  .addStringOption((option) => option
    .setName('ky')
    .setDescription('Khoảng thời gian xếp hạng')
    .addChoices(
      { name: 'Tổng tích lũy (Tất cả)', value: 'all' },
      { name: 'Tuần này (7 ngày gần nhất)', value: 'week' },
    ));

export function leaderboardEmbed(rows, period = 'all') {
  const isWeek = period === 'week';
  const lines = rows.map((row, index) => {
    const position = Number.isInteger(row.position) && row.position > 0 ? row.position : index + 1;
    const badge = podium[position - 1] || `**#${format.format(position)}**`;
    const tier = getRankTier(row.level);
    if (isWeek) {
      return `${badge} <@${row.userId}>  •  **+${format.format(row.weeklyExperience || 0)} XP** (${format.format(row.weeklyMessages || 0)} tin)  •  ${tier.emoji} Lv **${format.format(row.level)}**`;
    }
    return `${badge} <@${row.userId}>  •  ${tier.emoji} Lv **${format.format(row.level)}**  •  **${format.format(row.totalExperience)} XP**`;
  });
  return new EmbedBuilder()
    .setColor(isWeek ? 0x38BDF8 : 0x57F287)
    .setAuthor({ name: isWeek ? 'LEVEL CHAT • Bảng xếp hạng 7 ngày gần nhất' : 'LEVEL CHAT • Bảng xếp hạng cộng đồng' })
    .setTitle(isWeek ? '🔥 Top Chat Tuần Này' : '🏆 Chat Leaderboard')
    .setDescription(lines.length ? lines.join('\n') : 'Chưa có hoạt động XP hợp lệ trong kỳ này.')
    .setFooter({ text: isWeek ? 'Xếp theo tổng XP kiếm được trong 7 ngày qua' : 'Xếp theo level, tổng XP và thời điểm đạt mốc' })
    .setTimestamp();
}

export async function execute(interaction) {
  const limit = interaction.options.getInteger('limit') || 10;
  const period = interaction.options.getString('ky') === 'week' ? 'week' : 'all';
  await interaction.deferReply();
  await interaction.editReply({ embeds: [leaderboardEmbed(await getChatLeaderboard(limit, period), period)], allowedMentions: quietMentions });
}

export async function executePrefix(message, limit = 10, period = 'all') {
  const safePeriod = period === 'week' ? 'week' : 'all';
  await message.reply({ embeds: [leaderboardEmbed(await getChatLeaderboard(Math.min(20, Math.max(1, limit)), safePeriod), safePeriod)], allowedMentions: quietMentions });
}
