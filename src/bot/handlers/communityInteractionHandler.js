import {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  DEFAULT_PANEL_CONFIG,
  buildDefaultModSeedList,
  findMatchingMods,
  buildModLookupResultV2Payload,
  buildModRulesV2Payload,
  buildModStatusGroupV2Payload,
} from '../../services/modBlacklistService.js';

/**
 * Mở Modal Gửi Góp Ý / Báo Lỗi khi thành viên bấm nút trên Discord
 */
export async function handleSuggestionOpenModal(interaction) {
  const { customId } = interaction;
  const suggestionType = customId.split(':')[1] || 'SUGGESTION';

  const typeTitles = {
    SUGGESTION: '💡 Gửi Góp Ý / Đề Xuất Tính Năng',
    BUG_REPORT: '🐛 Báo Lỗi Máy Chủ (Bug Report)',
    BALANCE: '⚖️ Góp Ý Cân Bằng Gameplay',
  };

  const modal = new ModalBuilder()
    .setCustomId(`suggestion_submit_modal:${suggestionType}:${interaction.channelId || ''}`)
    .setTitle(typeTitles[suggestionType] || typeTitles.SUGGESTION);

  const clusterInput = new TextInputBuilder()
    .setCustomId('suggestion_cluster')
    .setLabel('Cụm máy chủ áp dụng')
    .setPlaceholder('VD: Skyblock, Survival, OneBlock, BoxPvP, Toàn Server...')
    .setValue('Toàn Server')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(50);

  const ignInput = new TextInputBuilder()
    .setCustomId('suggestion_ign')
    .setLabel('Tên nhân vật Minecraft (IGN nhận thưởng)')
    .setPlaceholder('Nhập tên in-game của bạn để nhận thưởng nếu được duyệt')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(32);

  const titleInput = new TextInputBuilder()
    .setCustomId('suggestion_title')
    .setLabel('Tiêu đề ngắn gọn')
    .setPlaceholder('VD: Thêm tính năng đấu giá xuyên cụm / Lỗi kẹt đảo...')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(3)
    .setMaxLength(150);

  const contentInput = new TextInputBuilder()
    .setCustomId('suggestion_content')
    .setLabel('Nội dung chi tiết / Cách tái hiện lỗi')
    .setPlaceholder('Mô tả chi tiết ý tưởng hoặc các bước xảy ra lỗi để Admin dễ dàng kiểm tra và trao thưởng...')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMinLength(10)
    .setMaxLength(3000);

  modal.addComponents(
    new ActionRowBuilder().addComponents(clusterInput),
    new ActionRowBuilder().addComponents(ignInput),
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(contentInput)
  );

  await interaction.showModal(modal);
  return true;
}

/**
 * Xử lý khi thành viên gửi Modal Góp Ý / Báo Lỗi
 */
export async function handleSuggestionModalSubmit(interaction) {
  const parts = interaction.customId.split(':');
  const suggestionType = parts[1] || 'SUGGESTION';
  const targetChannelId = parts[2] || interaction.channelId || null;

  try {
    await interaction.deferReply({ ephemeral: true });

    const cluster = interaction.fields.getTextInputValue('suggestion_cluster')?.trim() || 'Toàn Server';
    const minecraftName = interaction.fields.getTextInputValue('suggestion_ign')?.trim() || '';
    const title = interaction.fields.getTextInputValue('suggestion_title')?.trim() || '';
    const content = interaction.fields.getTextInputValue('suggestion_content')?.trim() || '';

    const resp = await apiClient.post('/api/community/suggestions', {
      guildId: interaction.guildId || process.env.GUILD_ID || 'global',
      type: suggestionType,
      cluster,
      minecraftName: minecraftName || null,
      title,
      content,
      authorId: interaction.user.id,
      authorName: interaction.user.displayName || interaction.user.username || 'Member',
      authorAvatar: interaction.user.displayAvatarURL?.() || null,
      discordChannelId: targetChannelId,
    });

    const created = resp.data?.data;

    await interaction.editReply({
      content: [
        '✅ **Đã gửi đóng góp của bạn thành công!**',
        `• **Mã đóng góp:** \`#${String(created?.id || '').slice(-6)}\``,
        `• **Cụm:** \`${cluster}\` — **${title}**`,
        '• Bài viết của bạn đã được đăng lên kênh để cộng đồng bình chọn (👍 / 👎). Nếu được Ban Quản Trị phê duyệt, bạn sẽ tự động nhận được **EXP Discord & Phần thưởng In-game** qua tin nhắn riêng (DM)!',
      ].join('\n'),
    });
  } catch (error) {
    logger.error('[Community] Lỗi gửi góp ý:', error.message);
    const msg = error.response?.data?.message || 'Không thể gửi góp ý lúc này. Vui lòng thử lại sau.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `❌ ${msg}` });
    } else {
      await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
    }
  }
  return true;
}

