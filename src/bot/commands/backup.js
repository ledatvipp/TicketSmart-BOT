// ============================================================================
// Slash Command: /backup
// Quản lý Sao lưu & Khôi phục (Guild + Bot) và Lá chắn Anti-Nuke ngay trên Discord
// ============================================================================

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
import apiClient, { clearConfigCache } from '../utils/api.js';
import { BotGuard } from '../security/botGuard.js';
import { clearAntiNukePolicyCache } from '../events/guildAuditLogEntryCreate.js';
import logger from '../utils/logger.js';

const KIND_LABELS = {
  FULL: '🛡️ Toàn diện (Guild + Bot)',
  GUILD: '🏰 Cấu trúc Discord Guild',
  BOT: '🤖 Cấu hình & Dữ liệu Bot',
};

function actorHeader(user) {
  return {
    'X-Bot-Actor': JSON.stringify({
      discordId: user.id,
      username: user.displayName || user.username,
      isAdmin: true,
    }),
  };
}

export const data = new SlashCommandBuilder()
  .setName('backup')
  .setDescription('Hệ thống Sao lưu & Khôi phục (Guild + Bot) và Lá chắn Anti-Nuke (Admin)')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand((sc) =>
    sc
      .setName('create')
      .setDescription('Chụp bản sao lưu trạng thái Guild và/hoặc Bot ngay lập tức')
      .addStringOption((o) =>
        o
          .setName('kind')
          .setDescription('Loại sao lưu (mặc định: Toàn diện Guild + Bot)')
          .addChoices(
            { name: '🛡️ Toàn diện (Guild + Bot + SQLite)', value: 'FULL' },
            { name: '🏰 Chỉ cấu trúc Discord Guild (Roles, Channels, Quyền)', value: 'GUILD' },
            { name: '🤖 Chỉ cấu hình & dữ liệu Bot (Config, Options, FAQ, KB)', value: 'BOT' },
          ),
      )
      .addStringOption((o) =>
        o.setName('name').setDescription('Tên gợi nhớ cho bản sao lưu').setMaxLength(120),
      )
      .addBooleanOption((o) =>
        o.setName('pin').setDescription('Ghim bảo vệ bản sao lưu này (không bị xóa tự động)'),
      ),
  )
  .addSubcommand((sc) =>
    sc
      .setName('list')
      .setDescription('Xem danh sách các bản sao lưu gần nhất')
      .addStringOption((o) =>
        o
          .setName('kind')
          .setDescription('Lọc theo loại bản sao lưu')
          .addChoices(
            { name: 'Tất cả', value: 'ALL' },
            { name: '🛡️ Toàn diện (FULL)', value: 'FULL' },
            { name: '🏰 Guild (GUILD)', value: 'GUILD' },
            { name: '🤖 Bot (BOT)', value: 'BOT' },
          ),
      ),
  )
  .addSubcommand((sc) =>
    sc
      .setName('info')
      .setDescription('Xem chi tiết bản sao lưu và so sánh (Diff) với trạng thái hiện tại')
      .addStringOption((o) =>
        o.setName('id').setDescription('Mã ID của bản sao lưu (xem bằng /backup list)').setRequired(true),
      ),
  )
  .addSubcommand((sc) =>
    sc
      .setName('restore')
      .setDescription('Khôi phục lại Guild và/hoặc Bot từ một bản sao lưu')
      .addStringOption((o) =>
        o.setName('id').setDescription('Mã ID của bản sao lưu cần khôi phục').setRequired(true),
      )
      .addStringOption((o) =>
        o
          .setName('target')
          .setDescription('Phạm vi khôi phục (mặc định theo loại bản sao lưu)')
          .addChoices(
            { name: '🛡️ Toàn diện (Khôi phục cả Guild & Bot)', value: 'FULL' },
            { name: '🏰 Chỉ khôi phục cấu trúc Discord Guild', value: 'GUILD' },
            { name: '🤖 Chỉ khôi phục cấu hình & dữ liệu Bot', value: 'BOT' },
          ),
      )
      .addStringOption((o) =>
        o
          .setName('mode')
          .setDescription('Chế độ khôi phục Guild (luôn bảo vệ kênh Ticket đang mở)')
          .addChoices(
            { name: '✅ An toàn (Tái tạo kênh/role bị mất & sửa quyền, giữ kênh hiện có)', value: 'SAFE_MERGE' },
            { name: '🧹 Đồng bộ toàn diện (Khôi phục + xóa kênh rác do hacker tạo)', value: 'FULL_SYNC' },
          ),
      ),
  )
  .addSubcommand((sc) =>
    sc
      .setName('antinuke')
      .setDescription('Xem hoặc cấu hình nhanh Lá chắn Anti-Nuke bảo vệ Guild')
      .addBooleanOption((o) =>
        o.setName('enabled').setDescription('Bật hoặc tắt Lá chắn Anti-Nuke'),
      )
      .addStringOption((o) =>
        o
          .setName('action')
          .setDescription('Hành động tự động khi phát hiện phá hoại')
          .addChoices(
            { name: '🛡️ Cách ly (Tự động gỡ Role nguy hiểm của thủ phạm)', value: 'QUARANTINE' },
            { name: '🔒 Cách ly + Khóa kênh công khai khẩn cấp', value: 'QUARANTINE_AND_LOCKDOWN' },
            { name: '🔔 Chỉ gửi cảnh báo & ghim bản backup sạch', value: 'ALERT_ONLY' },
          ),
      ),
  );

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guildId || !interaction.guild) {
    return interaction.editReply('❌ Lệnh này chỉ có thể sử dụng trong máy chủ Discord.');
  }

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    return interaction.editReply('❌ Bạn cần quyền **Administrator** để quản lý Sao lưu & Khôi phục.');
  }

  const sub = interaction.options.getSubcommand();
  const rateCheck = BotGuard.checkAdminCommandRateLimit(interaction.user.id, `backup:${sub}`, {
    maxActions: 5,
    windowMs: 30_000,
  });
  if (!rateCheck.allowed) {
    return interaction.editReply({ content: rateCheck.reason, allowedMentions: { parse: [] } });
  }

  const headers = actorHeader(interaction.user);

  try {
    if (sub === 'create') {
      const kind = interaction.options.getString('kind') || 'FULL';
      const rawName = interaction.options.getString('name') || '';
      const pinned = interaction.options.getBoolean('pin') ?? false;
      const name = BotGuard.sanitizeInput(rawName, { maxLength: 120 });

      const res = await apiClient.post(
        '/api/backups',
        { kind, name, pinned, includeSqlite: true },
        { headers, timeout: 30_000 },
      );
      const bkp = res.data?.data;
      const s = bkp?.summary || {};

      const embed = new EmbedBuilder()
        .setColor(0x2ECC71)
        .setTitle('✅ Đã Tạo Bản Sao Lưu Thành Công')
        .setDescription(`Bản sao lưu **${bkp.name}** đã được lưu trữ an toàn.`)
        .addFields(
          { name: '🆔 Mã Backup', value: `\`${bkp.id}\``, inline: true },
          { name: '📦 Phân loại', value: KIND_LABELS[bkp.kind] || bkp.kind, inline: true },
          { name: '📌 Trạng thái ghim', value: bkp.pinned ? '🔒 Đã ghim bảo vệ' : 'Không ghim', inline: true },
          {
            name: '🏰 Dữ liệu Guild',
            value: `• Roles: **${s.rolesCount || 0}**\n• Categories: **${s.categoriesCount || 0}**\n• Channels: **${s.channelsCount || 0}**`,
            inline: true,
          },
          {
            name: '🤖 Dữ liệu Bot',
            value: `• Cụm: **${s.clustersCount || 0}** · Options: **${s.optionsCount || 0}**\n• FAQs: **${s.faqsCount || 0}** · Tri thức AI: **${s.knowledgeCount || 0}**\n• SQLite Snapshot: **${bkp.hasSqliteFile ? 'Có (.db)' : 'Không'}**`,
            inline: true,
          },
          { name: '🔐 SHA-256 Checksum', value: `\`${String(bkp.checksum || '').slice(0, 24)}...\``, inline: false },
        )
        .setFooter({ text: `Tạo bởi ${interaction.user.username}` })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'list') {
      const kindFilter = interaction.options.getString('kind');
      const params = { limit: 10 };
      if (kindFilter && kindFilter !== 'ALL') params.kind = kindFilter;

      const res = await apiClient.get('/api/backups', { params, headers });
      const items = res.data?.data?.items || [];

      if (items.length === 0) {
        return interaction.editReply('📭 Chưa có bản sao lưu nào. Hãy dùng `/backup create` để chụp bản sao lưu đầu tiên.');
      }

      const lines = items.map((item, idx) => {
        const s = item.summary || {};
        const pinIcon = item.pinned ? '📌 ' : '';
        const dateStr = new Date(item.createdAt).toLocaleString('vi-VN');
        return `**${idx + 1}. ${pinIcon}${item.name}**\n└ ID: \`${item.id}\` · Loại: **${item.kind}** · ${dateStr}\n└ Guild: ${s.rolesCount || 0} roles, ${s.channelsCount || 0} kênh | Bot: ${s.optionsCount || 0} options, ${s.knowledgeCount || 0} bài KB`;
      });

      const embed = new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle(`🗂️ Danh Sách Bản Sao Lưu (${res.data?.data?.total || items.length})`)
        .setDescription(lines.join('\n\n'))
        .setFooter({ text: 'Dùng /backup info id:<mã> để so sánh hoặc /backup restore id:<mã> để khôi phục' })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'info') {
      const id = interaction.options.getString('id', true).trim();
      const res = await apiClient.get(`/api/backups/${encodeURIComponent(id)}`, { headers, timeout: 20_000 });
      const bkp = res.data?.data;
      const s = bkp?.summary || {};
      const gDiff = bkp?.diff?.guild?.summary || {};
      const bDiff = bkp?.diff?.bot?.summary || {};

      const embed = new EmbedBuilder()
        .setColor(0x3498DB)
        .setTitle(`🔍 Chi Tiết & So Sánh Bản Sao Lưu: ${bkp.name}`)
        .addFields(
          { name: '🆔 Mã Backup', value: `\`${bkp.id}\``, inline: true },
          { name: '📦 Phân loại', value: KIND_LABELS[bkp.kind] || bkp.kind, inline: true },
          { name: '📌 Ghim bảo vệ', value: bkp.pinned ? '🔒 Đang ghim' : 'Không', inline: true },
          {
            name: '📊 Thống kê trong bản lưu',
            value: `• Guild: **${s.rolesCount || 0}** roles, **${s.categoriesCount || 0}** danh mục, **${s.channelsCount || 0}** kênh\n• Bot: **${s.clustersCount || 0}** cụm, **${s.optionsCount || 0}** options, **${s.staffCount || 0}** staff, **${s.knowledgeCount || 0}** bài KB`,
            inline: false,
          },
          {
            name: '⚖️ Độ lệch hiện tại so với bản lưu (Live Diff)',
            value: [
              `• Role bị xóa/thiếu: **${gDiff.missingRoles ?? 0}** · Role bị sửa quyền/tên: **${gDiff.modifiedRoles ?? 0}**`,
              `• Danh mục bị xóa: **${gDiff.missingCategories ?? 0}** · Kênh bị xóa: **${gDiff.missingChannels ?? 0}**`,
              `• Kênh bị sửa tên/quyền: **${gDiff.modifiedChannels ?? 0}** · Kênh lạ mới phát sinh: **${gDiff.extraChannels ?? 0}**`,
              `• Cấu hình Bot thay đổi: **${bDiff.configChanged ? 'Có' : 'Không'}** (${bDiff.optionsDiff ?? 0} options, ${bDiff.clustersDiff ?? 0} cụm khác biệt)`,
            ].join('\n'),
            inline: false,
          },
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'restore') {
      const id = interaction.options.getString('id', true).trim();
      const target = interaction.options.getString('target') || null;
      const guildMode = interaction.options.getString('mode') || 'SAFE_MERGE';

      const detailRes = await apiClient.get(`/api/backups/${encodeURIComponent(id)}`, { headers, timeout: 20_000 });
      const bkp = detailRes.data?.data;

      const confirmId = `backup_restore_confirm:${randomUUID()}`;
      const promptMsg = await interaction.editReply({
        content: [
          `⚠️ **XÁC NHẬN KHÔI PHỤC HỆ THỐNG TỪ BẢN SAO LƯU**`,
          `• Bản sao lưu: **${bkp.name}** (\`${bkp.id}\`)`,
          `• Phạm vi: **${target || bkp.kind}** · Chế độ Guild: \`${guildMode}\``,
          `• **Bảo vệ thông minh:** Kênh Ticket đang mở sẽ được giữ nguyên tuyệt đối; các kênh/role tạo lại sẽ được **tự động Remap ID** vào cấu hình Bot.`,
        ].join('\n'),
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(confirmId)
              .setLabel('Xác nhận Khôi phục ngay')
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
              .setCustomId(`${confirmId}:cancel`)
              .setLabel('Hủy bỏ')
              .setStyle(ButtonStyle.Secondary),
          ),
        ],
      });

      let confirmed = false;
      try {
        const click = await promptMsg.awaitMessageComponent({
          componentType: ComponentType.Button,
          time: 30_000,
          filter: (i) => i.user.id === interaction.user.id && [confirmId, `${confirmId}:cancel`].includes(i.customId),
        });
        await click.deferUpdate();
        confirmed = click.customId === confirmId;
      } catch {
        return interaction.editReply({ content: '⏳ Đã hết thời gian xác nhận khôi phục.', components: [] });
      }

      if (!confirmed) {
        return interaction.editReply({ content: '✅ Đã hủy thao tác khôi phục.', components: [] });
      }

      await interaction.editReply({
        content: '⏳ **Đang tiến hành khôi phục Guild & Bot...** Quá trình này có thể mất vài giây để đồng bộ với Discord API.',
        components: [],
      });

      const restoreRes = await apiClient.post(
        `/api/backups/${encodeURIComponent(id)}/restore`,
        {
          target,
          guildMode,
          autoRemapIds: true,
        },
        { headers, timeout: 120_000 },
      );

      clearConfigCache();
      const log = restoreRes.data?.data;
      const gRep = log?.report?.guild;
      const bRep = log?.report?.bot;
      const remapRep = log?.report?.remap;

      const doneEmbed = new EmbedBuilder()
        .setColor(0x2ECC71)
        .setTitle('✅ Hoàn Tất Khôi Phục Hệ Thống!')
        .setDescription(`Đã khôi phục thành công từ bản sao lưu **${bkp.name}** (\`${bkp.id}\`).`)
        .addFields(
          {
            name: '🏰 Kết quả Khôi phục Guild',
            value: gRep
              ? `• Role tạo mới: **${gRep.rolesCreated}** · Role cập nhật: **${gRep.rolesUpdated}**\n• Danh mục tạo mới: **${gRep.categoriesCreated}** · Kênh tạo mới: **${gRep.channelsCreated}**\n• Kênh cập nhật: **${gRep.channelsUpdated}** · Kênh rác đã xóa: **${gRep.extraChannelsDeleted}**\n• Kênh Ticket được bảo vệ: **${gRep.protectedTicketChannelsSkipped}**`
              : 'Không áp dụng (chỉ khôi phục Bot)',
            inline: false,
          },
          {
            name: '🤖 Kết quả Khôi phục Bot & Tự động Remap ID',
            value: [
              bRep
                ? `• GuildConfig: **${bRep.guildConfigRestored ? 'Đã khôi phục' : 'Bỏ qua'}** · Cụm: **${bRep.clustersUpserted}** · Options: **${bRep.optionsUpserted}**\n• Staff: **${bRep.staffUpserted}** · FAQs: **${bRep.faqsUpserted}** · Bài tri thức AI: **${bRep.knowledgeUpserted}**`
                : '• Giữ nguyên dữ liệu cấu hình Bot hiện tại',
              `• Tự động Remap ID Discord mới: **${remapRep?.totalReferencesUpdated || 0} tham chiếu** đã được đồng bộ tự động!`,
              log?.preBackupId ? `• Bản chụp an toàn trước khôi phục: \`${log.preBackupId}\`` : '',
            ].filter(Boolean).join('\n'),
            inline: false,
          },
        )
        .setTimestamp();

      return interaction.editReply({ content: '', embeds: [doneEmbed], components: [] });
    }

    if (sub === 'antinuke') {
      const enabled = interaction.options.getBoolean('enabled');
      const action = interaction.options.getString('action');

      let policy;
      if (enabled !== null || action !== null) {
        const payload = {};
        if (enabled !== null) payload.antiNukeEnabled = enabled;
        if (action !== null) payload.antiNukeAction = action;
        const res = await apiClient.put('/api/backups/policy', payload, { headers });
        policy = res.data?.data;
        clearAntiNukePolicyCache();
      } else {
        const res = await apiClient.get('/api/backups/policy', { headers });
        policy = res.data?.data;
      }

      const embed = new EmbedBuilder()
        .setColor(policy.antiNukeEnabled ? 0x2ECC71 : 0xF39C12)
        .setTitle('🛡️ Cấu Hình Lá Chắn Anti-Nuke & Auto-Backup')
        .addFields(
          { name: 'Trạng thái Anti-Nuke', value: policy.antiNukeEnabled ? '🟢 Đang bật bảo vệ' : '🔴 Đang tắt', inline: true },
          { name: 'Hành động xử lý', value: `\`${policy.antiNukeAction}\``, inline: true },
          { name: 'Cửa sổ theo dõi', value: `${policy.antiNukeWindowSeconds} giây`, inline: true },
          {
            name: 'Ngưỡng kích hoạt chặn',
            value: `• Xóa kênh: **≥ ${policy.antiNukeMaxChannelDelete} lần**\n• Xóa Role: **≥ ${policy.antiNukeMaxRoleDelete} lần**\n• Ban/Kick: **≥ ${policy.antiNukeMaxBanKick} lần**`,
            inline: true,
          },
          {
            name: 'Lịch Auto-Backup định kỳ',
            value: `• Trạng thái: **${policy.autoBackupEnabled ? 'Đang bật' : 'Đang tắt'}**\n• Chu kỳ: **Mỗi ${policy.intervalHours} giờ**\n• Lưu tối đa: **${policy.retentionCount} bản tự động**`,
            inline: true,
          },
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }
  } catch (error) {
    const message = error.response?.data?.message || error.message || 'Lỗi không xác định';
    logger.error(`[Command /backup ${sub}]`, message);
    return interaction.editReply({ content: `❌ Không thể thực hiện lệnh \`/backup ${sub}\`: ${message}`, components: [] });
  }
}
