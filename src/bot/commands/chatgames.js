import { EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { getChatGameLeaderboard, getChatGameProfile, getConfig, updateChatGamesConfig } from '../utils/api.js';
import { CHAT_GAME_CATEGORIES, categoryMeta } from '../../services/chatGameService.js';
import { normalizeChatLevelConfig } from '../../services/chatLevelService.js';
import { quietMentions } from '../ui/level-presentation.js';

const format = new Intl.NumberFormat('vi-VN');
const podium = ['🥇', '🥈', '🥉'];

export const data = new SlashCommandBuilder()
  .setName('chatgames')
  .setDescription('ChatGames — trả lời nhanh nhận EXP')
  .addSubcommand((subcommand) => subcommand.setName('help').setDescription('Cách chơi, kênh chơi và phần thưởng'))
  .addSubcommand((subcommand) => subcommand
    .setName('leaderboard')
    .setDescription('Xem bảng xếp hạng trả lời nhanh')
    .addIntegerOption((option) => option.setName('limit').setDescription('Số hạng (1-20)').setMinValue(1).setMaxValue(20)))
  .addSubcommand((subcommand) => subcommand.setName('me').setDescription('Xem thành tích ChatGames của bạn'))
  .addSubcommand((subcommand) => subcommand
    .setName('config')
    .setDescription('Quản lý ChatGames (admin)')
    .addBooleanOption((option) => option.setName('enabled').setDescription('Bật hoặc tắt ChatGames'))
    .addIntegerOption((option) => option.setName('min-minutes').setDescription('Khoảng chờ tối thiểu (phút)').setMinValue(1).setMaxValue(1440))
    .addIntegerOption((option) => option.setName('max-minutes').setDescription('Khoảng chờ tối đa (phút)').setMinValue(1).setMaxValue(1440))
    .addIntegerOption((option) => option.setName('answer-seconds').setDescription('Thời gian trả lời (giây)').setMinValue(10).setMaxValue(600))
    .addIntegerOption((option) => option.setName('bonus-min').setDescription('EXP thưởng tối thiểu').setMinValue(1).setMaxValue(1000))
    .addIntegerOption((option) => option.setName('bonus-max').setDescription('EXP thưởng tối đa').setMinValue(1).setMaxValue(1000))
    .addChannelOption((option) => option.setName('channel').setDescription('Kênh chơi (mặc định #chat-chung)').addChannelTypes(0))
    .addStringOption((option) => option.setName('category').setDescription('Chủ đề câu hỏi').addChoices(
      { name: 'Tất cả chủ đề', value: 'all' },
      ...Object.entries(CHAT_GAME_CATEGORIES).map(([value, meta]) => ({ name: meta.label, value })),
    ))
    .addIntegerOption((option) => option.setName('max-attempts').setDescription('Số lượt trả lời mỗi người (1-30)').setMinValue(1).setMaxValue(30))
    .addIntegerOption((option) => option.setName('cooldown-seconds').setDescription('Khoảng cách giữa hai lượt (0-30 giây)').setMinValue(0).setMaxValue(30))
    .addIntegerOption((option) => option.setName('no-repeat').setDescription('Số câu gần nhất cần tránh lặp (0-100)').setMinValue(0).setMaxValue(100))
    .addBooleanOption((option) => option.setName('verified-only').setDescription('Yêu cầu role xác minh đã cấu hình'))
    .addBooleanOption((option) => option.setName('show-answer').setDescription('Hiện đáp án khi vòng chơi kết thúc')));

function canManage(interaction, config) {
  return interaction.member?.permissions?.has(PermissionFlagsBits.Administrator)
    || (config.adminRoleIds || []).some((roleId) => interaction.member?.roles?.cache?.has(roleId));
}

function formatMs(ms) {
  return Number.isFinite(ms) ? `${format.format(ms)} ms` : '—';
}

export function helpEmbed(games) {
  const channel = games.channelId ? `<#${games.channelId}>` : `#${games.fallbackChannelName}`;
  return new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle('🎮 Cách chơi ChatGames')
    .setDescription(`Chờ câu hỏi tại ${channel}, rồi gõ đáp án ngay trong kênh.\nNgười đúng đầu tiên nhận **+${games.bonusExperienceMin}–${games.bonusExperienceMax} EXP**.`)
    .addFields(
      { name: '⏳ Nhịp chơi', value: `${games.intervalMinMinutes}–${games.intervalMaxMinutes} phút sau mỗi vòng · ${games.answerWindowSeconds} giây trả lời` },
      { name: '💬 Quy tắc', value: `${games.maxAttemptsPerUser} lượt/người/vòng · cách nhau ${games.attemptCooldownSeconds} giây.\nĐáp án chữ có thể gõ có dấu hoặc không dấu.${games.requireVerifiedRole ? '\nCần role xác minh nếu máy chủ đã cấu hình.' : ''}` },
      { name: '📚 Chủ đề', value: games.categories.map((category) => `${categoryMeta(category).emoji} ${categoryMeta(category).label}`).join(' · ') },
      { name: '🏆 Thành tích', value: '`/chatgames me` · `/chatgames leaderboard`' },
    )
    .setFooter({ text: games.enabled ? 'ChatGames đang bật' : 'ChatGames đang tắt' });
}

export function configEmbed(games) {
  return new EmbedBuilder()
    .setColor(games.enabled ? 0x57F287 : 0x95A5A6)
    .setTitle('⚙️ Cấu hình ChatGames')
    .setDescription(`**${games.enabled ? 'Đang bật' : 'Đang tắt'}** · ${games.channelId ? `<#${games.channelId}>` : `#${games.fallbackChannelName}`}`)
    .addFields(
      { name: '⏳ Chu kỳ / thời gian trả lời', value: `${games.intervalMinMinutes}–${games.intervalMaxMinutes} phút / ${games.answerWindowSeconds} giây` },
      { name: '✨ Phần thưởng', value: `+${games.bonusExperienceMin}–${games.bonusExperienceMax} EXP`, inline: true },
      { name: '💬 Lượt / khoảng cách', value: `${games.maxAttemptsPerUser} lượt / ${games.attemptCooldownSeconds} giây`, inline: true },
      { name: '📚 Chủ đề', value: games.categories.map((category) => categoryMeta(category).label).join(' · ') },
      { name: '🛡️ Quy tắc', value: `Tránh ${games.noRepeatWindow} câu gần nhất · ${games.requireVerifiedRole ? 'Yêu cầu xác minh' : 'Không yêu cầu xác minh'} · ${games.announceExpiredAnswer ? 'Hiện đáp án cuối vòng' : 'Ẩn đáp án cuối vòng'}` },
    );
}

export function leaderboardEmbed(rows) {
  const lines = rows.map((row, index) => {
    const badge = podium[index] || `**#${format.format(row.position || index + 1)}**`;
    const average = row.averageResponseMs == null ? '—' : formatMs(row.averageResponseMs);
    return `${badge} <@${row.userId}>  •  **${format.format(row.wins)} lần thắng**\n↳ ⚡ Nhanh nhất: **${formatMs(row.fastestResponseMs)}** · TB: **${average}**`;
  });
  return new EmbedBuilder()
    .setColor(0xFEE75C)
    .setAuthor({ name: 'CHATGAMES • Bảng xếp hạng tốc độ' })
    .setTitle('🏆 Ai nhanh nhất?')
    .setDescription(lines.length ? lines.join('\n') : 'Chưa có ai thắng câu hỏi nào. Hãy chờ câu hỏi tiếp theo nhé! 🎮')
    .setFooter({ text: 'Trả lời đúng đầu tiên để ghi tên lên bảng vàng!' })
    .setTimestamp();
}

function profileEmbed(user, profile) {
  const recent = (profile?.recentWins || []).map((win) => `${categoryMeta(win.category).emoji} ${categoryMeta(win.category).label} · ${formatMs(win.responseMs)}`);
  return new EmbedBuilder()
    .setColor(0x57F287)
    .setAuthor({ name: `${user.displayName || user.username} • ChatGames`, iconURL: user.displayAvatarURL?.() })
    .setTitle('🎮 Thành tích ChatGames')
    .setDescription(profile ? `Bạn đã chiến thắng **${format.format(profile.wins)}** câu hỏi. Tiếp tục luyện tốc độ nhé!` : 'Bạn chưa có chiến thắng nào. Cơ hội đầu tiên có thể đến bất cứ lúc nào!')
    .addFields(
      { name: '🏆 Chiến thắng', value: profile ? format.format(profile.wins) : '0', inline: true },
      { name: '⚡ Nhanh nhất', value: formatMs(profile?.fastestResponseMs), inline: true },
      { name: '📊 Tốc độ trung bình', value: formatMs(profile?.averageResponseMs), inline: true },
      { name: '🕘 5 lần gần nhất', value: recent.length ? recent.join('\n') : 'Chưa có dữ liệu', inline: false },
    )
    .setFooter({ text: 'ChatGames • Minecraft · Việt Nam · Toán nhanh' })
    .setTimestamp();
}

export async function execute(interaction) {
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'help') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const response = await getConfig();
    const current = response?.data || response || {};
    const games = normalizeChatLevelConfig(current.chatLevelConfig).chatGames;
    return interaction.editReply({ embeds: [helpEmbed(games)], allowedMentions: quietMentions });
  }
  if (subcommand === 'leaderboard') {
    await interaction.deferReply();
    const rows = await getChatGameLeaderboard(interaction.options.getInteger('limit') || 10);
    return interaction.editReply({ embeds: [leaderboardEmbed(rows)], allowedMentions: quietMentions });
  }
  if (subcommand === 'me') {
    await interaction.deferReply();
    const profile = await getChatGameProfile(interaction.user.id);
    return interaction.editReply({ embeds: [profileEmbed(interaction.user, profile)], allowedMentions: quietMentions });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const configResponse = await getConfig();
  const current = configResponse?.data || configResponse || {};
  const games = normalizeChatLevelConfig(current.chatLevelConfig).chatGames;
  if (!canManage(interaction, current.chatLevelConfig || {})) return interaction.editReply('❌ Bạn cần quyền Administrator hoặc role quản trị Level Chat.');
  const patch = {};
  const optionMap = [
    ['enabled', 'getBoolean', 'enabled'],
    ['min-minutes', 'getInteger', 'intervalMinMinutes'], ['max-minutes', 'getInteger', 'intervalMaxMinutes'],
    ['answer-seconds', 'getInteger', 'answerWindowSeconds'],
    ['bonus-min', 'getInteger', 'bonusExperienceMin'], ['bonus-max', 'getInteger', 'bonusExperienceMax'],
    ['max-attempts', 'getInteger', 'maxAttemptsPerUser'], ['cooldown-seconds', 'getInteger', 'attemptCooldownSeconds'],
    ['no-repeat', 'getInteger', 'noRepeatWindow'], ['verified-only', 'getBoolean', 'requireVerifiedRole'],
    ['show-answer', 'getBoolean', 'announceExpiredAnswer'],
  ];
  for (const [name, getter, key] of optionMap) {
    const value = interaction.options[getter](name);
    if (value !== null) patch[key] = value;
  }
  const category = interaction.options.getString('category');
  if (category) patch.categories = category === 'all' ? Object.keys(CHAT_GAME_CATEGORIES) : [category];
  const channel = interaction.options.getChannel('channel');
  if (channel) patch.channelId = channel.id;
  if (!Object.keys(patch).length) return interaction.editReply({ embeds: [configEmbed(games)], allowedMentions: quietMentions });
  try {
    normalizeChatLevelConfig({ ...current.chatLevelConfig, chatGames: { ...games, ...patch } });
  } catch (error) {
    return interaction.editReply({ content: `❌ ${error.message}`, allowedMentions: quietMentions });
  }
  const updated = await updateChatGamesConfig(patch);
  return interaction.editReply({ content: '✅ Đã cập nhật ChatGames.', embeds: [configEmbed(updated)], allowedMentions: quietMentions });
}
