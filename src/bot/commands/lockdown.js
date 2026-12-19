import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { BotGuard } from '../security/botGuard.js';
import { getConfig } from '../utils/api.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import logger from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('lockdown')
  .setDescription('Khóa/Mở khóa kênh, đặt Slowmode và chống Raid khẩn cấp (Admin)')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .addSubcommand((sc) =>
    sc
      .setName('lock')
      .setDescription('Khóa kênh chat tạm thời (chặn thành viên gửi tin nhắn)')
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Kênh cần khóa (mặc định là kênh hiện tại)').addChannelTypes(ChannelType.GuildText)
      )
      .addStringOption((o) =>
        o.setName('reason').setDescription('Lý do khóa kênh').setMaxLength(300)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('unlock')
      .setDescription('Mở khóa kênh chat để thành viên trò chuyện bình thường')
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Kênh cần mở khóa (mặc định là kênh hiện tại)').addChannelTypes(ChannelType.GuildText)
      )
      .addStringOption((o) =>
        o.setName('reason').setDescription('Lý do mở khóa kênh').setMaxLength(300)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('slowmode')
      .setDescription('Đặt chế độ chậm (Slowmode) cho kênh chat để hạ nhiệt')
      .addIntegerOption((o) =>
        o
          .setName('seconds')
          .setDescription('Số giây chờ giữa 2 tin nhắn (0 = tắt slowmode, tối đa 21600s)')
          .setMinValue(0)
          .setMaxValue(21600)
          .setRequired(true)
      )
      .addChannelOption((o) =>
        o.setName('channel').setDescription('Kênh áp dụng (mặc định là kênh hiện tại)').addChannelTypes(ChannelType.GuildText)
      )
      .addStringOption((o) =>
        o.setName('reason').setDescription('Lý do đặt slowmode').setMaxLength(300)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('panic')
      .setDescription('Chế độ Anti-Raid khẩn cấp: đồng loạt siết chặt hoặc khôi phục các kênh công khai')
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('Hành động khẩn cấp')
          .setRequired(true)
          .addChoices(
            { name: '🚨 Bật Anti-Raid (Đặt Slowmode 30s toàn bộ kênh kiểm duyệt)', value: 'enable_raid_shield' },
            { name: '🔒 Khóa khẩn cấp toàn bộ kênh kiểm duyệt', value: 'lock_all_monitored' },
            { name: '✅ Giải trừ Anti-Raid (Mở khóa & tắt Slowmode kênh kiểm duyệt)', value: 'restore_normal' }
          )
      )
      .addStringOption((o) =>
        o.setName('reason').setDescription('Ghi chú sự cố Raid / Spam').setMaxLength(300)
      )
  );

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guildId || !interaction.guild) {
    return interaction.editReply('❌ Lệnh này chỉ khả dụng trong máy chủ Discord.');
  }

  if (
    !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) &&
    !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  ) {
    return interaction.editReply('❌ Bạn cần quyền **Quản lý Kênh (Manage Channels)** hoặc **Administrator** để thực hiện lệnh này.');
  }

  const sub = interaction.options.getSubcommand();
  const rateCheck = BotGuard.checkAdminCommandRateLimit(interaction.user.id, `lockdown:${sub}`, {
    maxActions: 5,
    windowMs: 30_000,
  });
  if (!rateCheck.allowed) {
    return interaction.editReply({ content: rateCheck.reason, allowedMentions: { parse: [] } });
  }

  const rawReason = interaction.options.getString('reason') || 'Thao tác điều phối kênh bởi Quản trị viên';
  const reason = BotGuard.sanitizeInput(rawReason, { maxLength: 300 }) || 'Điều phối an ninh kênh';

  try {
    if (sub === 'lock' || sub === 'unlock') {
      const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
      if (!targetChannel || targetChannel.type !== ChannelType.GuildText) {
        return interaction.editReply('❌ Kênh mục tiêu phải là kênh văn bản thông thường.');
      }

      const isLock = sub === 'lock';
      const everyoneRole = interaction.guild.roles.everyone;

      await targetChannel.permissionOverwrites.edit(
        everyoneRole,
        {
          SendMessages: isLock ? false : null,
          AddReactions: isLock ? false : null,
          CreatePublicThreads: isLock ? false : null,
          CreatePrivateThreads: isLock ? false : null,
        },
        { reason: `${isLock ? 'Lockdown' : 'Unlock'} bởi ${interaction.user.username}: ${reason}` }
      );

      const publicEmbed = new EmbedBuilder()
        .setColor(isLock ? 0xE74C3C : 0x2ECC71)
        .setTitle(isLock ? '🔒 Kênh Đã Tạm Khóa' : '🔓 Kênh Đã Mở Khóa Trở Lại')
        .setDescription(
          isLock
            ? `Kênh này hiện đang tạm khóa bởi Ban Quản Trị để ổn định trật tự.\n📝 **Lý do:** ${reason}`
            : `Kênh đã được mở khóa. Mọi người có thể tiếp tục trò chuyện văn minh nhé!\n📝 **Ghi chú:** ${reason}`
        )
        .setFooter({ text: `Thực hiện bởi ${interaction.user.displayName || interaction.user.username}` })
        .setTimestamp();

      await targetChannel.send({ embeds: [publicEmbed], allowedMentions: { parse: [] } }).catch(() => {});

      const replyEmbed = new EmbedBuilder()
        .setColor(isLock ? 0xE74C3C : 0x2ECC71)
        .setTitle(isLock ? '✅ Đã khóa kênh thành công' : '✅ Đã mở khóa kênh thành công')
        .addFields(
          { name: '📍 Kênh', value: `<#${targetChannel.id}>`, inline: true },
          { name: '👮 Quản trị viên', value: `<@${interaction.user.id}>`, inline: true },
          { name: '📝 Lý do', value: reason, inline: false }
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [replyEmbed], allowedMentions: { parse: [] } });
    }

    if (sub === 'slowmode') {
      const seconds = interaction.options.getInteger('seconds', true);
      const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
      if (!targetChannel || !targetChannel.isTextBased?.()) {
        return interaction.editReply('❌ Kênh không hỗ trợ chế độ Slowmode.');
      }

      await targetChannel.setRateLimitPerUser(seconds, `Slowmode bởi ${interaction.user.username}: ${reason}`);

      const embed = new EmbedBuilder()
        .setColor(seconds > 0 ? 0xF39C12 : 0x2ECC71)
        .setTitle(seconds > 0 ? `⏱️ Đã Bật Slowmode (${seconds}s)` : '⚡ Đã Tắt Slowmode')
        .setDescription(
          seconds > 0
            ? `Thành viên trong <#${targetChannel.id}> cần chờ **${seconds} giây** giữa mỗi tin nhắn.`
            : `Kênh <#${targetChannel.id}> đã trở về tốc độ chat bình thường.`
        )
        .addFields(
          { name: '👮 Người thực hiện', value: `<@${interaction.user.id}>`, inline: true },
          { name: '📝 Lý do', value: reason, inline: true }
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    if (sub === 'panic') {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.editReply('❌ Chỉ **Administrator** mới được kích hoạt chế độ Anti-Raid khẩn cấp (`/lockdown panic`).');
      }

      const mode = interaction.options.getString('mode', true);
      const cfgResp = await getConfig().catch(() => null);
      const rawCfg = cfgResp?.data || cfgResp || {};
      const modCfg = normalizeModerationConfig(rawCfg.moderationConfig);
      const targetChannelIds = modCfg.channelIds?.length
        ? modCfg.channelIds
        : [interaction.channelId];

      const confirmId = `panic_confirm:${randomUUID()}`;
      const promptMsg = await interaction.editReply({
        content: `🚨 **XÁC NHẬN CHẾ ĐỘ KHẨN CẤP (${mode.toUpperCase()})**\nThao tác này sẽ áp dụng trên **${targetChannelIds.length} kênh** (${targetChannelIds.slice(0, 6).map((id) => `<#${id}>`).join(', ')}).\n📝 **Lý do:** ${reason}`,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(confirmId).setLabel('Xác nhận kích hoạt').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`${confirmId}:cancel`).setLabel('Hủy').setStyle(ButtonStyle.Secondary)
          ),
        ],
      });

      let confirmed = false;
      try {
        const click = await promptMsg.awaitMessageComponent({
          componentType: ComponentType.Button,
          time: 25_000,
          filter: (i) => i.user.id === interaction.user.id && [confirmId, `${confirmId}:cancel`].includes(i.customId),
        });
        await click.deferUpdate();
        confirmed = click.customId === confirmId;
      } catch {
        return interaction.editReply({ content: '⏳ Đã hết thời gian xác nhận chế độ khẩn cấp.', components: [] });
      }

      if (!confirmed) {
        return interaction.editReply({ content: '✅ Đã hủy thao tác khẩn cấp.', components: [] });
      }

      let successCount = 0;
      const everyoneRole = interaction.guild.roles.everyone;
      for (const chId of targetChannelIds.slice(0, 15)) {
        try {
          const ch = await interaction.guild.channels.fetch(chId);
          if (!ch || ch.type !== ChannelType.GuildText) continue;

          if (mode === 'enable_raid_shield') {
            await ch.setRateLimitPerUser(30, `Anti-Raid Shield bởi ${interaction.user.username}: ${reason}`);
          } else if (mode === 'lock_all_monitored') {
            await ch.permissionOverwrites.edit(
              everyoneRole,
              { SendMessages: false, AddReactions: false },
              { reason: `Anti-Raid Lockdown bởi ${interaction.user.username}: ${reason}` }
            );
          } else if (mode === 'restore_normal') {
            await ch.setRateLimitPerUser(0, `Giải trừ Anti-Raid bởi ${interaction.user.username}`);
            await ch.permissionOverwrites.edit(
              everyoneRole,
              { SendMessages: null, AddReactions: null },
              { reason: `Giải trừ Anti-Raid bởi ${interaction.user.username}` }
            );
          }
          successCount++;
        } catch (err) {
          logger.warn(`[Lockdown Panic] Không thể xử lý kênh ${chId}:`, err.message);
        }
      }

      const doneEmbed = new EmbedBuilder()
        .setColor(mode === 'restore_normal' ? 0x2ECC71 : 0xE74C3C)
        .setTitle(
          mode === 'restore_normal'
            ? '✅ Đã Giải Trừ Chế Độ Anti-Raid'
            : '🚨 Đã Kích Hoạt Lá Chắn Anti-Raid Khẩn Cấp'
        )
        .setDescription(`Đã cập nhật trạng thái an ninh cho **${successCount}/${targetChannelIds.length}** kênh công khai.`)
        .addFields(
          { name: '🛡️ Chế độ', value: `\`${mode}\``, inline: true },
          { name: '👮 Người kích hoạt', value: `<@${interaction.user.id}>`, inline: true },
          { name: '📝 Lý do', value: reason, inline: false }
        )
        .setTimestamp();

      return interaction.editReply({ content: '', embeds: [doneEmbed], components: [], allowedMentions: { parse: [] } });
    }
  } catch (error) {
    logger.error(`[Command /lockdown] Lỗi:`, error.message);
    return interaction.editReply({ content: `❌ Không thể thực thi lệnh: ${error.message}`, components: [] });
  }
}