/**
 * Xử lý khi thành viên bấm nút 👍 Ủng hộ / 👎 Không đồng tình dưới thẻ Góp Ý
 */
export async function handleSuggestionVoteButton(interaction) {
  const parts = interaction.customId.split(':');
  const voteType = parts[1] === 'DOWN' ? 'DOWN' : 'UP';
  const suggestionId = parts[2];
  if (!suggestionId) return false;

  try {
    await interaction.deferReply({ ephemeral: true });

    const resp = await apiClient.post(`/api/community/suggestions/${encodeURIComponent(suggestionId)}/vote`, {
      voteType,
      userId: interaction.user.id,
      userName: interaction.user.displayName || interaction.user.username || 'Member',
    });

    const { action, data } = resp.data || {};
    const actionLabel =
      action === 'removed'
        ? 'Đã hủy lượt bình chọn của bạn.'
        : action === 'switched'
          ? `Đã chuyển bình chọn sang ${voteType === 'UP' ? '👍 Ủng hộ' : '👎 Không đồng tình'}.`
          : `Đã ghi nhận bình chọn ${voteType === 'UP' ? '👍 Ủng hộ' : '👎 Không đồng tình'}!`;

    await interaction.editReply({
      content: `✅ ${actionLabel} (Hiện tại: 👍 **${data?.upvotes ?? 0}** · 👎 **${data?.downvotes ?? 0}**)`,
    });
  } catch (error) {
    logger.error('[Community] Lỗi vote góp ý:', error.message);
    const msg = error.response?.data?.message || 'Không thể bình chọn lúc này.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `❌ ${msg}` });
    } else {
      await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
    }
  }
  return true;
}

/**
 * Mở Modal Nhập Giftcode Nhận Quà
 */
export async function handleGiftcodeOpenModal(interaction) {
  const prefilledCode = interaction.customId.split(':')[1] || '';

  const modal = new ModalBuilder()
    .setCustomId('giftcode_submit_modal')
    .setTitle('🎁 Nhập Giftcode Sự Kiện & Nhận Quà');

  const codeInput = new TextInputBuilder()
    .setCustomId('giftcode_code')
    .setLabel('Mã Giftcode')
    .setPlaceholder('VD: SKYBLOCK-VIP2026')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(3)
    .setMaxLength(40);

  if (prefilledCode && prefilledCode !== 'GLOBAL') {
    codeInput.setValue(prefilledCode);
  }

  const ignInput = new TextInputBuilder()
    .setCustomId('giftcode_ign')
    .setLabel('Tên nhân vật Minecraft (IGN) của bạn')
    .setPlaceholder('Nhập chính xác tên nhân vật In-game để nhận quà')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(2)
    .setMaxLength(32);

  modal.addComponents(
    new ActionRowBuilder().addComponents(codeInput),
    new ActionRowBuilder().addComponents(ignInput)
  );

  await interaction.showModal(modal);
  return true;
}

/**
 * Xử lý khi người chơi gửi Modal Nhập Giftcode
 */
