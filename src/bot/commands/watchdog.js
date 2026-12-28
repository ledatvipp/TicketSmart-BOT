// ========================
// Slash Command: /watchdog
// Quản lý Anti-Toxic & AI Watchdog (SkyBotNet Hybrid) trực tiếp trên Discord
// ========================

import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
} from 'discord.js';
import apiClient, { clearConfigCache } from '../utils/api.js';
import logger from '../utils/logger.js';
import { buildBotActorHeaders, sanitizeDiscordText } from '../services/changelogStudioService.js';
import {
  verifyControlGuildAdmin,
  openControlTab,
} from '../handlers/controlInteractionHandler.js';
import { normalizeModerationConfig } from '../../moderation/config.js';
import {
  toxicEvidence,
  rmtEvidence,
  scamEvidence,
  looksLikeServerPriceChat,
} from '../../moderation/policy.js';
import { evaluateSingleIdentityName } from '../../moderation/nicknameGuard.js';
import { scanGuildMemberNicknames } from '../handlers/nicknameGuardHandler.js';

export const data = new SlashCommandBuilder()
  .setName('watchdog')
  .setDescription('Cấu hình Anti-Toxic 2 lớp & MiniMax/OpenRouter AI Watchdog')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName('panel')
      .setDescription('Mở bảng điều khiển AI Provider (MiniMax/OpenRouter) & Anti-Toxic'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('channel')
      .setDescription('Quản lý kênh được Watchdog bảo vệ & kênh ghi Log vi phạm')
      .addStringOption((opt) =>
        opt
          .setName('hanh_dong')
          .setDescription('Thao tác với kênh Watchdog')
          .setRequired(true)
          .addChoices(
            { name: 'Thêm kênh theo dõi (add)', value: 'add' },
            { name: 'Gỡ kênh theo dõi (remove)', value: 'remove' },
            { name: 'Xem danh sách kênh (list)', value: 'list' },
            { name: 'Đặt làm kênh Log vi phạm (set-log)', value: 'set-log' },
          ),
      )
      .addChannelOption((opt) =>
        opt
          .setName('kenh')
          .setDescription('Kênh muốn thao tác (để trống = kênh hiện tại)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('keyword')
      .setDescription('Quản lý từ khóa chặn cứng & bộ nhớ AI tự học')
      .addStringOption((opt) =>
        opt
          .setName('hanh_dong')
          .setDescription('Thao tác với từ khóa / patterns AI')
          .setRequired(true)
          .addChoices(
            { name: 'Thêm từ khóa chặn (add)', value: 'add' },
            { name: 'Xóa từ khóa chặn (remove)', value: 'remove' },
            { name: 'Xem danh sách từ khóa & AI patterns (list)', value: 'list' },
            { name: 'Xóa bộ nhớ patterns AI tự học (clear-learned)', value: 'clear-learned' },
          ),
      )
      .addStringOption((opt) =>
        opt
          .setName('tu_khoa')
          .setDescription('Từ hoặc cụm từ cần thêm/xóa (tối thiểu 2 ký tự)')
          .setRequired(false)
          .setMaxLength(80),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('test-message')
      .setDescription('Thử phân tích một câu chat qua Lớp 1 (Regex) và Lớp 2 (MiniMax/OpenRouter AI)')
      .addStringOption((opt) =>
        opt
          .setName('noi_dung')
          .setDescription('Câu chat cần kiểm tra')
          .setRequired(true)
          .setMaxLength(1000),
      )
      .addStringOption((opt) =>
        opt
          .setName('ngu_canh')
          .setDescription('Các câu chat trước đó (cách nhau bằng dấu ; hoặc |) để AI hiểu ngữ cảnh')
          .setRequired(false)
          .setMaxLength(1000),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('nickname')
      .setDescription('Quản lý & kiểm tra bộ lọc chặn đổi tên giả danh Staff (ADMIN, HELPER, POLICE, QUẢN LÝ...)')
      .addStringOption((opt) =>
        opt
          .setName('hanh_dong')
          .setDescription('Thao tác với bộ lọc tên hiển thị')
          .setRequired(true)
          .addChoices(
            { name: 'Thử kiểm tra một tên (test)', value: 'test' },
            { name: 'Xem cấu hình & danh sách từ khóa tên (list)', value: 'list' },
            { name: 'Thêm từ khóa tên cấm (block-add)', value: 'block-add' },
            { name: 'Gỡ từ khóa tên cấm (block-remove)', value: 'block-remove' },
            { name: 'Thêm ngoại lệ tên an toàn (allow-add)', value: 'allow-add' },
            { name: 'Gỡ ngoại lệ tên an toàn (allow-remove)', value: 'allow-remove' },
            { name: 'Quét thành viên đang mang tên dễ hiểu nhầm (scan)', value: 'scan' },
          ),
      )
      .addStringOption((opt) =>
        opt
          .setName('gia_tri')
          .setDescription('Tên cần test hoặc từ khóa cần thêm/gỡ (tối thiểu 2 ký tự)')
          .setRequired(false)
          .setMaxLength(60),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('thuc_hien')
          .setDescription('Áp dụng đổi lại tên khi chạy scan (False = chỉ xem trước)')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cooldown')
      .setDescription('Cấu hình cooldown chat riêng cho tài khoản chưa Xác thực')
      .addIntegerOption((opt) =>
        opt
          .setName('giay')
          .setDescription('Số giây giữa 2 tin nhắn (0–300, VD: 5)')
          .setRequired(false)
          .setMinValue(0)
          .setMaxValue(300),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('bat_tat')
          .setDescription('Bật hoặc tắt cooldown người chưa Xác thực')
          .setRequired(false),
      ),
  );

async function fetchModerationConfig(clientApi, headers) {
  const res = await clientApi.get('/api/config', { timeout: 10_000, headers });
  const rawConfig = res?.data?.data || {};
  return {
    rawConfig,
    modCfg: normalizeModerationConfig(rawConfig.moderationConfig || {}),
  };
}

async function saveModerationConfig(clientApi, headers, nextModCfg) {
  const normalized = normalizeModerationConfig(nextModCfg);
  await clientApi.put('/api/config', { moderationConfig: normalized }, { timeout: 10_000, headers });
  clearConfigCache();
  return normalized;
}

function parseContextMessages(rawContext = '') {
  if (!rawContext) return [];
  return String(rawContext)
    .split(/[;|\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-10)
    .map((content, idx) => ({
      id: `ctx-${idx + 1}`,
      authorName: `Player${idx + 1}`,
      content: content.slice(0, 300),
    }));
}

async function handleChannelSubcommand(interaction, clientApi, headers) {
  const action = interaction.options.getString('hanh_dong', true);
  const selectedChannel = interaction.options.getChannel('kenh');
  const targetChannelId = selectedChannel?.id || interaction.channelId;

  await interaction.deferReply({ ephemeral: true });
  const { modCfg } = await fetchModerationConfig(clientApi, headers);

  if (action === 'list') {
    const channelList = modCfg.channelIds.length > 0
      ? modCfg.channelIds.map((id) => `<#${id}> (\`${id}\`)`).join('\n')
      : '_Chưa giới hạn kênh cụ thể (mặc định giám sát toàn server trừ kênh ticket/loại trừ)._';

    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(modCfg.enabled ? 0x10b981 : 0xf59e0b)
          .setTitle('🛡️ Phạm vi Kênh Watchdog')
          .addFields(
            { name: 'Trạng thái Watchdog', value: modCfg.enabled ? '🟢 Đang BẬT' : '🔴 Đang TẮT', inline: true },
            { name: 'Kênh Log vi phạm', value: modCfg.logChannelId ? `<#${modCfg.logChannelId}>` : 'Chưa đặt', inline: true },
            { name: `Kênh theo dõi (${modCfg.channelIds.length})`, value: channelList.slice(0, 1024), inline: false },
          ),
      ],
    });
    return;
  }

  if (action === 'set-log') {
    const updated = await saveModerationConfig(clientApi, headers, {
      ...modCfg,
      logChannelId: targetChannelId,
    });
    await interaction.editReply({
      content: `✅ Đã đặt <#${updated.logChannelId}> làm kênh nhận Log vi phạm Watchdog.`,
    });
    return;
  }

  if (action === 'add') {
    const mergedIds = [...new Set([...modCfg.channelIds, targetChannelId])];
    const autoEnabled = !modCfg.enabled;
    const updated = await saveModerationConfig(clientApi, headers, {
      ...modCfg,
      enabled: true,
      channelIds: mergedIds,
    });
    await interaction.editReply({
      content: `✅ Đã thêm <#${targetChannelId}> vào danh sách theo dõi Watchdog (Tổng: **${updated.channelIds.length}** kênh)${autoEnabled ? ' và tự động **BẬT** Watchdog' : ''}.`,
    });
    return;
  }

  const filteredIds = modCfg.channelIds.filter((id) => id !== targetChannelId);
  const updated = await saveModerationConfig(clientApi, headers, {
    ...modCfg,
    channelIds: filteredIds,
  });
  await interaction.editReply({
    content: `🗑️ Đã gỡ <#${targetChannelId}> khỏi danh sách theo dõi Watchdog (Còn: **${updated.channelIds.length}** kênh).`,
  });
}

async function handleKeywordSubcommand(interaction, clientApi, headers) {
  const action = interaction.options.getString('hanh_dong', true);
  const rawKeyword = String(interaction.options.getString('tu_khoa') || '').toLowerCase().trim();

  await interaction.deferReply({ ephemeral: true });
  const { modCfg } = await fetchModerationConfig(clientApi, headers);

  if (action === 'list') {
    const blockedText = modCfg.blockedKeywords.length > 0
      ? modCfg.blockedKeywords.map((kw) => `\`${sanitizeDiscordText(kw, 40)}\``).join(', ')
      : '_Chưa có từ khóa chặn cứng tùy chỉnh._';
    const learnedText = modCfg.learnedPatterns.length > 0
      ? modCfg.learnedPatterns
        .slice(0, 15)
        .map((p) => `• \`${sanitizeDiscordText(p.pattern, 40)}\` (**${p.category}**, ${Math.round(p.confidence * 100)}%)`)
        .join('\n')
      : '_Chưa có pattern nào do AI tự học._';

    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x6366f1)
          .setTitle('📚 Từ khóa Chặn & Bộ nhớ AI Tự Học')
          .addFields(
            { name: `Từ khóa chặn cứng (${modCfg.blockedKeywords.length})`, value: blockedText.slice(0, 1024), inline: false },
            { name: `Patterns AI tự học (${modCfg.learnedPatterns.length}/60)`, value: learnedText.slice(0, 1024), inline: false },
          ),
      ],
    });
    return;
  }

  if (action === 'clear-learned') {
    await saveModerationConfig(clientApi, headers, {
      ...modCfg,
      learnedPatterns: [],
    });
    await interaction.editReply({
      content: '🧹 Đã xóa toàn bộ bộ nhớ `learnedPatterns` do AI tự học.',
    });
    return;
  }

  if (rawKeyword.length < 2) {
    await interaction.editReply({
      content: '❌ Vui lòng nhập `tu_khoa` có ít nhất 2 ký tự.',
    });
    return;
  }

  if (action === 'add') {
    const updated = await saveModerationConfig(clientApi, headers, {
      ...modCfg,
      blockedKeywords: [...new Set([...modCfg.blockedKeywords, rawKeyword])],
    });
    await interaction.editReply({
      content: `✅ Đã thêm từ khóa chặn \`${sanitizeDiscordText(rawKeyword, 60)}\` (Tổng: **${updated.blockedKeywords.length}**).`,
    });
    return;
  }

  const nextKeywords = modCfg.blockedKeywords.filter((kw) => kw !== rawKeyword);
  const updated = await saveModerationConfig(clientApi, headers, {
    ...modCfg,
    blockedKeywords: nextKeywords,
  });
  await interaction.editReply({
    content: `🗑️ Đã xóa từ khóa \`${sanitizeDiscordText(rawKeyword, 60)}\` (Còn: **${updated.blockedKeywords.length}**).`,
  });
}

