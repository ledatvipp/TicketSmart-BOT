import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { BotGuard } from '../security/botGuard.js';
import apiClient, { getConfig } from '../utils/api.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import { renderAiSummaryCardPng } from '../utils/changelog-banner.js';
import logger from '../utils/logger.js';

function hasAiAdminPermission(interaction) {
  return Boolean(
    interaction?.inGuild?.() !== false
    && interaction?.guildId
    && (
      interaction?.memberPermissions?.has?.(PermissionFlagsBits.ModerateMembers)
      || interaction?.memberPermissions?.has?.(PermissionFlagsBits.Administrator)
      || interaction?.guild?.ownerId === interaction?.user?.id
    ),
  );
}

function isStrictAdmin(interaction) {
  return Boolean(
    interaction?.memberPermissions?.has?.(PermissionFlagsBits.Administrator)
    || interaction?.guild?.ownerId === interaction?.user?.id,
  );
}

function formatUsd(amount) {
  const num = Number(amount) || 0;
  return num >= 1 ? `$${num.toFixed(2)}` : `$${num.toFixed(4)}`;
}

function buildAskActionRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ai_admin_ask_followup')
      .setLabel('💬 Hỏi tiếp')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('ai_admin_ask_clear')
      .setLabel('🧹 Xóa ngữ cảnh')
      .setStyle(ButtonStyle.Secondary),
  );
}

function buildAskEmbed(interaction, question, data = {}) {
  const turnCount = Number(data?.turnCount) || 1;
  return new EmbedBuilder()
    .setColor(0xF59E0B)
    .setAuthor({
      name: `AI Admin Copilot • ${data?.modelUsed || 'MiniMax / OpenRouter'}`,
      iconURL: interaction.client.user?.displayAvatarURL?.() || undefined,
    })
    .setTitle(`💡 Câu hỏi: ${String(question || '').slice(0, 195)}`)
    .setDescription(data?.answer || 'Không có câu trả lời.')
    .setFooter({
      text: `Ngữ cảnh: ${data?.contextType || 'LIVE'} • Hội thoại lượt ${turnCount}/3 • Chỉ hiển thị với bạn`,
    })
    .setTimestamp();
}

