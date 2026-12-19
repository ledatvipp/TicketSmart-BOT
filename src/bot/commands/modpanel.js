import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { BotGuard } from '../security/botGuard.js';
import { moderationRequest } from '../handlers/moderation-client.js';
import { runModerationTickNow } from '../jobs/moderation.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('modpanel')
  .setDescription('Bảng điều khiển kiểm duyệt tương tác 360° & AI đánh giá rủi ro thành viên')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand((sc) =>
    sc
      .setName('inspect')
      .setDescription('Tra cứu hồ sơ 360° của thành viên kèm nút xử lý nhanh & AI đánh giá rủi ro')
      .addUserOption((o) => o.setName('user').setDescription('Thành viên cần kiểm tra').setRequired(true))
  );

function buildProfileEmbed(targetUser, targetMember, warnings = [], aiAudit = null) {
  const now = Date.now();
  const createdMs = targetUser.createdTimestamp || now;
  const joinedMs = targetMember?.joinedTimestamp || now;
  const accountAgeDays = Math.max(0, Math.floor((now - createdMs) / 86_400_000));
  const joinedDaysAgo = Math.max(0, Math.floor((now - joinedMs) / 86_400_000));
  const isNewAccount = accountAgeDays < 7;

  const timedOutUntil = targetMember?.communicationDisabledUntilTimestamp;
  const isTimedOut = Boolean(timedOutUntil && timedOutUntil > now);

  const rolesList = targetMember
    ? [...targetMember.roles.cache.values()]
        .filter((r) => r.id !== targetMember.guild.id)
        .sort((a, b) => b.position - a.position)
        .slice(0, 12)
        .map((r) => `<@&${r.id}>`)
    : [];

  const warnPreview = warnings.length
    ? warnings
        .slice(0, 4)
        .map((w, i) => `${i + 1}. ${w.reason} (<t:${Math.floor(new Date(w.createdAt).getTime() / 1000)}:d>)`)
        .join('\n')
    : 'Chưa có cảnh cáo chính thức.';

  const embedColor =
    aiAudit?.riskLevel === 'CAO' || warnings.length >= 3
      ? 0xE74C3C
      : aiAudit?.riskLevel === 'TRUNG BÌNH' || warnings.length > 0 || isNewAccount
        ? 0xF1C40F
        : 0x2ECC71;

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setAuthor({
      name: `Hồ Sơ Kiểm Duyệt 360° • ${targetUser.username}`,
      iconURL: targetUser.displayAvatarURL?.() || undefined,
    })
    .setTitle(`🛡️ ${targetMember?.displayName || targetUser.username} ${isNewAccount ? '🚨 [ACC MỚI < 7 NGÀY]' : ''}`)
    .setThumbnail(targetUser.displayAvatarURL?.({ size: 256 }) || null)
    .addFields(
      { name: '🆔 Discord ID', value: `\`${targetUser.id}\``, inline: true },
      { name: '📅 Tuổi tài khoản', value: `<t:${Math.floor(createdMs / 1000)}:d> (**${accountAgeDays}** ngày)`, inline: true },
      { name: '📥 Gia nhập Server', value: targetMember ? `<t:${Math.floor(joinedMs / 1000)}:d> (**${joinedDaysAgo}** ngày)` : 'Không còn trong server', inline: true },
      {
        name: '🔇 Trạng thái Chat',
        value: isTimedOut ? `🔴 Đang bị khóa chat tới <t:${Math.floor(timedOutUntil / 1000)}:f>` : '🟢 Hoạt động bình thường',
        inline: true,
      },
      {
        name: `⚠️ Số cảnh cáo (${warnings.length})`,
        value: warnings.length >= 3 ? '🔴 Nguy cơ cao' : warnings.length > 0 ? '🟡 Đang theo dõi' : '🟢 Trong sạch',
        inline: true,
      },
      {
        name: '🎭 Roles hiện tại',
        value: rolesList.length ? rolesList.join(' ') : 'Chỉ có @everyone',
        inline: false,
      },
      {
        name: '📋 Lịch sử cảnh cáo gần nhất',
        value: warnPreview.slice(0, 900),
        inline: false,
      }
    )
    .setFooter({ text: 'Bảng Điều Khiển Kiểm Duyệt • Chỉ hiển thị với bạn (Ephemeral)' })
    .setTimestamp();

  if (aiAudit) {
    const badge =
      aiAudit.riskLevel === 'CAO'
        ? '🔴 RỦI RO CAO'
        : aiAudit.riskLevel === 'TRUNG BÌNH'
          ? '🟡 RỦI RO TRUNG BÌNH'
          : '🟢 AN TOÀN / RỦI RO THẤP';
    embed.addFields({
      name: `🤖 Đánh Giá Từ AI (${badge} • ${aiAudit.modelUsed || 'OpenRouter'})`,
      value: [
        `**Nhận định:** ${aiAudit.assessment}`,
        `**Khuyến nghị:** ${aiAudit.recommendation}`,
        `*(Thống kê DB: ${aiAudit.warningsCount ?? warnings.length} cảnh cáo • ${aiAudit.casesCount ?? 0} hồ sơ • ${aiAudit.ticketsCount ?? 0} ticket • Level ${aiAudit.chatLevel ?? 0})*`,
      ]
        .join('\n')
        .slice(0, 1000),
      inline: false,
    });
  }

  return { embed, accountAgeDays, joinedDaysAgo, rolesNames: rolesList };
}

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guildId || !interaction.guild) {
    return interaction.editReply('❌ Lệnh này chỉ dùng trong máy chủ Discord.');
  }

  if (
    !interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) &&
    !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  ) {
    return interaction.editReply('❌ Bạn cần quyền **Moderate Members** hoặc **Administrator** để mở bảng điều khiển này.');
  }

  const targetUser = interaction.options.getUser('user', true);
  let targetMember = null;
  try {
    targetMember = await interaction.guild.members.fetch({ user: targetUser.id, force: true });
  } catch {
    targetMember = null;
  }

  let warnings = [];
  try {
    warnings = (await moderationRequest('get', `/warnings/bot?userId=${encodeURIComponent(targetUser.id)}`)) || [];
  } catch {
    warnings = [];
  }

  let aiAudit = null;
  const sessionKey = `modpanel:${randomUUID()}`;

  const renderPanel = (disableAll = false, aiLoading = false) => {
    const { embed, accountAgeDays, joinedDaysAgo } = buildProfileEmbed(targetUser, targetMember, warnings, aiAudit);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`${sessionKey}:ai`)
        .setLabel(aiLoading ? 'Đang phân tích AI...' : aiAudit ? '🔄 Làm mới AI Đánh giá' : '🤖 AI Đánh giá Hồ sơ')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disableAll || aiLoading),
      new ButtonBuilder()
        .setCustomId(`${sessionKey}:warn`)
        .setLabel('⚠️ Cảnh cáo nhanh')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disableAll || !targetMember),
      new ButtonBuilder()
        .setCustomId(`${sessionKey}:mute15`)
        .setLabel('🔇 Mute 15p')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(disableAll || !targetMember),
      new ButtonBuilder()
        .setCustomId(`${sessionKey}:mute60`)
        .setLabel('🔇 Mute 1h')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(disableAll || !targetMember),
      new ButtonBuilder()
        .setCustomId(`${sessionKey}:unmute`)
        .setLabel('🔊 Gỡ Mute')
        .setStyle(ButtonStyle.Success)
        .setDisabled(disableAll || !targetMember)
    );
    return { embed, row, accountAgeDays, joinedDaysAgo };
  };

  const initial = renderPanel(false, false);
  const message = await interaction.editReply({
    embeds: [initial.embed],
    components: [initial.row],
    allowedMentions: { parse: [] },
  });

  const collector = message.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: 90_000,
    filter: (i) => i.user.id === interaction.user.id && i.customId.startsWith(sessionKey),
  });

  collector.on('collect', async (btnInteraction) => {
    const actionKey = btnInteraction.customId.split(':').pop();
    try {
      await btnInteraction.deferUpdate();

      if (actionKey === 'ai') {
        const aiLimit = BotGuard.checkAiCommandRateLimit(interaction.user.id);
        if (!aiLimit.allowed) {
          await interaction.followUp({ content: aiLimit.reason, ephemeral: true });
          return;
        }

        const loadingState = renderPanel(false, true);
        await interaction.editReply({ embeds: [loadingState.embed], components: [loadingState.row] });

        const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
          mode: 'AuditMemberRisk',
          guildId: interaction.guildId,
          userId: targetUser.id,
          username: targetUser.username,
          accountAgeDays: loadingState.accountAgeDays,
          joinedDaysAgo: loadingState.joinedDaysAgo,
          roles: targetMember
            ? [...targetMember.roles.cache.values()].filter((r) => r.id !== interaction.guildId).map((r) => r.name)
            : [],
        });

        aiAudit = resp.data?.data || null;
        const updated = renderPanel(false, false);
        await interaction.editReply({ embeds: [updated.embed], components: [updated.row] });
        return;
      }

      // Kiểm tra phân cấp trước khi thực hiện thao tác nhanh
      const [actorMember, botMember, freshTarget] = await Promise.all([
        interaction.guild.members.fetch({ user: interaction.user.id, force: true }),
        interaction.guild.members.fetchMe({ force: true }),
        interaction.guild.members.fetch({ user: targetUser.id, force: true }),
      ]);
      targetMember = freshTarget;

      const hierarchy = BotGuard.validateRoleHierarchy({
        actorMember,
        targetMember: freshTarget,
        botMember,
        guildOwnerId: interaction.guild.ownerId,
      });

      if (!hierarchy.ok) {
        await interaction.followUp({ content: `🛡️ **BotGuard:** ${hierarchy.reason}`, ephemeral: true });
        return;
      }

      const modActionMap = {
        warn: { action: 'warn', minutes: 5, reason: 'Nhắc nhở vi phạm nội quy (Từ Bảng điều khiển /modpanel)' },
        mute15: { action: 'mute', minutes: 15, reason: 'Tạm khóa chat 15 phút (Từ Bảng điều khiển /modpanel)' },
        mute60: { action: 'mute', minutes: 60, reason: 'Tạm khóa chat 60 phút (Từ Bảng điều khiển /modpanel)' },
        unmute: { action: 'unmute', minutes: 5, reason: 'Gỡ hạn chế chat (Từ Bảng điều khiển /modpanel)' },
      };

      const selected = modActionMap[actionKey];
      if (!selected) return;

      const rateCheck = BotGuard.checkAdminCommandRateLimit(interaction.user.id, `modpanel:${selected.action}`);
      if (!rateCheck.allowed) {
        await interaction.followUp({ content: rateCheck.reason, ephemeral: true });
        return;
      }

      await moderationRequest('post', '/manual/bot', {
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        userId: targetUser.id,
        actorId: interaction.user.id,
        action: selected.action,
        reason: selected.reason,
        minutes: selected.minutes,
        count: 1,
        interactionId: btnInteraction.id,
      });

      await runModerationTickNow(interaction.client).catch(() => {});

      // Nạp lại trạng thái thành viên và cảnh cáo mới nhất
      warnings = (await moderationRequest('get', `/warnings/bot?userId=${encodeURIComponent(targetUser.id)}`).catch(() => warnings)) || warnings;
      targetMember = await interaction.guild.members.fetch({ user: targetUser.id, force: true }).catch(() => targetMember);

      const refreshed = renderPanel(false, false);
      await interaction.editReply({ embeds: [refreshed.embed], components: [refreshed.row] });
      await interaction.followUp({
        content: `✅ Đã thực hiện **${selected.action.toUpperCase()}** đối với <@${targetUser.id}>.`,
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      logger.error('[Command /modpanel] Lỗi thao tác nút:', err.message);
      await interaction.followUp({ content: `❌ Không thể thực hiện: ${err.message}`, ephemeral: true }).catch(() => {});
    }
  });

  collector.on('end', async () => {
    try {
      const expired = renderPanel(true, false);
      await interaction.editReply({ components: [expired.row] });
    } catch {
      // Bỏ qua nếu tin nhắn đã đóng
    }
  });
}