async function handleTestMessageSubcommand(interaction, clientApi, headers) {
  const content = interaction.options.getString('noi_dung', true).trim();
  const contextRaw = interaction.options.getString('ngu_canh') || '';

  await interaction.deferReply({ ephemeral: true });
  const { modCfg } = await fetchModerationConfig(clientApi, headers);

  const serverPriceHit = looksLikeServerPriceChat(content);
  const scamHit = scamEvidence(content);
  const rmtHit = rmtEvidence(content);
  const toxicHit = toxicEvidence(content, modCfg);
  const layer1Hit = scamHit || rmtHit || toxicHit;

  const layer1Text = layer1Hit
    ? `🚨 **VI PHẠM** (\`${layer1Hit.category}\`, tin cậy \`${Math.round((layer1Hit.confidence || 0.9) * 100)}%\`)\n• Lý do: ${sanitizeDiscordText(layer1Hit.reason, 220)}`
    : `🟢 **Sạch (Bỏ qua để Lớp 2 đánh giá ngữ cảnh)**${serverPriceHit ? '\n• Miễn trừ chat giá nạp / khuyến mãi server (`looksLikeServerPriceChat`)' : ''}`;

  const channelId = interaction.channelId || 'test-channel';
  const contextMsgs = parseContextMessages(contextRaw);

  let layer2Text = '';
  let footerNote = 'Layer 1 (<5ms) + Layer 2 AI (MiniMax ưu tiên, OpenRouter dự phòng)';
  try {
    const res = await clientApi.post(
      '/api/intelligence/bot/watchdog-classify',
      {
        guildId: interaction.guildId || process.env.GUILD_ID || '',
        mode: 'batch',
        adminInitiated: true,
        messages: [
          {
            id: 'test-1',
            channelId,
            channelName: interaction.channel?.name || 'chat',
            authorId: interaction.user?.id || 'admin',
            authorName: interaction.user?.username || 'Tester',
            content,
          },
        ],
        contextByChannel: contextMsgs.length > 0 ? { [channelId]: contextMsgs } : {},
      },
      { timeout: 30_000, headers },
    );

    const data = res?.data?.data || {};
    const cls = Array.isArray(data.classifications) ? data.classifications[0] : null;
    if (data.skipped) {
      layer2Text = `⏸️ **Đã bỏ qua**: \`${sanitizeDiscordText(data.skipped, 80)}\``;
    } else if (!cls) {
      layer2Text = `⚪ **Không có kết quả phân loại** (Provider: \`${data.provider || 'none'}\`)`;
    } else {
      const catBadge = cls.category === 'clean' ? '🟢 CLEAN' : `🚨 ${String(cls.category).toUpperCase()}`;
      const triggerDelete = cls.category !== 'clean' && Number(cls.confidence) >= modCfg.aiWatchdogMinConfidence;
      layer2Text = [
        `${catBadge} • Confidence: **${Math.round(Number(cls.confidence || 0) * 100)}%** ${triggerDelete ? '(Đạt ngưỡng xử lý)' : `(Dưới ngưỡng ${modCfg.aiWatchdogMinConfidence})`}`,
        `• Provider/Model: \`${sanitizeDiscordText(data.provider || 'unknown', 24)}\` / \`${sanitizeDiscordText(data.model || 'unknown', 60)}\`${data.fallbackUsed ? ' *(Fallback)*' : ''}`,
        `• Lý do AI: ${sanitizeDiscordText(cls.reason || 'Không có ghi chú', 240)}`,
      ].join('\n');
      if (Array.isArray(data.newPatterns) && data.newPatterns.length > 0) {
        layer2Text += `\n• Gợi ý pattern học mới: ${data.newPatterns.map((p) => `\`${sanitizeDiscordText(p.pattern, 32)}\` (${p.category})`).join(', ')}`;
      }
      if (data.latencyMs) {
        footerNote = `AI phản hồi trong ${data.latencyMs}ms • Provider: ${data.provider || 'N/A'}`;
      }
    }
  } catch (err) {
    const errMsg = err?.response?.data?.message || err?.message || 'Không gọi được AI Watchdog';
    layer2Text = `⚠️ **Không gọi được AI Lớp 2**: ${sanitizeDiscordText(errMsg, 220)}`;
  }

  await interaction.editReply({
    embeds: [
      new EmbedBuilder()
        .setColor(layer1Hit ? 0xef4444 : 0x3b82f6)
        .setTitle('🧪 Kết quả Test Anti-Toxic Hybrid (2 Lớp)')
        .addFields(
          { name: '💬 Tin nhắn kiểm tra', value: `\`\`\`\n${sanitizeDiscordText(content, 900)}\n\`\`\``, inline: false },
          ...(contextMsgs.length > 0
            ? [{ name: `🧵 Ngữ cảnh trước đó (${contextMsgs.length} câu)`, value: contextMsgs.map((m) => `• ${sanitizeDiscordText(m.content, 120)}`).join('\n').slice(0, 1024), inline: false }]
            : []),
          { name: '⚡ Lớp 1 — Regex & Policy (<5ms)', value: layer1Text.slice(0, 1024), inline: false },
          { name: '🧠 Lớp 2 — AI Ngữ Cảnh (MiniMax / OpenRouter)', value: layer2Text.slice(0, 1024), inline: false },
        )
        .setFooter({ text: footerNote }),
    ],
  });
}