function renderProgressBar(percent = 0, width = 10) {
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  const filled = Math.round((pct / 100) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))} ${Math.round(pct)}%`;
}

function formatResetRelative(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const sec = n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
  return `<t:${sec}:R>`;
}

export const data = new SlashCommandBuilder()
  .setName('ai-admin')
  .setDescription('Trung tâm AI Quản trị (MiniMax / OpenRouter): Tóm tắt, báo cáo vận hành & sức khỏe AI')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addSubcommand((sc) =>
    sc
      .setName('summarize-chat')
      .setDescription('Dùng AI tóm tắt nhanh nội dung thảo luận gần đây trong kênh chat')
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setDescription('Kênh cần tóm tắt (mặc định là kênh hiện tại)')
          .addChannelTypes(ChannelType.GuildText)
      )
      .addIntegerOption((o) =>
        o
          .setName('count')
          .setDescription('Số lượng tin nhắn gần nhất cần đọc (10–45, mặc định 30)')
          .setMinValue(10)
          .setMaxValue(45)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('audit-conflict')
      .setDescription('Dùng AI phân tích tranh cãi/gây war trong kênh và gợi ý hướng xử lý')
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setDescription('Kênh cần phân tích xung đột (mặc định là kênh hiện tại)')
          .addChannelTypes(ChannelType.GuildText)
      )
      .addIntegerOption((o) =>
        o
          .setName('count')
          .setDescription('Số tin nhắn gần nhất cần phân tích (10–45, mặc định 35)')
          .setMinValue(10)
          .setMaxValue(45)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('ask')
      .setDescription('Hỏi đáp đa lượt với Trợ lý AI Quản trị về Guild, Roles, Tickets, Cụm & SLA')
      .addStringOption((o) =>
        o
          .setName('question')
          .setDescription('Câu hỏi của bạn (VD: Liệt kê danh sách Admin, hoặc Tổng quan ticket đang mở)')
          .setMaxLength(800)
          .setRequired(true)
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('digest')
      .setDescription('Tạo báo cáo điều hành AI (Ticket, SLA, Đánh giá, Góp ý) kèm ảnh Infographic Vàng Cam')
      .addStringOption((o) =>
        o
          .setName('khung_gio')
          .setDescription('Khung thời gian thống kê (mặc định 24 giờ qua)')
          .addChoices(
            { name: '🕒 24 giờ qua', value: '24' },
            { name: '📅 7 ngày qua', value: '168' },
          )
      )
  )
  .addSubcommand((sc) =>
    sc
      .setName('ai-health')
      .setDescription('Xem hạn mức MiniMax Coding Plan, thống kê AI DB và hiệu năng runtime')
  )
  .addSubcommand((sc) =>
    sc
      .setName('server-security')
      .setDescription('Quét bảo mật toàn diện Server Discord, phân quyền Role, trạng thái Anti-Toxic & sức khỏe Bot')
  );

export async function handleAiAdminInteraction(interaction) {
  if (!interaction?.customId?.startsWith('ai_admin_')) return false;
  if (!interaction.guildId || !hasAiAdminPermission(interaction)) {
    await interaction.reply({
      content: '❌ Bạn cần quyền **Moderate Members** hoặc **Administrator** để thao tác AI Copilot.',
      ephemeral: true,
    }).catch(() => {});
    return true;
  }

  if (interaction.isButton?.()) {
    if (interaction.customId === 'ai_admin_ask_followup') {
      const modal = new ModalBuilder()
        .setCustomId('ai_admin_ask_modal')
        .setTitle('Hỏi tiếp AI Admin Copilot')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('question')
              .setLabel('Câu hỏi tiếp theo (giữ ngữ cảnh trước)')
              .setPlaceholder('VD: Vậy ticket nào đang ưu tiên cao nhất?')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true)
              .setMaxLength(800),
          ),
        );
      await interaction.showModal(modal);
      return true;
    }

    if (interaction.customId === 'ai_admin_ask_clear') {
      await interaction.deferUpdate();
      await apiClient.post('/api/intelligence/bot/admin-assist', {
        mode: 'ClearCopilotHistory',
        guildId: interaction.guildId,
        actorId: interaction.user.id,
      }).catch(() => {});
      await interaction.followUp({
        content: '🧹 Đã xóa bộ nhớ ngữ cảnh hội thoại AI Admin Copilot của bạn.',
        ephemeral: true,
      }).catch(() => {});
      return true;
    }
  }

  if (interaction.isModalSubmit?.() && interaction.customId === 'ai_admin_ask_modal') {
    await interaction.deferReply({ ephemeral: true });
    const aiLimit = BotGuard.checkAiCommandRateLimit(interaction.user.id);
    if (!aiLimit.allowed) {
      await interaction.editReply({ content: aiLimit.reason, allowedMentions: { parse: [] } });
      return true;
    }
    const question = interaction.fields.getTextInputValue('question')?.trim();
    const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
      mode: 'AskCopilot',
      guildId: interaction.guildId,
      question,
      actorId: interaction.user.id,
      actorName: interaction.user.displayName || interaction.user.username,
    });
    const data = resp.data?.data || {};
    await interaction.editReply({
      embeds: [buildAskEmbed(interaction, question, data)],
      components: [buildAskActionRow()],
      allowedMentions: { parse: [] },
    });
    return true;
  }

  return false;
}

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });

  if (!interaction.guildId || !interaction.guild) {
    return interaction.editReply('❌ Lệnh này chỉ dùng trong máy chủ Discord.');
  }

  if (!hasAiAdminPermission(interaction)) {
    return interaction.editReply('❌ Bạn cần quyền **Moderate Members** hoặc **Administrator** để sử dụng Trợ lý AI Quản trị.');
  }

  const sub = interaction.options.getSubcommand();

  try {
    if (sub === 'server-security') {
      const guild = interaction.guild;
      await Promise.all([
        guild.roles.fetch().catch(() => {}),
        guild.members.fetch().catch(() => {}),
        guild.channels.fetch().catch(() => {}),
      ]);

      const everyone = guild.roles.everyone;
      const dangerousOnEveryone = [];
      const everyoneChecks = [
        [PermissionFlagsBits.Administrator, 'Administrator'],
        [PermissionFlagsBits.ManageGuild, 'ManageGuild'],
        [PermissionFlagsBits.ManageRoles, 'ManageRoles'],
        [PermissionFlagsBits.ManageChannels, 'ManageChannels'],
        [PermissionFlagsBits.BanMembers, 'BanMembers'],
        [PermissionFlagsBits.KickMembers, 'KickMembers'],
        [PermissionFlagsBits.MentionEveryone, 'MentionEveryone'],
        [PermissionFlagsBits.ManageWebhooks, 'ManageWebhooks'],
      ];
      for (const [bit, name] of everyoneChecks) {
        if (everyone.permissions.has(bit)) dangerousOnEveryone.push(name);
      }

      const adminRoles = [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed && r.permissions.has(PermissionFlagsBits.Administrator))
        .sort((a, b) => b.position - a.position);

      const adminBots = [...guild.members.cache.values()].filter(
        (m) => m.user?.bot && m.permissions.has(PermissionFlagsBits.Administrator)
      );

      const cfgResp = await getConfig().catch(() => null);
      const rawCfg = cfgResp?.data || cfgResp || {};
      const modCfg = normalizeModerationConfig(rawCfg.moderationConfig);
      let claudeModelInfo = 'Chưa cấu hình';
      try {
        const parsedClaude = typeof rawCfg.claudeConfig === 'string'
          ? JSON.parse(rawCfg.claudeConfig || '{}')
          : (rawCfg.claudeConfig || {});
        if (parsedClaude?.answerModel || parsedClaude?.screenModel) {
          claudeModelInfo = `\`${parsedClaude.answerModel || 'claude-opus-5-5'}\` / \`${parsedClaude.screenModel || 'claude-haiku-5-5'}\``;
        }
      } catch {
        claudeModelInfo = '`claude-opus-5-5` / `claude-haiku-5-5`';
      }

      const memMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      const uptimeMin = Math.floor(process.uptime() / 60);
      const wsPing = interaction.client.ws.ping;

      const securityScore =
        100 -
        dangerousOnEveryone.length * 20 -
        (modCfg.enabled ? 0 : 10) -
        (adminBots.length > 8 ? 10 : 0);

      const embed = new EmbedBuilder()
        .setColor(dangerousOnEveryone.length > 0 ? 0xE74C3C : securityScore >= 90 ? 0x2ECC71 : 0xF1C40F)
        .setTitle(`🛡️ Báo Cáo An Ninh & Sức Khỏe Hệ Thống — ${guild.name}`)
        .setDescription(
          `Điểm an toàn cấu hình: **${Math.max(0, securityScore)}/100** • Thành viên: **${guild.memberCount}** • Kênh: **${guild.channels.cache.size}**`
        )
        .addFields(
          {
            name: '🔒 Quyền hạn @everyone',
            value: dangerousOnEveryone.length
              ? `🔴 **Cảnh báo:** Role @everyone đang bật quyền nhạy cảm: \`${dangerousOnEveryone.join(', ')}\``
              : '🟢 **An toàn:** Role @everyone không chứa quyền quản trị nguy hiểm.',
            inline: false,
          },
          {
            name: `👑 Roles có quyền Administrator (${adminRoles.length})`,
            value: adminRoles.length
              ? adminRoles.slice(0, 8).map((r) => `<@&${r.id}> (${r.members.size} người)`).join(' • ')
              : 'Không có',
            inline: false,
          },
          {
            name: `🤖 Bots có quyền Administrator (${adminBots.length})`,
            value: adminBots.length
              ? adminBots.slice(0, 10).map((b) => `<@${b.id}>`).join(' • ')
              : 'Không có bot nào giữ quyền Administrator',
            inline: false,
          },
          {
            name: '⚔️ Lá chắn Anti-Toxic & Anti-War',
            value: [
              `• Trạng thái kiểm duyệt: **${modCfg.enabled ? '🟢 Đang bật' : '🟡 Đang tắt'}** (${modCfg.channelIds.length} kênh giám sát)`,
              `• Anti-Toxic: **${modCfg.antiToxicEnabled ? 'Bật' : 'Tắt'}** • Tự xóa tin Toxic nặng: **${modCfg.autoDeleteToxic ? 'Bật' : 'Tắt'}**`,
              `• Anti-War: **${modCfg.antiWarEnabled ? 'Bật' : 'Tắt'}** • Slowmode hạ nhiệt: **${modCfg.warSlowmodeSeconds}s**`,
            ].join('\n'),
            inline: false,
          },
          {
            name: '⚡ Hiệu năng Bot & AI Runtime',
            value: `• Ping Discord WS: **${wsPing}ms** • RAM (RSS): **${memMb} MB** • Uptime: **${uptimeMin} phút**\n• AI Chính: \`${rawCfg.aiProvider || 'openrouter'}\` (\`${rawCfg.openRouterModel || process.env.OPENROUTER_MODEL || 'anthropic/claude-haiku-5.5'}\`)\n• MiniMax: \`${rawCfg.miniMaxModel || process.env.MINIMAX_MODEL || 'MiniMax-M3.1-Flash'}\` • Claude API: ${claudeModelInfo}`,
            inline: false,
          }
        )
        .setFooter({ text: 'BotGuard Security Scanner • Dữ liệu thời gian thực' })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    if (sub === 'ai-health') {
      const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
        mode: 'AiHealthReport',
        guildId: interaction.guildId,
      });
      const report = resp.data?.data || {};
      const cfg = report.config || {};
      const providers = report.providerStatus?.providers || {};
      const claude = report.claudeStatus || {};
      const quota = report.miniMaxQuota;
      const byProv = report.dbUsage?.byProvider || {};
      const light = report.lightAiMetrics || {};
      const showHints = isStrictAdmin(interaction);
      const maskHint = (hint) => (showHints ? ` (${hint || 'none'})` : '');

      const claudeReadyLabel = claude.configured
        ? `🟢 Sẵn sàng${claude.lastTestStatus === 'ok' ? ' • OK' : ''}`
        : '🔴 Chưa có Key';
      const providerLines = [
        `• **MiniMax**: ${providers.minimax?.ready ? '🟢 Sẵn sàng' : '🔴 Chưa có Key'} • \`${cfg.miniMaxModel || 'MiniMax-M3.1-Flash'}\`${maskHint(providers.minimax?.keyHint)}`,
        `• **OpenRouter**: ${providers.openrouter?.ready ? '🟢 Sẵn sàng' : '🔴 Chưa có Key'} • \`${cfg.openRouterModel || 'anthropic/claude-haiku-5.5'}\`${maskHint(providers.openrouter?.keyHint)}`,
        `• **Claude API**: ${claudeReadyLabel} • \`${claude.answerModel || 'claude-opus-5-5'}\` / \`${claude.screenModel || 'claude-haiku-5-5'}\`${maskHint(claude.keyHint)}`,
        claude.gatewayConfigured
          ? `• **Claude Gateway**: 🟢 Đã gắn${claude.gatewayLastTestStatus === 'ok' ? ' • OK' : ''}${maskHint(claude.gatewayKeyHint)}`
          : null,
        `• **Admin-Only:** ${cfg.aiAdminOnly ? '🔒 Bật' : '🔓 Tắt'} • **Provider chính:** \`${cfg.aiProvider || 'openrouter'}\``,
      ].filter(Boolean);

      const quotaLines = quota
        ? [
            `• **5 giờ:** \`${renderProgressBar(quota.intervalRemainingPercent)}\` (${formatResetRelative(quota.intervalEndTime)})`,
            `• **Tuần:** \`${renderProgressBar(quota.weeklyRemainingPercent)}\` (${formatResetRelative(quota.weeklyEndTime)})`,
          ]
        : ['• *Chưa lấy được hạn mức Coding Plan (chỉ áp dụng key `sk-cp-`).*'];

      const spend = claude.spend || {};
      const claudeBudgetLines = [];
      if (spend.tracked || spend.dailyLimitUsd > 0 || spend.totalLimitUsd > 0) {
        const dayPct = spend.dailyLimitUsd > 0 ? Math.min(100, (spend.todayUsd / spend.dailyLimitUsd) * 100) : 0;
        const totalPct = spend.totalLimitUsd > 0 ? Math.min(100, (spend.totalUsd / spend.totalLimitUsd) * 100) : 0;
        claudeBudgetLines.push(
          spend.dailyLimitUsd > 0
            ? `• **Hôm nay:** ${formatUsd(spend.todayUsd)} / ${formatUsd(spend.dailyLimitUsd)} \`${renderProgressBar(dayPct, 8)}\``
            : `• **Hôm nay:** ${formatUsd(spend.todayUsd)}`,
          `• **Tháng này:** ${formatUsd(spend.monthUsd)} • **Tổng:** ${formatUsd(spend.totalUsd)}${spend.totalLimitUsd > 0 ? ` / ${formatUsd(spend.totalLimitUsd)} (${Math.round(totalPct)}%)` : ''}`,
          spend.requests > 0 ? `• **Lượt ghi nhận:** \`${spend.requests.toLocaleString('vi-VN')}\` lượt` : '',
        );
      } else {
        claudeBudgetLines.push('• *Chưa ghi nhận chi phí Claude trong bảng `AiSpendDaily`.*');
      }

      const dbUsageLines = Object.entries(byProv).length
        ? Object.entries(byProv).map(
            ([name, u]) => `• **${name}**: \`${u.requests}\` lượt • Lỗi \`${u.failures}\` • \`${(u.inputTokens + u.outputTokens).toLocaleString('vi-VN')}\` tok`,
          )
        : ['• *Chưa ghi nhận lượt gọi AI nào trong Database.*'];

      const lightProviders = Object.entries(light.providers || {}).map(
        ([p, s]) => `${p}: ${s.successes}/${s.attempts} (${s.avgLatencyMs}ms)`,
      );

      const embed = new EmbedBuilder()
        .setColor(0xF59E0B)
        .setTitle(`🤖 Sức Khỏe & Hạn Mức AI — ${interaction.guild.name}`)
        .setDescription('Theo dõi **MiniMax**, **OpenRouter**, **Claude API**, ngân sách & hiệu năng Light AI Engine.')
        .addFields(
          { name: '⚙️ Trạng thái Providers', value: providerLines.join('\n'), inline: false },
          { name: '🔋 MiniMax Coding Plan', value: quotaLines.join('\n'), inline: true },
          { name: '💰 Ngân sách & Chi phí Claude', value: claudeBudgetLines.filter(Boolean).join('\n'), inline: true },
          { name: '📊 AI Usage (Database)', value: dbUsageLines.join('\n'), inline: false },
          {
            name: '⚡ Light AI Engine (Runtime)',
            value: [
              `• Lượt xử lý: \`${light.totalRequests || 0}\` • Cache hits: \`${light.cacheHits || 0}\` • JSON Repair: \`${light.jsonRepairRescues || 0}\``,
              `• Model gần nhất: \`${light.lastModel || 'Chưa có'}\` (${light.lastLatencyMs || 0}ms)`,
              lightProviders.length ? `• Chi tiết: ${lightProviders.join(' • ')}` : '',
            ].filter(Boolean).join('\n'),
            inline: false,
          },
        )
        .setFooter({ text: showHints ? 'IS7MC AI Observatory • Chế độ Admin đầy đủ' : 'IS7MC AI Observatory • Đã ẩn keyHint' })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
    }

    // Các subcommand sử dụng AI (ưu tiên MiniMax -> fallback OpenRouter)
    const aiLimit = BotGuard.checkAiCommandRateLimit(interaction.user.id);
    if (!aiLimit.allowed) {
      return interaction.editReply({ content: aiLimit.reason, allowedMentions: { parse: [] } });
    }

    if (sub === 'ask') {
      const question = interaction.options.getString('question', true);
      const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
        mode: 'AskCopilot',
        guildId: interaction.guildId,
        question,
        actorId: interaction.user.id,
        actorName: interaction.user.displayName || interaction.user.username,
      });

      const data = resp.data?.data || {};
      return interaction.editReply({
        embeds: [buildAskEmbed(interaction, question, data)],
        components: [buildAskActionRow()],
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'digest') {
      const rangeHours = interaction.options.getString('khung_gio') === '168' ? 168 : 24;
      const rangeTag = rangeHours >= 168 ? '7 NGÀY QUA' : '24 GIỜ QUA';
      const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
        mode: 'ServerDigest',
        guildId: interaction.guildId,
        rangeHours,
      });
      const digest = resp.data?.data || {};
      const stats = digest.stats || {};
      const statusTone = digest.statusLabel === 'QUÁ TẢI' ? 'danger' : digest.statusLabel === 'CẦN CHÚ Ý' ? 'warn' : 'amber';
      const embedColor = digest.statusLabel === 'QUÁ TẢI' ? 0xE74C3C : digest.statusLabel === 'CẦN CHÚ Ý' ? 0xF59E0B : 0xF97316;

      const embed = new EmbedBuilder()
        .setColor(embedColor)
        .setTitle(`📊 Báo Cáo Điều Hành AI (${rangeTag}) — ${interaction.guild.name}`)
        .setDescription(digest.summary || 'Đã hoàn tất tổng hợp dữ liệu vận hành máy chủ.')
        .addFields(
          {
            name: '🎫 Ticket & SLA',
            value: `Mở mới: **${stats.ticketsOpened ?? 0}** • Đã đóng: **${stats.ticketsClosed ?? 0}** • Đang mở: **${stats.activeTickets ?? 0}** • Trễ SLA: **${stats.slaBreachedActive ?? 0}**`,
            inline: false,
          },
          {
            name: '⭐ Đánh giá & Cộng đồng',
            value: `Rating TB: **${stats.avgRating !== null && stats.avgRating !== undefined ? `${stats.avgRating}/5★ (${stats.ratingCount || 0})` : 'Chưa có'}** • Góp ý chờ duyệt: **${stats.pendingSuggestions ?? 0}** • Hồ sơ kiểm duyệt: **${stats.moderationCases ?? 0}**`,
            inline: false,
          },
          {
            name: '📌 Các Điểm Trọng Tâm',
            value: Array.isArray(digest.keyPoints) && digest.keyPoints.length
              ? digest.keyPoints.map((pt) => `• ${pt}`).join('\n').slice(0, 1000)
              : '• Chưa có biến động bất thường.',
            inline: false,
          },
          {
            name: '💡 Khuyến Nghị Vận Hành',
            value: digest.recommendation || 'Tiếp tục duy trì nhịp hỗ trợ hiện tại.',
            inline: false,
          },
        )
        .setFooter({ text: `AI Executive Digest • ${digest.modelUsed || 'MiniMax'} • Chỉ hiển thị với bạn` })
        .setTimestamp();

      const files = [];
      try {
        const rendered = await renderAiSummaryCardPng({
          title: 'Báo Cáo Điều Hành Máy Chủ',
          channelTag: rangeTag,
          subtitle: `Tổng hợp KPI hỗ trợ, cộng đồng & an ninh (${interaction.guild.name})`,
          summary: digest.summary,
          keyPoints: Array.isArray(digest.keyPoints) ? digest.keyPoints : [],
          recommendation: digest.recommendation,
          metrics: [
            { label: 'MỞ MỚI', value: String(stats.ticketsOpened ?? 0).padStart(2, '0') },
            { label: 'ĐÃ ĐÓNG', value: String(stats.ticketsClosed ?? 0).padStart(2, '0') },
            { label: 'ĐÁNH GIÁ', value: stats.avgRating !== null && stats.avgRating !== undefined ? `${stats.avgRating}/5` : 'Chưa có' },
            { label: 'GÓP Ý CHỜ', value: String(stats.pendingSuggestions ?? 0).padStart(2, '0') },
          ],
          badgeLabel: 'AI EXECUTIVE DIGEST',
          statusLabel: digest.statusLabel || 'ỔN ĐỊNH',
          statusTone,
          modelUsed: digest.modelUsed || 'MiniMax-M3.1-Flash',
          serverName: interaction.guild?.name || 'IS7MC NETWORK',
          fileSlug: `digest_${rangeHours}h`,
          theme: 'amber',
        });
        files.push(new AttachmentBuilder(rendered.buffer, { name: rendered.fileName }));
        embed.setImage(`attachment://${rendered.fileName}`);
      } catch (renderErr) {
        logger.warn(`[Command /ai-admin digest] Không tạo được ảnh AI Summary: ${renderErr.message}`);
      }

      return interaction.editReply({
        embeds: [embed],
        ...(files.length > 0 ? { files } : {}),
        allowedMentions: { parse: [] },
      });
    }

    // summarize-chat | audit-conflict
    const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
    const count = interaction.options.getInteger('count') || (sub === 'audit-conflict' ? 35 : 30);

    if (!targetChannel || !targetChannel.isTextBased?.()) {
      return interaction.editReply('❌ Kênh được chọn không hỗ trợ đọc tin nhắn văn bản.');
    }

    const fetched = await targetChannel.messages.fetch({ limit: count });
    const messages = [...fetched.values()]
      .filter((m) => !m.author?.bot && (m.content || '').trim().length > 0)
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => ({
        id: m.id,
        userId: m.author.id,
        authorName: m.member?.displayName || m.author.displayName || m.author.username,
        content: m.content,
        timestamp: m.createdTimestamp,
      }));

    const resp = await apiClient.post('/api/intelligence/bot/admin-assist', {
      mode: 'SummarizeChannel',
      submode: sub === 'audit-conflict' ? 'conflict' : 'summarize',
      guildId: interaction.guildId,
      channelName: targetChannel.name || 'chat',
      messages,
    });

    const report = resp.data?.data;
    const severityColor =
      report?.severity === 'CĂNG THẲNG'
        ? 0xE74C3C
        : report?.severity === 'CẦN CHÚ Ý'
          ? 0xF1C40F
          : 0x2ECC71;

    const embed = new EmbedBuilder()
      .setColor(severityColor)
      .setTitle(
        sub === 'audit-conflict'
          ? `⚖️ Báo Cáo Phân Tích Tranh Cãi & An Ninh — #${targetChannel.name}`
          : `📝 Tóm Tắt Nhanh Nội Dung Kênh — #${targetChannel.name}`
      )
      .setDescription(report?.summary || 'Đã hoàn tất phân tích kênh.')
      .addFields(
        {
          name: '🚦 Mức Độ Nhiệt Độ Kênh',
          value: `**${report?.severity || 'AN TOÀN'}** (${messages.length} tin nhắn được phân tích)`,
          inline: true,
        },
        {
          name: '🤖 Model Thực Thi',
          value: `\`${report?.modelUsed || 'MiniMax / OpenRouter'}\``,
          inline: true,
        },
        {
          name: '📌 Các Điểm Chính / Diễn Biến',
          value:
            Array.isArray(report?.keyPoints) && report.keyPoints.length
              ? report.keyPoints.map((pt) => `• ${pt}`).join('\n').slice(0, 1000)
              : '• Không có điểm bất thường.',
          inline: false,
        },
        {
          name: '💡 Khuyến Nghị Cho Admin',
          value: report?.recommendation || 'Không cần can thiệp.',
          inline: false,
        }
      )
      .setFooter({ text: 'BotGuard Protected AI Analysis • Chỉ hiển thị với bạn' })
      .setTimestamp();

    const files = [];
    try {
      const rendered = await renderAiSummaryCardPng({
        title:
          sub === 'audit-conflict'
            ? 'Phân Tích Tranh Cãi & An Ninh'
            : 'Tóm Tắt Nhanh Nội Dung Kênh',
        channelTag: `#${targetChannel.name || 'chat'}`,
        subtitle: 'Báo cáo phân tích bởi AI Watchdog & Copilot',
        summary: report?.summary || 'Đã hoàn tất phân tích kênh.',
        keyPoints: Array.isArray(report?.keyPoints) ? report.keyPoints : [],
        recommendation: report?.recommendation || 'Không cần can thiệp.',
        metrics: [
          { label: 'TIN NHẮN', value: String(messages.length).padStart(2, '0') },
          { label: 'ĐIỂM CHÍNH', value: String(Array.isArray(report?.keyPoints) ? report.keyPoints.length : 0).padStart(2, '0') },
        ],
        badgeLabel: sub === 'audit-conflict' ? 'AI CONFLICT AUDIT' : 'AI CHANNEL SUMMARY',
        statusLabel: report?.severity || 'AN TOÀN',
        modelUsed: report?.modelUsed || 'MiniMax-M3.1-Flash',
        serverName: interaction.guild?.name || 'IS7MC NETWORK',
        fileSlug: targetChannel.name || 'channel',
        theme: 'amber',
      });
      files.push(new AttachmentBuilder(rendered.buffer, { name: rendered.fileName }));
      embed.setImage(`attachment://${rendered.fileName}`);
    } catch (renderErr) {
      logger.warn(`[Command /ai-admin ${sub}] Không tạo được ảnh AI Summary: ${renderErr.message}`);
    }

    return interaction.editReply({
      embeds: [embed],
      ...(files.length > 0 ? { files } : {}),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.error(`[Command /ai-admin ${sub}] Lỗi:`, error.message);
    return interaction.editReply({ content: `❌ Không thể xử lý yêu cầu AI Admin: ${error.message}` });
  }
}
