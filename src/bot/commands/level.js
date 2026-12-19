import { ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import {
  addChatExperience,
  calculateMemberMultiplier,
  getHappyHourStatus,
  normalizeChatLevelConfig,
  RANK_TIERS,
  setChatLevel,
  totalExperienceAtLevel,
} from '../../services/chatLevelService.js';
import apiClient, { clearConfigCache, getChatLeaderboard, getChatLevelProfile, getChatRewardGrants, getConfig, retryChatRewardGrant } from '../utils/api.js';
import { profileEmbed, quietMentions, sendLevelPayload, withRankCard } from '../ui/level-presentation.js';
import { buildBotActorHeaders } from '../services/changelogStudioService.js';
import { leaderboardEmbed } from './leaderboard.js';

const GRANT_LABELS = Object.freeze({
  PENDING: '⏳ Chờ đồng bộ MC',
  LEASED: '🔄 Đang giao MC',
  DEFERRED: '⏸️ Tạm hoãn',
  COMPLETED: '✅ Đã nhận',
  FAILED: '❌ Thất bại',
});

export const data = new SlashCommandBuilder()
  .setName('level')
  .setDescription('Xem và quản trị cấp độ chat')
  .addSubcommand((subcommand) => subcommand
    .setName('me')
    .setDescription('Xem cấp độ chat của bạn hoặc một thành viên')
    .addUserOption((option) => option.setName('user').setDescription('Thành viên cần xem')))
  .addSubcommand((subcommand) => subcommand
    .setName('top')
    .setDescription('Xem bảng xếp hạng chat')
    .addIntegerOption((option) => option.setName('limit').setDescription('Số hạng (1-20)').setMinValue(1).setMaxValue(20))
    .addStringOption((option) => option
      .setName('ky')
      .setDescription('Khoảng thời gian xếp hạng')
      .addChoices(
        { name: 'Tổng tích lũy (Tất cả)', value: 'all' },
        { name: 'Tuần này (7 ngày gần nhất)', value: 'week' },
      )))
  .addSubcommand((subcommand) => subcommand
    .setName('rewards')
    .setDescription('Xem lộ trình, Giờ Vàng X2, kênh XP và phần thưởng Minecraft của bạn'))
  .addSubcommand((subcommand) => subcommand
    .setName('tiers')
    .setDescription('Xem danh sách các bậc danh hiệu xếp hạng (Đồng, Bạc, Vàng,...)'))
  .addSubcommandGroup((group) => group.setName('admin').setDescription('Quản trị Level Chat')
    .addSubcommand((subcommand) => subcommand.setName('add-xp').setDescription('Cộng EXP cho thành viên')
      .addUserOption((option) => option.setName('user').setDescription('Thành viên').setRequired(true))
      .addIntegerOption((option) => option.setName('xp').setDescription('Số EXP').setRequired(true).setMinValue(1).setMaxValue(1_000_000)))
    .addSubcommand((subcommand) => subcommand.setName('set-level').setDescription('Đặt level cho thành viên')
      .addUserOption((option) => option.setName('user').setDescription('Thành viên').setRequired(true))
      .addIntegerOption((option) => option.setName('level').setDescription('Level mới').setRequired(true).setMinValue(0).setMaxValue(100_000)))
    .addSubcommand((subcommand) => subcommand.setName('sync-role').setDescription('Đồng bộ role level cao nhất')
      .addUserOption((option) => option.setName('user').setDescription('Thành viên (mặc định là bạn)')))
    .addSubcommand((subcommand) => subcommand.setName('retry-reward').setDescription('Đưa reward bị defer về hàng đợi')
      .addStringOption((option) => option.setName('grant-id').setDescription('Grant ID').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('channel').setDescription('Thêm/xóa/xem kênh được phép tính EXP')
      .addStringOption((option) => option
        .setName('hanh_dong')
        .setDescription('Thao tác với kênh tính XP')
        .setRequired(true)
        .addChoices(
          { name: 'Thêm kênh tính XP (add)', value: 'add' },
          { name: 'Gỡ kênh tính XP (remove)', value: 'remove' },
          { name: 'Xem danh sách kênh (list)', value: 'list' },
        ))
      .addChannelOption((option) => option
        .setName('kenh')
        .setDescription('Kênh muốn thao tác (mặc định: kênh hiện tại)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((subcommand) => subcommand.setName('config').setDescription('Xem & chỉnh cấu hình Level Chat / Giờ Vàng X2')
      .addBooleanOption((option) => option.setName('enabled').setDescription('Bật hoặc tắt hệ thống Level Chat'))
      .addIntegerOption((option) => option.setName('xp').setDescription('Số EXP gốc mỗi tin nhắn (1-100)').setMinValue(1).setMaxValue(100))
      .addIntegerOption((option) => option.setName('cooldown').setDescription('Thời gian chờ giữa 2 lần nhận EXP (giây)').setMinValue(0).setMaxValue(3600))
      .addIntegerOption((option) => option.setName('min-length').setDescription('Số ký tự có nghĩa tối thiểu (1-200)').setMinValue(1).setMaxValue(200))
      .addBooleanOption((option) => option.setName('happy-hour').setDescription('Bật hoặc tắt Giờ Vàng nhân EXP'))
      .addIntegerOption((option) => option.setName('happy-start').setDescription('Giờ bắt đầu Giờ Vàng GMT+7 (0-23)').setMinValue(0).setMaxValue(23))
      .addIntegerOption((option) => option.setName('happy-end').setDescription('Giờ kết thúc Giờ Vàng GMT+7 (0-23)').setMinValue(0).setMaxValue(23))
      .addNumberOption((option) => option.setName('happy-mult').setDescription('Hệ số nhân Giờ Vàng (1.0 - 5.0)').setMinValue(1).setMaxValue(5))
      .addNumberOption((option) => option.setName('global-mult').setDescription('Hệ số nhân EXP toàn server (1.0 - 5.0)').setMinValue(1).setMaxValue(5))
      .addBooleanOption((option) => option.setName('quality-bonus').setDescription('Thưởng thêm XP khi reply/nhắn chi tiết'))
      .addChannelOption((option) => option
        .setName('announce-channel')
        .setDescription('Kênh riêng gửi thông báo lên cấp')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addBooleanOption((option) => option.setName('image').setDescription('Bật/tắt ảnh Rank Card PNG'))));

export function levelEmbed(user, profile, opts = {}) {
  return profileEmbed(user, profile, opts);
}

export async function execute(interaction) {
  if (interaction.options.getSubcommandGroup(false) === 'admin') return executeAdmin(interaction);
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'top') {
    await interaction.deferReply();
    const period = interaction.options.getString('ky') === 'week' ? 'week' : 'all';
    const rows = await getChatLeaderboard(interaction.options.getInteger('limit') || 10, period);
    return interaction.editReply({ embeds: [leaderboardEmbed(rows, period)], allowedMentions: quietMentions });
  }
  if (subcommand === 'rewards') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [grants, config] = await Promise.all([getChatRewardGrants(interaction.user.id, 30), levelConfig()]);
    const memberRoleIds = [...(interaction.member?.roles?.cache?.keys?.() || [])];
    const happy = getHappyHourStatus(config);
    const roleMult = calculateMemberMultiplier(memberRoleIds, config);
    const totalMult = Math.min(10, Math.round(roleMult * (happy.active ? happy.multiplier : 1) * 100) / 100);
    const embed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('🎁 Lộ Trình, Kênh XP & Phần Thưởng Level Chat')
      .setTimestamp();

    const happyLine = happy.active
      ? `🔥 **ĐANG MỞ X${happy.multiplier}** (tới ${happy.endHour}:00 GMT+7, còn **${happy.minutesRemaining} phút**)`
      : happy.enabled
        ? `⏰ Mở hàng ngày **${happy.startHour}:00–${happy.endHour}:00 GMT+7** (**X${happy.multiplier}** — còn ${Math.floor(happy.minutesUntilStart / 60)}h ${happy.minutesUntilStart % 60}p nữa)`
        : '⚪ Hiện đang tắt';
    const channelsLine = Array.isArray(config.allowedChannelIds) && config.allowedChannelIds.length
      ? config.allowedChannelIds.slice(0, 12).map((id) => `<#${id}>`).join(', ')
      : '_Chưa có kênh tính XP nào được bật_';

    embed.addFields(
      {
        name: '⚡ Giờ Vàng & Hệ số EXP của bạn',
        value: [
          `• Trạng thái: ${config.enabled ? '🟢 Đang hoạt động' : '🔴 Đang tắt'} • Hệ số hiện tại: **x${totalMult}**`,
          `• Giờ Vàng: ${happyLine}`,
          `• Cơ chế cộng: **+${config.xpPerMessage ?? 20} XP**/tin (cooldown ${config.cooldownSeconds ?? 30}s${config.qualityBonusEnabled !== false ? `, +${config.qualityBonusXp ?? 5} XP chat chi tiết/reply` : ''}${config.streakBonusEnabled !== false ? ', +5 XP chuỗi ngày' : ''})`,
        ].join('\n'),
        inline: false,
      },
      { name: `💬 Kênh được tính XP (${config.allowedChannelIds?.length || 0})`, value: channelsLine.slice(0, 1024), inline: false },
    );

    const milestones = Array.isArray(config.rewardMilestones) && config.rewardMilestones.length
      ? config.rewardMilestones.map((m) => `• Từ Level **${m.minLevel}**: **+${m.spins}** lượt quay / cấp`).join('\n')
      : `• Mặc định: **+${config.rewardSpins ?? 1}** lượt quay mỗi khi lên cấp.`;
    embed.addFields({ name: '🎮 Phần thưởng Minecraft (Lượt quay)', value: milestones, inline: false });

    if (Array.isArray(config.levelRoles) && config.levelRoles.length) {
      const rolesDesc = config.levelRoles.map((r) => `• Level **${r.minLevel}**: <@&${r.roleId}>`).join('\n');
      embed.addFields({ name: '🎖️ Danh hiệu Role Discord', value: rolesDesc, inline: false });
    }

    const lines = grants.slice(0, 10).map((grant) => `• Level **${grant.level}** — **${grant.spins}** spin: ${GRANT_LABELS[grant.status] || `\`${grant.status}\``}`);
    const completedCount = grants.filter((g) => g.status === 'COMPLETED').length;
    const pendingCount = grants.filter((g) => ['PENDING', 'LEASED', 'DEFERRED'].includes(g.status)).length;
    embed.addFields({
      name: `📦 Phần thưởng của bạn (${completedCount} đã nhận · ${pendingCount} chờ giao)`,
      value: lines.length ? lines.join('\n') : 'Bạn chưa mở khóa phần thưởng nào. Hãy trò chuyện để lên cấp nhé!',
      inline: false,
    });

    return interaction.editReply({ embeds: [embed] });
  }
  if (subcommand === 'tiers') {
    await interaction.deferReply();
    const profile = await getChatLevelProfile(interaction.user.id).catch(() => null);
    const myLevel = Number(profile?.level) || 0;
    const embed = new EmbedBuilder()
      .setColor(0xFEE75C)
      .setTitle('🏆 Các Bậc Xếp Hạng Danh Hiệu (Rank Tiers)')
      .setDescription(`Tích lũy EXP bằng cách trò chuyện tích cực để thăng hạng! *(Cấp hiện tại của bạn: **Lv ${myLevel}**)*`)
      .setTimestamp();

    for (const tier of RANK_TIERS) {
      const range = Number.isFinite(tier.maxLevel) ? `Level ${tier.minLevel} – ${tier.maxLevel}` : `Level ${tier.minLevel}+`;
      const isCurrent = myLevel >= tier.minLevel && myLevel <= tier.maxLevel;
      const xpFloor = tier.minLevel > 0 ? totalExperienceAtLevel(tier.minLevel) : 0;
      embed.addFields({
        name: `${tier.emoji} ${tier.name}${isCurrent ? '  ✦ (Hiện tại)' : ''}`,
        value: `**${range}**\nMốc: ${xpFloor.toLocaleString('vi-VN')} XP`,
        inline: true,
      });
    }

    return interaction.editReply({ embeds: [embed] });
  }
  const user = interaction.options.getUser('user') || interaction.user;
  await interaction.deferReply();
  const member = user.id === interaction.user?.id
    ? interaction.member
    : await interaction.guild?.members?.fetch?.(user.id).catch(() => null);
  const memberRoleIds = [...(member?.roles?.cache?.keys?.() || [])];
  const [profile, config] = await Promise.all([getChatLevelProfile(user.id), levelConfig()]);
  const position = Number.isInteger(profile?.position) && profile.position > 0 ? profile.position : null;
  const stats = profile?.stats || null;
  const embed = profileEmbed(user, profile, { config, position, rank: Boolean(position), memberRoleIds, stats });
  const payload = await withRankCard(embed, user, profile, { config, guildName: interaction.guild?.name, position, stats });
  await sendLevelPayload((body) => interaction.editReply(body), payload);
}

async function levelConfig() {
  const response = await getConfig();
  const raw = response?.data || response || {};
  return normalizeChatLevelConfig(raw.chatLevelConfig || {});
}

function canManageLevels(member, config) {
  if (member?.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  const roles = member?.roles?.cache;
  return Array.isArray(config.adminRoleIds) && config.adminRoleIds.some((roleId) => roles?.has(roleId));
}

async function syncHighestLevelRole(member, config, knownProfile = null) {
  const profile = knownProfile || await getChatLevelProfile(member.id);
  const roles = [...(config.levelRoles || [])].sort((a, b) => a.minLevel - b.minLevel);
  const highest = roles.filter((row) => row.minLevel <= profile.level).at(-1);
  if (highest && !member.roles.cache.has(highest.roleId)) await member.roles.add(highest.roleId, 'Level Chat admin sync');
  const stale = roles.map((row) => row.roleId).filter((roleId) => roleId !== highest?.roleId && member.roles.cache.has(roleId));
  if (stale.length) await member.roles.remove(stale, 'Level Chat admin sync');
  return { profile, highest };
}

async function syncLevelRoleAfterAdminChange(guild, userId, config, profile) {
  try {
    const member = await guild.members.fetch(userId);
    const { highest } = await syncHighestLevelRole(member, config, profile);
    return highest ? ` Role level: <@&${highest.roleId}>.` : ' Không có role level phù hợp.';
  } catch {
    // The XP/level change is already durable. A member may have left the guild
    // or Discord role hierarchy may block the optional synchronization.
    return ' Không thể đồng bộ role Discord tự động.';
  }
}

async function saveChatLevelConfigPatch(interaction, currentConfig, patch) {
  const next = normalizeChatLevelConfig({ ...currentConfig, ...patch });
  await apiClient.put(
    '/api/config',
    { chatLevelConfig: next },
    { timeout: 10_000, headers: buildBotActorHeaders(interaction.user) },
  );
  clearConfigCache();
  return next;
}

function adminConfigSummaryEmbed(config, title = '⚙️ Cấu hình Level Chat hiện tại') {
  const happy = getHappyHourStatus(config);
  const channels = config.allowedChannelIds?.length
    ? config.allowedChannelIds.slice(0, 12).map((id) => `<#${id}>`).join(', ')
    : '_Chưa có kênh nào_';
  return new EmbedBuilder()
    .setColor(config.enabled ? 0x10B981 : 0xF59E0B)
    .setTitle(title)
    .addFields(
      {
        name: '📌 Trạng thái & Cơ bản',
        value: [
          `• Hệ thống: **${config.enabled ? '🟢 BẬT' : '🔴 TẮT'}** • Ảnh Card: **${config.imageEnabled !== false ? '🟢 BẬT' : '🔴 TẮT'}**`,
          `• EXP/tin: **${config.xpPerMessage}** • Cooldown: **${config.cooldownSeconds}s** • Min len: **${config.minContentLength}**`,
          `• Hệ số toàn server: **x${config.globalXpMultiplier}** • Quality Bonus: **${config.qualityBonusEnabled !== false ? `BẬT (+${config.qualityBonusXp ?? 5} XP)` : 'TẮT'}**`,
        ].join('\n'),
        inline: false,
      },
      {
        name: '⚡ Giờ Vàng & Thông báo',
        value: [
          `• Giờ Vàng: **${config.happyHourEnabled ? `🟢 BẬT (${config.happyHourStart}:00–${config.happyHourEnd}:00 GMT+7, x${config.happyHourMultiplier})` : '🔴 TẮT'}**${happy.active ? ' *(Đang diễn ra!)*' : ''}`,
          `• Kênh lên cấp: ${config.announcementChannelId ? `<#${config.announcementChannelId}>` : '_Thông báo ngay tại kênh chat (tự xóa sau 32s)_'}`,
        ].join('\n'),
        inline: false,
      },
      { name: `💬 Kênh tính XP (${config.allowedChannelIds?.length || 0})`, value: channels.slice(0, 1024), inline: false },
    )
    .setTimestamp();
}

async function executeAdmin(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const config = await levelConfig();
  if (!canManageLevels(interaction.member, config)) {
    return interaction.editReply('❌ Cần quyền Discord Administrator hoặc role admin Level Chat.');
  }
  const subcommand = interaction.options.getSubcommand();
  const guildId = interaction.guildId;
  if (!guildId) return interaction.editReply('❌ Lệnh này chỉ dùng trong server Discord.');

  if (subcommand === 'add-xp') {
    const user = interaction.options.getUser('user', true);
    const result = await addChatExperience({ guildId, userId: user.id, experience: interaction.options.getInteger('xp', true), config });
    const roleSync = await syncLevelRoleAfterAdminChange(interaction.guild, user.id, config, result.profile);
    return interaction.editReply(`✅ Đã cộng **${result.gainedExperience} EXP** cho ${user}. Level hiện tại: **${result.profile.level}**.${roleSync}`);
  }
  if (subcommand === 'set-level') {
    const user = interaction.options.getUser('user', true);
    const result = await setChatLevel({ guildId, userId: user.id, level: interaction.options.getInteger('level', true), config });
    const roleSync = await syncLevelRoleAfterAdminChange(interaction.guild, user.id, config, result.profile);
    return interaction.editReply(`✅ Đã đặt ${user} thành **Level ${result.profile.level}**.${roleSync}`);
  }
  if (subcommand === 'sync-role') {
    const user = interaction.options.getUser('user') || interaction.user;
    const member = await interaction.guild.members.fetch(user.id);
    const result = await syncHighestLevelRole(member, config);
    return interaction.editReply(`✅ Đã đồng bộ ${user}: ${result.highest ? `<@&${result.highest.roleId}>` : 'không có level role phù hợp'} (Level ${result.profile.level}).`);
  }
  if (subcommand === 'retry-reward') {
    const grantId = interaction.options.getString('grant-id', true);
    await retryChatRewardGrant(grantId);
    return interaction.editReply(`✅ Reward \`${grantId}\` đã được đưa về hàng đợi.`);
  }
  if (subcommand === 'channel') {
    const action = interaction.options.getString('hanh_dong', true);
    const selected = interaction.options.getChannel('kenh');
    const targetId = selected?.id || interaction.channelId;
    if (action === 'list') {
      return interaction.editReply({ embeds: [adminConfigSummaryEmbed(config, '💬 Danh sách Kênh & Cấu hình Level Chat')] });
    }
    const currentIds = Array.isArray(config.allowedChannelIds) ? config.allowedChannelIds : [];
    const nextIds = action === 'add'
      ? [...new Set([...currentIds, targetId])]
      : currentIds.filter((id) => id !== targetId);
    const next = await saveChatLevelConfigPatch(interaction, config, { allowedChannelIds: nextIds });
    return interaction.editReply({
      content: action === 'add'
        ? `✅ Đã thêm <#${targetId}> vào danh sách kênh tính EXP (Tổng: **${next.allowedChannelIds.length}** kênh).`
        : `🗑️ Đã gỡ <#${targetId}> khỏi danh sách kênh tính EXP (Còn: **${next.allowedChannelIds.length}** kênh).`,
      embeds: [adminConfigSummaryEmbed(next)],
    });
  }
  if (subcommand === 'config') {
    const patch = {};
    const optMap = [
      ['enabled', 'getBoolean', 'enabled'],
      ['xp', 'getInteger', 'xpPerMessage'],
      ['cooldown', 'getInteger', 'cooldownSeconds'],
      ['min-length', 'getInteger', 'minContentLength'],
      ['happy-hour', 'getBoolean', 'happyHourEnabled'],
      ['happy-start', 'getInteger', 'happyHourStart'],
      ['happy-end', 'getInteger', 'happyHourEnd'],
      ['happy-mult', 'getNumber', 'happyHourMultiplier'],
      ['global-mult', 'getNumber', 'globalXpMultiplier'],
      ['quality-bonus', 'getBoolean', 'qualityBonusEnabled'],
      ['image', 'getBoolean', 'imageEnabled'],
    ];
    for (const [opt, getter, key] of optMap) {
      const value = interaction.options[getter](opt);
      if (value !== null && value !== undefined) patch[key] = value;
    }
    const announceChannel = interaction.options.getChannel('announce-channel');
    if (announceChannel?.id) patch.announcementChannelId = announceChannel.id;
    if (!Object.keys(patch).length) {
      return interaction.editReply({ embeds: [adminConfigSummaryEmbed(config)] });
    }
    const next = await saveChatLevelConfigPatch(interaction, config, patch);
    return interaction.editReply({
      content: '✅ Đã lưu cấu hình Level Chat mới!',
      embeds: [adminConfigSummaryEmbed(next)],
    });
  }
  return interaction.editReply('❌ Subcommand không hợp lệ.');
}

export async function executePrefix(message, target = message.mentions.users.first() || message.author) {
  const member = target.id === message.author?.id
    ? message.member
    : await message.guild?.members?.fetch?.(target.id).catch(() => null);
  const memberRoleIds = [...(member?.roles?.cache?.keys?.() || [])];
  const [profile, config] = await Promise.all([getChatLevelProfile(target.id), levelConfig()]);
  const position = Number.isInteger(profile?.position) && profile.position > 0 ? profile.position : null;
  const stats = profile?.stats || null;
  const embed = profileEmbed(target, profile, { config, position, rank: Boolean(position), memberRoleIds, stats });
  const payload = await withRankCard(embed, target, profile, { config, guildName: message.guild?.name, position, stats });
  await sendLevelPayload((body) => message.reply(body), payload);
}