async function handleNicknameSubcommand(interaction, clientApi, headers) {
  const action = interaction.options.getString('hanh_dong', true);
  const value = String(interaction.options.getString('gia_tri') || '').replace(/\s+/g, ' ').trim();
  const applyScan = interaction.options.getBoolean('thuc_hien') === true;

  await interaction.deferReply({ ephemeral: true });
  const { rawConfig, modCfg } = await fetchModerationConfig(clientApi, headers);

  if (action === 'list') {
    const blockedText = modCfg.blockedNameTerms.length
      ? modCfg.blockedNameTerms.map((t) => `\`${sanitizeDiscordText(t, 40)}\``).join(', ')
      : '_Chỉ dùng bộ từ điển chuẩn mặc định (ADMIN, HELPER, POLICE, QUẢN LÝ, OWNER, STAFF, BQT...)._';
    const allowedText = modCfg.allowedNameTerms.length
      ? modCfg.allowedNameTerms.map((t) => `\`${sanitizeDiscordText(t, 40)}\``).join(', ')
      : '_Chưa có ngoại lệ tùy chỉnh._';
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(modCfg.antiImpersonationEnabled ? 0x10b981 : 0xf59e0b)
          .setTitle('🛡️ Cấu hình Chặn Giả Danh Tên Staff')
          .addFields(
            { name: 'Trạng thái', value: modCfg.antiImpersonationEnabled ? '🟢 Đang BẬT' : '🔴 Đang TẮT', inline: true },
            { name: 'DM nhắc nhở', value: modCfg.antiImpersonationNotifyUser ? '🟢 BẬT' : '🔴 TẮT', inline: true },
            { name: 'Tên thay thế khi Profile bẩn', value: `\`${modCfg.impersonationFallbackPrefix} #<4 số>\``, inline: true },
            { name: `Từ khóa cấm bổ sung (${modCfg.blockedNameTerms.length})`, value: blockedText.slice(0, 1024), inline: false },
            { name: `Ngoại lệ cho phép (${modCfg.allowedNameTerms.length})`, value: allowedText.slice(0, 1024), inline: false },
          ),
      ],
    });
    return;
  }

  if (action === 'test') {
    if (!value) {
      await interaction.editReply({ content: '❌ Vui lòng nhập tên cần kiểm tra vào ô `gia_tri`.' });
      return;
    }
    const result = evaluateSingleIdentityName(value, modCfg);
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(result.blocked ? 0xef4444 : 0x10b981)
          .setTitle(result.blocked ? '🚨 Tên Này SẼ BỊ CHẶN' : '🟢 Tên Này HỢP LỆ')
          .addFields(
            { name: 'Tên thử nghiệm', value: `\`${sanitizeDiscordText(value, 80)}\``, inline: false },
            { name: 'Chuỗi chuẩn hóa', value: `\`${sanitizeDiscordText(result.forms?.spacedTokens || 'trống', 120)}\``, inline: true },
            { name: 'Kết quả', value: result.blocked ? `${result.reason} (\`${result.matchedLabel}\`)` : 'Không khớp danh xưng Staff nào.', inline: false },
          ),
      ],
    });
    return;
  }

  if (action === 'scan') {
    const scan = await scanGuildMemberNicknames(interaction.guild, {
      apply: applyScan,
      modCfg,
      rawConfig,
    });
    const previewLines = scan.matches.slice(0, 20).map((m, i) => (
      `${i + 1}. <@${m.userId}> (\`${sanitizeDiscordText(m.currentDisplayName, 40)}\`) · **${m.matchedLabel}** -> \`${sanitizeDiscordText(m.proposedNick, 32)}\`${m.applied ? ' ✅ Đã xử lý' : (!m.canManage ? ' ⚠️ Role cao hơn bot' : '')}`
    ));
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(scan.matches.length ? 0xf59e0b : 0x10b981)
          .setTitle(applyScan ? '🧹 Kết quả Quét & Xử Lý Tên Giả Danh' : '🔍 Xem Trước Tên Dễ Hiểu Nhầm (Dry-Run)')
          .setDescription(
            previewLines.length
              ? previewLines.join('\n').slice(0, 3900)
              : '✅ Không phát hiện thành viên thường nào đang dùng tên dễ gây hiểu nhầm.',
          )
          .setFooter({
            text: `Đã quét ${scan.totalScanned} thành viên • Phát hiện: ${scan.matches.length}${applyScan ? ` • Đã đổi: ${scan.appliedCount} • Bỏ qua/lỗi: ${scan.failedCount}` : ' • Chạy lại với thuc_hien=True để tự động đặt lại tên'}`,
          }),
      ],
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (value.length < 2) {
    await interaction.editReply({ content: '❌ Vui lòng nhập `gia_tri` có ít nhất 2 ký tự.' });
    return;
  }

  const term = value.toLowerCase();
  const isBlockedList = action.startsWith('block-');
  const fieldKey = isBlockedList ? 'blockedNameTerms' : 'allowedNameTerms';
  const currentList = Array.isArray(modCfg[fieldKey]) ? modCfg[fieldKey] : [];
  const nextList = action.endsWith('-add')
    ? [...new Set([...currentList, term])]
    : currentList.filter((item) => item !== term);

  const updated = await saveModerationConfig(clientApi, headers, {
    ...modCfg,
    [fieldKey]: nextList,
  });
  await interaction.editReply({
    content: `${action.endsWith('-add') ? '✅ Đã thêm' : '🗑️ Đã gỡ'} \`${sanitizeDiscordText(term, 40)}\` ${isBlockedList ? 'vào danh sách cấm tên' : 'khỏi/vào ngoại lệ tên'} (Tổng: **${updated[fieldKey].length}**).`,
  });
}