export async function handleGiftcodeModalSubmit(interaction) {
  try {
    await interaction.deferReply({ ephemeral: true });

    const code = interaction.fields.getTextInputValue('giftcode_code')?.trim().toUpperCase() || '';
    const minecraftName = interaction.fields.getTextInputValue('giftcode_ign')?.trim() || '';

    const resp = await apiClient.post('/api/community/giftcodes/redeem', {
      code,
      minecraftName,
      userId: interaction.user.id,
      userName: interaction.user.displayName || interaction.user.username || 'Player',
    });

    const redemption = resp.data?.data?.redemption;
    const giftcode = resp.data?.data?.giftcode;
    const rewardParts = [];
    if (redemption?.awardedExperience > 0) {
      rewardParts.push(`✨ **+${redemption.awardedExperience} EXP** Level Chat Discord`);
    }
    if (redemption?.awardedSpins > 0) {
      rewardParts.push(`🎰 **+${redemption.awardedSpins} Lượt quay** In-game`);
    }
    if (giftcode?.rewardCommand) {
      rewardParts.push(`🎁 **Vật phẩm:** \`${giftcode.rewardCommand}\``);
    }

    await interaction.editReply({
      content: [
        `🎉 **NHẬP GIFTCODE THÀNH CÔNG!**`,
        `• **Mã sự kiện:** \`${code}\` (${giftcode?.title || 'Sự kiện'})`,
        `• **Nhân vật nhận quà:** \`${minecraftName}\``,
        rewardParts.length ? `• **Phần thưởng đã trao:** ${rewardParts.join(' • ')}` : '',
        `• **Số lượt còn lại của mã:** \`${Math.max(0, (giftcode?.maxUses || 0) - (giftcode?.usedCount || 0))}/${giftcode?.maxUses || 0}\``,
      ].filter(Boolean).join('\n'),
    });
  } catch (error) {
    const msg = error.response?.data?.message || 'Không thể nhập Giftcode lúc này. Vui lòng kiểm tra lại mã!';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `❌ **Nhập mã không thành công:** ${msg}` });
    } else {
      await interaction.reply({ content: `❌ **Nhập mã không thành công:** ${msg}`, ephemeral: true });
    }
  }
  return true;
}

/**
 * Xử lý khi thành viên bấm nút 🎉 Tham Gia Giveaway (1-Click Entry chuẩn Bot cộng đồng)
 */
export async function handleGiveawayEnterButton(interaction) {
  const giveawayId = interaction.customId.split(':')[1];
  if (!giveawayId) return false;

  try {
    await interaction.deferReply({ ephemeral: true });

    const memberRoleIds = interaction.member?.roles?.cache
      ? [...interaction.member.roles.cache.keys()]
      : Array.isArray(interaction.member?.roles)
        ? interaction.member.roles
        : [];

    const resp = await apiClient.post(`/api/community/giveaways/${encodeURIComponent(giveawayId)}/enter`, {
      userId: interaction.user.id,
      userName: interaction.user.displayName || interaction.user.username || 'Member',
      memberRoleIds,
    });

    const { alreadyEntered, message, data } = resp.data || {};
    await interaction.editReply({
      content: alreadyEntered
        ? `ℹ️ **Bạn đã đăng ký tham gia Giveaway này rồi!**\n• Phần thưởng: **${data?.title || 'Giveaway'}**\n• Tổng số người tham gia hiện tại: **${data?.entriesCount || 1}** thành viên.`
        : `🎉 **${message || 'Đăng ký tham gia Giveaway thành công!'}**\n• Phần thưởng: **${data?.title || 'Giveaway'}**\n• Số thứ tự tham gia của bạn: **#${data?.entriesCount || 1}** — Hệ thống sẽ tự động quay số và tag bạn khi kết thúc!`,
    });
  } catch (error) {
    const msg = error.response?.data?.message || 'Không thể tham gia Giveaway lúc này.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `❌ **Không thể tham gia:** ${msg}` });
    } else {
      await interaction.reply({ content: `❌ **Không thể tham gia:** ${msg}`, ephemeral: true });
    }
  }
  return true;
}

/**
 * Xử lý khi thành viên bấm nút 👥 Danh sách tham gia Giveaway
 */
