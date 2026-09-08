import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { getChatLeaderboard } from '../utils/api.js';
import { quietMentions } from '../ui/level-presentation.js';

const format = new Intl.NumberFormat('vi-VN');
const podium = ['🥇', '🥈', '🥉'];

export const data = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('Xem bảng xếp hạng chat')
  .addIntegerOption((option) => option.setName('limit').setDescription('Số hạng (1-20)').setMinValue(1).setMaxValue(20));

export function leaderboardEmbed(rows) {
  const lines = rows.map((row, index) => {
    const position = Number.isInteger(row.position) && row.position > 0 ? row.position : index + 1;
    const badge = podium[position - 1] || `**#${format.format(position)}**`;
    return `${badge} <@${row.userId}>  •  Lv **${format.format(row.level)}**  •  **${format.format(row.totalExperience)} XP**`;
  });
  return new EmbedBuilder()
    .setColor(0x57F287)
    .setAuthor({ name: 'LEVEL CHAT • Bảng xếp hạng cộng đồng' })
    .setTitle('🏆 Chat Leaderboard')
    .setDescription(lines.length ? lines.join('\n') : 'Chưa có hoạt động XP hợp lệ.')
    .setFooter({ text: 'Xếp theo level, tổng XP và thời điểm đạt mốc' })
    .setTimestamp();
}

export async function execute(interaction) {
  const limit = interaction.options.getInteger('limit') || 10;
  await interaction.deferReply();
  await interaction.editReply({ embeds: [leaderboardEmbed(await getChatLeaderboard(limit))], allowedMentions: quietMentions });
}

export async function executePrefix(message, limit = 10) {
  await message.reply({ embeds: [leaderboardEmbed(await getChatLeaderboard(Math.min(20, Math.max(1, limit))))], allowedMentions: quietMentions });
}