async function handleCooldownSubcommand(interaction, clientApi, headers) {
  await interaction.deferReply({ ephemeral: true });
  const secondsOpt = interaction.options.getInteger('giay');
  const toggleOpt = interaction.options.getBoolean('bat_tat');
  const { modCfg } = await fetchModerationConfig(clientApi, headers);

  if (secondsOpt === null && toggleOpt === null) {
    await interaction.editReply({
      content: `⏳ Cooldown chat cho tài khoản chưa **Xác thực**: **${modCfg.unverifiedChatCooldownEnabled ? 'BẬT' : 'TẮT'}** — **${modCfg.unverifiedChatCooldownSeconds} giây / 1 tin nhắn**.`,
      allowedMentions: { parse: [] },
    });
    return;
  }

  const nextMod = {
    ...modCfg,
    ...(secondsOpt !== null ? { unverifiedChatCooldownSeconds: secondsOpt } : {}),
    ...(toggleOpt !== null ? { unverifiedChatCooldownEnabled: toggleOpt } : {}),
  };
  const updated = await saveModerationConfig(clientApi, headers, nextMod);
  await interaction.editReply({
    content: `✅ Đã cập nhật cooldown chat cho tài khoản chưa **Xác thực**: **${updated.unverifiedChatCooldownEnabled ? 'BẬT' : 'TẮT'}** — **${updated.unverifiedChatCooldownSeconds} giây / 1 tin nhắn**.`,
    allowedMentions: { parse: [] },
  });
}

