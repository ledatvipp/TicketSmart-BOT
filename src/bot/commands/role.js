import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
} from 'discord.js';
import { BotGuard } from '../security/botGuard.js';
import logger from '../utils/logger.js';

const DANGEROUS_PERMISSIONS = [
  { bit: PermissionFlagsBits.Administrator, label: 'Administrator (Toàn quyền)' },
  { bit: PermissionFlagsBits.ManageGuild, label: 'Manage Guild (Quản lý Server)' },
  { bit: PermissionFlagsBits.ManageRoles, label: 'Manage Roles (Quản lý Role)' },
  { bit: PermissionFlagsBits.ManageChannels, label: 'Manage Channels (Quản lý Kênh)' },
  { bit: PermissionFlagsBits.BanMembers, label: 'Ban Members (Cấm thành viên)' },
  { bit: PermissionFlagsBits.KickMembers, label: 'Kick Members (Đuổi thành viên)' },
  { bit: PermissionFlagsBits.ModerateMembers, label: 'Moderate Members (Timeout)' },
  { bit: PermissionFlagsBits.ManageWebhooks, label: 'Manage Webhooks' },
  { bit: PermissionFlagsBits.MentionEveryone, label: 'Mention @everyone/@here' },
];

export const data = new SlashCommandBuilder()
  .setName('role')
  .setDescription('Quản lý Role thành viên an toàn & tra cứu thông tin Role (Admin)')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
  .addSubcommand((sc) =>
    sc
      .setName('give')
      .setDescription('Cấp Role cho một thành viên (kiểm tra phân cấp bảo mật)')
      .addUserOption((o) => o.setName('user').setDescription('Thành viên nhận Role').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role cần cấp').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Lý do cấp Role').setMaxLength(300))
  )
  .addSubcommand((sc) =>
    sc
      .setName('remove')
      .setDescription('Gỡ Role khỏi một thành viên')
      .addUserOption((o) => o.setName('user').setDescription('Thành viên cần gỡ Role').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Role cần gỡ').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Lý do gỡ Role').setMaxLength(300))
  )
  .addSubcommand((sc) =>
    sc
      .setName('info')
      .setDescription('Xem thông tin chi tiết và quyền hạn của một Role')
      .addRoleOption((o) => o.setName('role').setDescription('Role cần tra cứu').setRequired(true))
  )
  .addSubcommand((sc) =>
    sc
      .setName('members')
      .setDescription('Liệt kê danh sách thành viên đang sở hữu một Role')
      .addRoleOption((o) => o.setName('role').setDescription('Role cần xem danh sách thành viên').setRequired(true))
  );

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guildId || !interaction.guild) {
    return interaction.editReply('❌ Lệnh này chỉ dùng trong máy chủ Discord.');
  }

  if (
    !interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles) &&
    !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  ) {
    return interaction.editReply('❌ Bạn cần quyền **Quản lý Vai trò (Manage Roles)** hoặc **Administrator** để dùng lệnh này.');
  }

  const sub = interaction.options.getSubcommand();
  const roleOption = interaction.options.getRole('role', true);

  try {
    await interaction.guild.roles.fetch();
    const targetRole = interaction.guild.roles.cache.get(roleOption.id) || roleOption;

    if (sub === 'info') {
      const activePerms = DANGEROUS_PERMISSIONS
        .filter((p) => targetRole.permissions?.has(p.bit))
        .map((p) => `• ${p.label}`);

      const createdTs = Math.floor((targetRole.createdTimestamp || Date.now()) / 1000);
      const embed = new EmbedBuilder()
        .setColor(targetRole.color || 0x5865F2)
        .setTitle(`🎭 Thông Tin Role: ${targetRole.name}`)
        .addFields(
          { name: '🆔 Role ID', value: `\`${targetRole.id}\``, inline: true },
          { name: '🎨 Mã màu', value: `\`${targetRole.hexColor || '#000000'}\``, inline: true },
          { name: '📊 Vị trí thứ bậc', value: `**#${targetRole.position}**`, inline: true },
          { name: '👥 Số thành viên', value: `**${targetRole.members?.size ?? 0}** người`, inline: true },
          { name: '📌 Hiển thị riêng (Hoist)', value: targetRole.hoist ? 'Có' : 'Không', inline: true },
          { name: '📅 Ngày tạo', value: `<t:${createdTs}:d>`, inline: true },
          {
            name: '🛡️ Quyền hạn trọng yếu',
            value: activePerms.length ? activePerms.join('\n') : 'Không có quyền quản trị nhạy cảm (Role thành viên tiêu chuẩn)',
            inline: false,
          }
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    if (sub === 'members') {
      await interaction.guild.members.fetch().catch(() => {});
      const holders = [...(targetRole.members?.values() || [])];
      const preview = holders
        .slice(0, 35)
        .map((m, idx) => `${idx + 1}. <@${m.id}> (\`${m.user?.username || m.id}\`)${m.user?.bot ? ' 🤖' : ''}`)
        .join('\n');

      const embed = new EmbedBuilder()
        .setColor(targetRole.color || 0x5865F2)
        .setTitle(`👥 Thành Viên Sở Hữu Role: ${targetRole.name} (${holders.length})`)
        .setDescription(
          holders.length
            ? `${preview}${holders.length > 35 ? `\n\n*...và ${holders.length - 35} thành viên khác.*` : ''}`
            : 'Hiện chưa có thành viên nào giữ Role này.'
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    // give | remove
    const rateCheck = BotGuard.checkAdminCommandRateLimit(interaction.user.id, `role:${sub}`, {
      maxActions: 6,
      windowMs: 30_000,
    });
    if (!rateCheck.allowed) {
      return interaction.editReply({ content: rateCheck.reason, allowedMentions: { parse: [] } });
    }

    const targetUser = interaction.options.getUser('user', true);
    const rawReason = interaction.options.getString('reason') || `Thao tác /role ${sub} bởi ${interaction.user.username}`;
    const reason = BotGuard.sanitizeInput(rawReason, { maxLength: 300 });

    const [actorMember, targetMember, botMember] = await Promise.all([
      interaction.guild.members.fetch({ user: interaction.user.id, force: true }),
      interaction.guild.members.fetch({ user: targetUser.id, force: true }),
      interaction.guild.members.fetchMe({ force: true }),
    ]);

    const hierarchyCheck = BotGuard.validateRoleHierarchy({
      actorMember,
      targetMember,
      botMember,
      guildOwnerId: interaction.guild.ownerId,
      targetRole,
      allowSelf: false,
    });

    if (!hierarchyCheck.ok) {
      return interaction.editReply({ content: `🛡️ **BotGuard chặn thao tác:** ${hierarchyCheck.reason}`, allowedMentions: { parse: [] } });
    }

    // Chặn leo thang đặc quyền: Nếu role có quyền Administrator mà người cấp không phải Owner/Admin
    if (
      targetRole.permissions?.has(PermissionFlagsBits.Administrator) &&
      actorMember.id !== interaction.guild.ownerId &&
      !actorMember.permissions.has(PermissionFlagsBits.Administrator)
    ) {
      return interaction.editReply('🛡️ **BotGuard chặn thao tác:** Chỉ Chủ sở hữu Server hoặc Administrator mới được phép cấp/gỡ Role có quyền `Administrator`.');
    }

    if (sub === 'give') {
      if (targetMember.roles.cache.has(targetRole.id)) {
        return interaction.editReply({ content: `ℹ️ Thành viên <@${targetMember.id}> đã có sẵn Role <@&${targetRole.id}>.`, allowedMentions: { parse: [] } });
      }
      await targetMember.roles.add(targetRole.id, `${reason} (Bởi ${interaction.user.username})`);
    } else {
      if (!targetMember.roles.cache.has(targetRole.id)) {
        return interaction.editReply({ content: `ℹ️ Thành viên <@${targetMember.id}> hiện không giữ Role <@&${targetRole.id}>.`, allowedMentions: { parse: [] } });
      }
      await targetMember.roles.remove(targetRole.id, `${reason} (Bởi ${interaction.user.username})`);
    }

    const embed = new EmbedBuilder()
      .setColor(sub === 'give' ? 0x2ECC71 : 0xE67E22)
      .setTitle(sub === 'give' ? '✅ Đã Cấp Role Thành Công' : '➖ Đã Gỡ Role Thành Công')
      .addFields(
        { name: '👤 Thành viên', value: `<@${targetMember.id}> (\`${targetMember.id}\`)`, inline: true },
        { name: '🎭 Role', value: `<@&${targetRole.id}> (\`${targetRole.name}\`)`, inline: true },
        { name: '👮 Thực hiện bởi', value: `<@${interaction.user.id}>`, inline: true },
        { name: '📝 Lý do', value: reason, inline: false }
      )
      .setFooter({ text: 'BotGuard Role Hierarchy Verified' })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    logger.error(`[Command /role ${sub}] Lỗi:`, error.message);
    return interaction.editReply({ content: `❌ Không thể xử lý Role: ${error.message}`, allowedMentions: { parse: [] } });
  }
}