export async function handleGiveawayParticipantsButton(interaction) {
  const giveawayId = interaction.customId.split(':')[1];
  if (!giveawayId) return false;

  try {
    await interaction.deferReply({ ephemeral: true });

    const resp = await apiClient.get(`/api/community/giveaways/${encodeURIComponent(giveawayId)}/participants`);
    const gw = resp.data?.data;
    if (!gw) {
      await interaction.editReply({ content: '❌ Không tìm thấy thông tin Giveaway này.' });
      return true;
    }

    const entries = Array.isArray(gw.entries) ? gw.entries : [];
    const listPreview = entries.length
      ? entries
          .slice(0, 30)
          .map((e, idx) => `${idx + 1}. <@${e.userId}> (${e.userName})${e.isWinner ? ' 🏆' : ''}`)
          .join('\n')
      : '*(Chưa có thành viên nào tham gia)*';

    await interaction.editReply({
      embeds: [
        {
          color: 0x5865F2,
          title: `👥 Danh sách tham gia: ${gw.title}`,
          description: [
            `Tổng số người đăng ký: **${gw.entriesCount || entries.length}** thành viên • Số giải: **${gw.winnerCount}**`,
            '',
            listPreview,
            entries.length > 30 ? `\n*...và ${(gw.entriesCount || entries.length) - 30} thành viên khác.*` : '',
          ].filter(Boolean).join('\n'),
        },
      ],
    });
  } catch (error) {
    const msg = error.response?.data?.message || 'Không thể tải danh sách người tham gia.';
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `❌ ${msg}` });
    } else {
      await interaction.reply({ content: `❌ ${msg}`, ephemeral: true });
    }
  }
  return true;
}

/**
 * Helper gửi phản hồi Discord Components V2 (flags: 32768 | 64) giữ nguyên cấu trúc Container (type: 17)
 */
export async function replyWithComponentsV2(interaction, v2Payload) {
  const flags = Number(v2Payload?.flags) || (32768 | 64);
  const rawComponents = Array.isArray(v2Payload?.components) ? v2Payload.components : [];
  const plainComponents = rawComponents.map((comp) =>
    typeof comp?.toJSON === 'function' ? comp.toJSON() : comp
  );
  const encodedComponents = plainComponents.map((comp) => ({
    ...comp,
    toJSON() {
      return comp;
    },
  }));

  if (interaction.deferred || interaction.replied) {
    if (interaction.client?.rest?.patch && interaction.applicationId && interaction.token) {
      try {
        return await interaction.client.rest.patch(
          `/webhooks/${interaction.applicationId}/${interaction.token}/messages/@original`,
          {
            body: {
              flags: 32768,
              components: plainComponents,
            },
            auth: false,
          }
        );
      } catch {
        // Fallback xuống editReply
      }
    }
    return interaction.editReply({
      flags: 32768,
      components: encodedComponents,
    });
  }

  if (interaction.client?.rest?.post && interaction.id && interaction.token) {
    try {
      const res = await interaction.client.rest.post(
        `/interactions/${interaction.id}/${interaction.token}/callback`,
        {
          body: {
            type: 4, // InteractionResponseType.ChannelMessageWithSource
            data: {
              flags,
              components: plainComponents,
            },
          },
          auth: false,
        }
      );
      interaction.replied = true;
      return res;
    } catch {
      // Fallback xuống interaction.reply chuẩn
    }
  }

  return interaction.reply({
    flags,
    components: encodedComponents,
  });
}

/**
 * Mở Modal "🔎 Tra cứu Mod" khi bấm nút trên bảng Components V2
 */
export async function handleModCheckOpenModal(interaction) {
  const modal = new ModalBuilder()
    .setCustomId('modcheck_submit_modal')
    .setTitle('🔎 Tra cứu Mod / Client');

  const queryInput = new TextInputBuilder()
    .setCustomId('modcheck_query')
    .setLabel('Tên Mod hoặc Client cần kiểm tra')
    .setPlaceholder('VD: Meteor Client, Litematica, Xaero, OptiFine, KillAura...')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(80);

  modal.addComponents(new ActionRowBuilder().addComponents(queryInput));
  await interaction.showModal(modal);
  return true;
}

/**
 * Xử lý khi người chơi nhập tên Mod vào Modal và bấm Gửi
 */