export async function execute(interaction, { clientApi = apiClient } = {}) {
  if (!verifyControlGuildAdmin(interaction)) {
    const reply = {
      content: '❌ Chỉ Quản trị viên (Administrator) trong Server mới có quyền sử dụng `/watchdog`.',
      ephemeral: true,
      allowedMentions: { parse: [] },
    };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply);
    else await interaction.reply(reply);
    return;
  }

  const subcommand = interaction.options.getSubcommand();
  const headers = buildBotActorHeaders(interaction.user);

  try {
    if (subcommand === 'panel') {
      await openControlTab(interaction, 'watchdog', { clientApi });
      return;
    }
    if (subcommand === 'channel') {
      await handleChannelSubcommand(interaction, clientApi, headers);
      return;
    }
    if (subcommand === 'keyword') {
      await handleKeywordSubcommand(interaction, clientApi, headers);
      return;
    }
    if (subcommand === 'test-message') {
      await handleTestMessageSubcommand(interaction, clientApi, headers);
      return;
    }
    if (subcommand === 'nickname') {
      await handleNicknameSubcommand(interaction, clientApi, headers);
      return;
    }
    if (subcommand === 'cooldown') {
      await handleCooldownSubcommand(interaction, clientApi, headers);
      return;
    }
  } catch (err) {
    logger?.error?.(`[WatchdogCmd] Lỗi thực thi /watchdog ${subcommand}: ${err?.message || err}`);
    const errMsg = `❌ Lỗi: ${sanitizeDiscordText(err?.response?.data?.message || err?.message || 'Không rõ nguyên nhân', 300)}`;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: errMsg, embeds: [], components: [], allowedMentions: { parse: [] } });
    } else {
      await interaction.reply({ content: errMsg, ephemeral: true, allowedMentions: { parse: [] } });
    }
  }
}

export default { data, execute };
