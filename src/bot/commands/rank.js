import { SlashCommandBuilder } from 'discord.js';
import { getChatLevelProfile, getConfig } from '../utils/api.js';
import { profileEmbed, sendLevelPayload, withRankCard } from '../ui/level-presentation.js';

export const data = new SlashCommandBuilder()
  .setName('rank')
  .setDescription('Xem thứ hạng chat của bạn hoặc một thành viên')
  .addUserOption((option) => option.setName('user').setDescription('Thành viên cần xem'));

async function rankPayload(user) {
  const [profile, response] = await Promise.all([getChatLevelProfile(user.id), getConfig()]);
  return {
    profile,
    stats: profile?.stats || null,
    position: Number.isInteger(profile?.position) && profile.position > 0 ? profile.position : null,
    config: (response?.data || response || {}).chatLevelConfig || {},
  };
}

async function rankMessage(user, guildName, memberRoleIds = []) {
  const { profile, stats, position, config } = await rankPayload(user);
  const embed = profileEmbed(user, profile, { position, config, rank: true, memberRoleIds, stats });
  return withRankCard(embed, user, profile, { position, config, guildName, stats });
}

export async function execute(interaction) {
  const user = interaction.options.getUser('user') || interaction.user;
  await interaction.deferReply();
  const member = user.id === interaction.user?.id
    ? interaction.member
    : await interaction.guild?.members?.fetch?.(user.id).catch(() => null);
  const roleIds = [...(member?.roles?.cache?.keys?.() || [])];
  await sendLevelPayload((body) => interaction.editReply(body), await rankMessage(user, interaction.guild?.name, roleIds));
}

export async function executePrefix(message, target = message.mentions.users.first() || message.author) {
  const member = target.id === message.author?.id
    ? message.member
    : await message.guild?.members?.fetch?.(target.id).catch(() => null);
  const roleIds = [...(member?.roles?.cache?.keys?.() || [])];
  await sendLevelPayload((body) => message.reply(body), await rankMessage(target, message.guild?.name, roleIds));
}