export async function handleModCheckModalSubmit(interaction) {
  const query = interaction.fields.getTextInputValue('modcheck_query')?.trim() || '';
  const guildId = interaction.guildId || process.env.GUILD_ID || 'global';

  try {
    const resp = await apiClient.post(
      '/api/community/mod-blacklist/lookup',
      { guildId, query },
      { timeout: 1500 }
    );

    const v2Payload = resp.data?.data?.v2Payload;
    if (v2Payload) {
      await replyWithComponentsV2(interaction, v2Payload);
      return true;
    }
  } catch (error) {
    logger.warn('[ModCheck] Dùng bộ nhớ đệm nội bộ để phản hồi nhanh tra cứu Mod:', error.message);
  }

  try {
    const fallbackEntries = buildDefaultModSeedList(guildId);
    const { primary, related } = findMatchingMods(fallbackEntries, query);
    const fallbackPayload = buildModLookupResultV2Payload(
      query,
      primary,
      related,
      DEFAULT_PANEL_CONFIG
    );
    await replyWithComponentsV2(interaction, fallbackPayload);
  } catch (fallbackErr) {
    logger.error('[ModCheck] Lỗi tra cứu Mod:', fallbackErr.message);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ Không thể tra cứu Mod lúc này. Vui lòng thử lại sau.',
        ephemeral: true,
      }).catch(() => {});
    }
  }
  return true;
}

/**
 * Xử lý khi người chơi bấm nút "📖 Quy định"
 */
export async function handleModCheckRulesButton(interaction) {
  const guildId = interaction.guildId || process.env.GUILD_ID || 'global';

  try {
    const resp = await apiClient.get('/api/community/mod-blacklist/rules', {
      params: { guildId },
      timeout: 1500,
    });

    const v2Payload = resp.data?.data?.v2Payload;
    if (v2Payload) {
      await replyWithComponentsV2(interaction, v2Payload);
      return true;
    }
  } catch (error) {
    logger.warn('[ModCheck] Dùng cấu hình mặc định để phản hồi nhanh Quy định Mod:', error.message);
  }

  try {
    const fallbackPayload = buildModRulesV2Payload(DEFAULT_PANEL_CONFIG);
    await replyWithComponentsV2(interaction, fallbackPayload);
  } catch (fallbackErr) {
    logger.error('[ModCheck] Lỗi tải quy định Mod:', fallbackErr.message);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ Không thể tải quy định Mod lúc này.',
        ephemeral: true,
      }).catch(() => {});
    }
  }
  return true;
}

/**
 * Xử lý khi người chơi bấm nút xem nhanh nhóm "⚠️ Có điều kiện" hoặc "✅ Cho phép"
 */
export async function handleModCheckFilterButton(interaction) {
  const status = interaction.customId.split(':')[1] || 'CONDITIONAL';
  const guildId = interaction.guildId || process.env.GUILD_ID || 'global';

  try {
    const resp = await apiClient.get(`/api/community/mod-blacklist/filter/${encodeURIComponent(status)}`, {
      params: { guildId },
      timeout: 1500,
    });

    const v2Payload = resp.data?.data?.v2Payload;
    if (v2Payload) {
      await replyWithComponentsV2(interaction, v2Payload);
      return true;
    }
  } catch (error) {
    logger.warn('[ModCheck] Dùng bộ nhớ đệm nội bộ để phản hồi nhanh nhóm Mod:', error.message);
  }

  try {
    const fallbackEntries = buildDefaultModSeedList(guildId);
    const fallbackPayload = buildModStatusGroupV2Payload(status, fallbackEntries, DEFAULT_PANEL_CONFIG);
    await replyWithComponentsV2(interaction, fallbackPayload);
  } catch (fallbackErr) {
    logger.error('[ModCheck] Lỗi lọc nhóm Mod:', fallbackErr.message);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ Không thể tải danh sách nhóm Mod lúc này.',
        ephemeral: true,
      }).catch(() => {});
    }
  }
  return true;
}

/**
 * Xử lý khi người chơi bấm vào nút gợi ý Mod liên quan ("modcheck_item:<id>")
 */
export async function handleModCheckItemButton(interaction) {
  const entryId = interaction.customId.split(':')[1];
  if (!entryId) return false;
  const guildId = interaction.guildId || process.env.GUILD_ID || 'global';

  try {
    const resp = await apiClient.post(
      '/api/community/mod-blacklist/lookup',
      { guildId, entryId },
      { timeout: 1500 }
    );

    const v2Payload = resp.data?.data?.v2Payload;
    if (v2Payload) {
      await replyWithComponentsV2(interaction, v2Payload);
      return true;
    }
  } catch (error) {
    logger.warn('[ModCheck] Dùng bộ nhớ đệm nội bộ để xem chi tiết Mod:', error.message);
  }

  try {
    const fallbackEntries = buildDefaultModSeedList(guildId);
    const match = fallbackEntries.find((e) => e.id === entryId || e.name === entryId) || null;
    const fallbackPayload = buildModLookupResultV2Payload(
      match?.name || entryId,
      match,
      [],
      DEFAULT_PANEL_CONFIG
    );
    await replyWithComponentsV2(interaction, fallbackPayload);
  } catch (fallbackErr) {
    logger.error('[ModCheck] Lỗi xem chi tiết Mod:', fallbackErr.message);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: '❌ Không thể tải chi tiết Mod lúc này.',
        ephemeral: true,
      }).catch(() => {});
    }
  }
  return true;
}

export async function handleCommunityInteraction(interaction) {
  if (interaction._communityHandled) return true;
  if (interaction.isButton()) {
    if (interaction.customId?.startsWith('suggestion_open_modal')) {
      interaction._communityHandled = true;
      return handleSuggestionOpenModal(interaction);
    }
    if (interaction.customId?.startsWith('suggestion_vote:')) {
      interaction._communityHandled = true;
      return handleSuggestionVoteButton(interaction);
    }
    if (interaction.customId?.startsWith('giftcode_open_modal')) {
      interaction._communityHandled = true;
      return handleGiftcodeOpenModal(interaction);
    }
    if (interaction.customId?.startsWith('giveaway_enter:')) {
      interaction._communityHandled = true;
      return handleGiveawayEnterButton(interaction);
    }
    if (interaction.customId?.startsWith('giveaway_participants:')) {
      interaction._communityHandled = true;
      return handleGiveawayParticipantsButton(interaction);
    }
    if (interaction.customId === 'modcheck_open_modal') {
      interaction._communityHandled = true;
      return handleModCheckOpenModal(interaction);
    }
    if (interaction.customId === 'modcheck_rules') {
      interaction._communityHandled = true;
      return handleModCheckRulesButton(interaction);
    }
    if (interaction.customId?.startsWith('modcheck_filter:')) {
      interaction._communityHandled = true;
      return handleModCheckFilterButton(interaction);
    }
    if (interaction.customId?.startsWith('modcheck_item:')) {
      interaction._communityHandled = true;
      return handleModCheckItemButton(interaction);
    }
  }
  if (interaction.isModalSubmit()) {
    if (interaction.customId?.startsWith('suggestion_submit_modal')) {
      interaction._communityHandled = true;
      return handleSuggestionModalSubmit(interaction);
    }
    if (interaction.customId === 'giftcode_submit_modal') {
      interaction._communityHandled = true;
      return handleGiftcodeModalSubmit(interaction);
    }
    if (interaction.customId === 'modcheck_submit_modal') {
      interaction._communityHandled = true;
      return handleModCheckModalSubmit(interaction);
    }
  }
  return false;
}

export function registerCommunityHandlers(client) {
  client.on('interactionCreate', async (interaction) => {
    try {
      if (
        interaction.customId?.startsWith('suggestion_') ||
        interaction.customId?.startsWith('giftcode_') ||
        interaction.customId?.startsWith('giveaway_') ||
        interaction.customId?.startsWith('modcheck_')
      ) {
        await handleCommunityInteraction(interaction);
      }
    } catch (err) {
      logger.error('[Community] Lỗi xử lý interaction:', err.message);
    }
  });
}
