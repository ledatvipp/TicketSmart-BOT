// ========================
// TempVoice Interaction Handler & Client Listener Registration
// ========================

import {
  acceptWaitingMember,
  applyPrivacyMode,
  assertRoomOwner,
  blockUsers,
  bootstrapTempVoice,
  claimRoom,
  deleteRoom,
  findMemberTempRoom,
  getGuildVoiceConfig,
  handleTempVoiceChannelDelete,
  inviteUsers,
  isProtectedFromRoomModeration,
  kickMember,
  openOrCreatePrivateChat,
  rejectWaitingMember,
  renameRoom,
  setRoomLimit,
  setRoomRegion,
  toggleWaitingRoom,
  transferRoom,
  trustUsers,
  unblockUsers,
  untrustUsers,
} from '../services/tempVoiceService.js';
import {
  buildLimitModal,
  buildMemberSelectPayload,
  buildPrivacySelectPayload,
  buildRegionSelectPayload,
  buildRenameModal,
  buildRoomInfoEmbed,
  buildUserActionPickerPayload,
} from '../ui/tempVoice-presentation.js';
import logger from '../utils/logger.js';

async function replyEphemeral(interaction, payloadOrText) {
  const payload = typeof payloadOrText === 'string'
    ? { content: payloadOrText, embeds: [], components: [], ephemeral: true, allowedMentions: { parse: [] } }
    : { ...payloadOrText, ephemeral: true, allowedMentions: payloadOrText.allowedMentions ?? { parse: [] } };

  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
  }
  return interaction.reply(payload).catch(() => {});
}

async function resolveOwnedRoom(interaction, { allowNonOwner = false } = {}) {
  const ctx = await findMemberTempRoom(interaction.member);
  if (!ctx) {
    await replyEphemeral(interaction, 'ℹ️ Bạn cần tham gia **phòng Voice tạm thời** của mình trước khi dùng bảng điều khiển này.');
    return null;
  }
  if (!allowNonOwner) {
    const auth = assertRoomOwner(interaction.member, ctx.room);
    if (!auth.ok) {
      await replyEphemeral(interaction, auth.message);
      return null;
    }
  }
  return ctx;
}

async function resolveUserLabels(guild, userIds) {
  const items = [];
  for (const rawId of userIds.slice(0, 25)) {
    const id = String(rawId);
    const member = guild.members.cache.get(id)
      || await guild.members.fetch(id).catch(() => null);
    const label = member?.displayName || member?.user?.globalName || member?.user?.username || `User ${id.slice(-4)}`;
    items.push({ id, label, description: `ID: ${id}` });
  }
  return items;
}

async function handleMainButton(interaction, action) {
  if (action === 'info') {
    const ctx = await resolveOwnedRoom(interaction, { allowNonOwner: true });
    if (!ctx) return true;
    await replyEphemeral(interaction, { embeds: [buildRoomInfoEmbed(ctx.channel, ctx.room)] });
    return true;
  }

  if (action === 'claim') {
    const ctx = await resolveOwnedRoom(interaction, { allowNonOwner: true });
    if (!ctx) return true;
    await interaction.deferReply({ ephemeral: true });
    const res = await claimRoom(ctx.channel, ctx.room, interaction.member);
    await replyEphemeral(interaction, res.message);
    return true;
  }

  // Modals must be shown before deferring
  if (action === 'name') {
    const ctx = await resolveOwnedRoom(interaction);
    if (!ctx) return true;
    await interaction.showModal(buildRenameModal(ctx.channel.name));
    return true;
  }

  if (action === 'limit') {
    const ctx = await resolveOwnedRoom(interaction);
    if (!ctx) return true;
    await interaction.showModal(buildLimitModal(ctx.room.userLimit || ctx.channel.userLimit || 0));
    return true;
  }

  const ctx = await resolveOwnedRoom(interaction);
  if (!ctx) return true;

  switch (action) {
    case 'quick_lock': {
      await interaction.deferReply({ ephemeral: true });
      const nextMode = ctx.room.locked ? 'unlock' : 'lock';
      const res = await applyPrivacyMode(ctx.channel, ctx.room, nextMode);
      await replyEphemeral(interaction, res.message);
      return true;
    }
    case 'privacy':
      await replyEphemeral(interaction, buildPrivacySelectPayload(ctx.room));
      return true;
    case 'waiting': {
      await interaction.deferReply({ ephemeral: true });
      const res = await toggleWaitingRoom(ctx.channel, ctx.room, ctx.config);
      await replyEphemeral(interaction, res.message);
      return true;
    }
    case 'chat': {
      await interaction.deferReply({ ephemeral: true });
      const res = await openOrCreatePrivateChat(ctx.channel, ctx.room, ctx.config);
      await replyEphemeral(interaction, res.message);
      return true;
    }
    case 'trust':
      await replyEphemeral(
        interaction,
        buildUserActionPickerPayload(
          'trust',
          '🤝 Tin cậy thành viên (Trust)',
          'Chọn tối đa 5 người dùng để cấp quyền vào phòng ngay cả khi phòng đang **Khóa** hoặc **Ẩn**.',
          'Chọn thành viên muốn Tin cậy...',
          5,
        ),
      );
      return true;
    case 'untrust': {
      const items = await resolveUserLabels(interaction.guild, ctx.room.trustedUserIds || []);
      await replyEphemeral(
        interaction,
        buildMemberSelectPayload(
          'untrust',
          '🚫 Gỡ tin cậy (Untrust)',
          'Chọn thành viên bạn muốn gỡ khỏi danh sách Tin cậy.',
          items,
          'Chọn thành viên để gỡ...',
          Math.min(5, Math.max(1, items.length)),
        ),
      );
      return true;
    }
    case 'invite':
      await replyEphemeral(
        interaction,
        buildUserActionPickerPayload(
          'invite',
          '📨 Mời bạn vào phòng (Invite)',
          'Bot sẽ cấp quyền vào phòng và gửi link mời (hạn 1 giờ) qua tin nhắn riêng (DM).',
          'Chọn thành viên muốn mời...',
          5,
        ),
      );
      return true;
    case 'kick': {
      const members = [...ctx.channel.members.values()]
        .filter((m) => !m.user?.bot && m.id !== ctx.room.ownerId && !isProtectedFromRoomModeration(m))
        .map((m) => ({
          id: m.id,
          label: m.displayName || m.user?.globalName || m.user?.username || m.id,
          description: `ID: ${m.id}`,
        }));
      await replyEphemeral(
        interaction,
        buildMemberSelectPayload(
          'kick',
          '👢 Đuổi thành viên (Kick)',
          'Chọn thành viên đang ở trong phòng bạn muốn ngắt kết nối.',
          members,
          'Chọn thành viên để đuổi...',
          1,
        ),
      );
      return true;
    }
    case 'region':
      await replyEphemeral(interaction, buildRegionSelectPayload(ctx.room.region));
      return true;
    case 'block':
      await replyEphemeral(
        interaction,
        buildUserActionPickerPayload(
          'block',
          '⛔ Chặn thành viên (Block)',
          'Thành viên bị chặn sẽ không thể thấy/vào phòng và bị đuổi ra ngay nếu đang ở trong phòng.',
          'Chọn thành viên muốn Chặn...',
          5,
        ),
      );
      return true;
    case 'unblock': {
      const items = await resolveUserLabels(interaction.guild, ctx.room.blockedUserIds || []);
      await replyEphemeral(
        interaction,
        buildMemberSelectPayload(
          'unblock',
          '✅ Bỏ chặn thành viên (Unblock)',
          'Chọn thành viên bạn muốn gỡ khỏi danh sách Chặn.',
          items,
          'Chọn thành viên để bỏ chặn...',
          Math.min(5, Math.max(1, items.length)),
        ),
      );
      return true;
    }
    case 'transfer': {
      const members = [...ctx.channel.members.values()]
        .filter((m) => !m.user?.bot && m.id !== ctx.room.ownerId)
        .map((m) => ({
          id: m.id,
          label: m.displayName || m.user?.globalName || m.user?.username || m.id,
          description: `ID: ${m.id}`,
        }));
      await replyEphemeral(
        interaction,
        buildMemberSelectPayload(
          'transfer',
          '🔁 Chuyển quyền chủ phòng (Transfer)',
          'Chọn một thành viên đang ở trong phòng để chuyển giao quyền chủ phòng.',
          members,
          'Chọn chủ phòng mới...',
          1,
        ),
      );
      return true;
    }
    case 'delete': {
      await interaction.deferReply({ ephemeral: true });
      const res = await deleteRoom(interaction.guild, ctx.config, ctx.roomId);
      await replyEphemeral(interaction, res.message);
      return true;
    }
    default:
      await replyEphemeral(interaction, `❌ Thao tác không được hỗ trợ: \`${action}\`.`);
      return true;
  }
}

async function handleWaitingAction(interaction, customId) {
  const parts = customId.split(':');
  const action = parts[0]; // tempvoice_wait_accept | tempvoice_wait_trust | tempvoice_wait_reject
  const roomId = parts[1];
  const targetUserId = parts[2];
  if (!roomId || !targetUserId) return true;

  const config = await getGuildVoiceConfig(interaction.guildId);
  const room = config.rooms?.[roomId];
  if (!room) {
    await interaction.update({ content: 'ℹ️ Phòng Voice không còn tồn tại.', embeds: [], components: [] }).catch(() => {});
    return true;
  }
  const auth = assertRoomOwner(interaction.member, room);
  if (!auth.ok) {
    await replyEphemeral(interaction, auth.message);
    return true;
  }

  let res;
  if (action === 'tempvoice_wait_accept') {
    res = await acceptWaitingMember(interaction.guild, roomId, targetUserId, { trust: false });
  } else if (action === 'tempvoice_wait_trust') {
    res = await acceptWaitingMember(interaction.guild, roomId, targetUserId, { trust: true });
  } else {
    res = await rejectWaitingMember(interaction.guild, roomId, targetUserId);
  }

  await interaction.update({
    content: res.message,
    embeds: [],
    components: [],
    allowedMentions: { parse: [] },
  }).catch(() => replyEphemeral(interaction, res.message));
  return true;
}

export async function handleTempVoiceInteraction(interaction) {
  const customId = String(interaction?.customId || '');
  if (!customId.startsWith('tempvoice_')) return false;
  if (!interaction.guild || !interaction.member) {
    await replyEphemeral(interaction, '❌ Tính năng TempVoice chỉ sử dụng trong máy chủ Discord.');
    return true;
  }

  try {
    if (interaction.isButton?.()) {
      if (customId.startsWith('tempvoice_btn:')) {
        return await handleMainButton(interaction, customId.slice('tempvoice_btn:'.length));
      }
      if (customId.startsWith('tempvoice_wait_')) {
        return await handleWaitingAction(interaction, customId);
      }
      return true;
    }

    if (interaction.isModalSubmit?.()) {
      const ctx = await resolveOwnedRoom(interaction);
      if (!ctx) return true;
      await interaction.deferReply({ ephemeral: true });
      if (customId === 'tempvoice_modal:name') {
        const name = interaction.fields.getTextInputValue('room_name');
        const res = await renameRoom(ctx.channel, ctx.room, name, ctx.config);
        await replyEphemeral(interaction, res.message);
        return true;
      }
      if (customId === 'tempvoice_modal:limit') {
        const raw = interaction.fields.getTextInputValue('room_limit');
        const res = await setRoomLimit(ctx.channel, ctx.room, raw, ctx.config);
        await replyEphemeral(interaction, res.message);
        return true;
      }
      return true;
    }

    if (interaction.isUserSelectMenu?.()) {
      const ctx = await resolveOwnedRoom(interaction);
      if (!ctx) return true;
      await interaction.deferUpdate();
      const userIds = interaction.values || [];
      let res;
      if (customId === 'tempvoice_user:trust') {
        res = await trustUsers(ctx.channel, ctx.room, userIds, ctx.config);
      } else if (customId === 'tempvoice_user:invite') {
        res = await inviteUsers(ctx.channel, ctx.room, userIds, interaction.member);
      } else if (customId === 'tempvoice_user:block') {
        res = await blockUsers(ctx.channel, ctx.room, userIds, ctx.config);
      } else {
        res = { message: '❌ Hành động không hợp lệ.' };
      }
      await interaction.editReply({
        content: res.message,
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => {});
      return true;
    }

    if (interaction.isStringSelectMenu?.()) {
      const ctx = await resolveOwnedRoom(interaction);
      if (!ctx) return true;
      await interaction.deferUpdate();
      const values = interaction.values || [];
      let res;
      if (customId === 'tempvoice_select:privacy') {
        res = await applyPrivacyMode(ctx.channel, ctx.room, values[0]);
      } else if (customId === 'tempvoice_select:region') {
        res = await setRoomRegion(ctx.channel, ctx.room, values[0], ctx.config);
      } else if (customId === 'tempvoice_select:untrust') {
        res = await untrustUsers(ctx.channel, ctx.room, values, ctx.config);
      } else if (customId === 'tempvoice_select:unblock') {
        res = await unblockUsers(ctx.channel, ctx.room, values, ctx.config);
      } else if (customId === 'tempvoice_select:kick') {
        res = await kickMember(ctx.channel, ctx.room, values[0]);
      } else if (customId === 'tempvoice_select:transfer') {
        res = await transferRoom(ctx.channel, ctx.room, values[0]);
      } else {
        res = { message: '❌ Hành động không hợp lệ.' };
      }
      await interaction.editReply({
        content: res.message,
        embeds: [],
        components: [],
        allowedMentions: { parse: [] },
      }).catch(() => {});
      return true;
    }
  } catch (err) {
    logger?.error?.(`[TempVoice] Lỗi xử lý interaction ${customId}: ${err.message}`);
    await replyEphemeral(interaction, `❌ Có lỗi xảy ra: ${err.message}`);
  }
  return true;
}

export function registerTempVoiceHandlers(client) {
  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction?.customId?.startsWith('tempvoice_')) {
        await handleTempVoiceInteraction(interaction);
      }
    } catch (err) {
      logger?.error?.(`[TempVoice] Unhandled interaction error: ${err.message}`);
    }
  });

  client.on('channelDelete', (channel) => {
    handleTempVoiceChannelDelete(channel).catch((err) => {
      logger?.warn?.(`[TempVoice] channelDelete error: ${err.message}`);
    });
  });

  client.once('ready', () => {
    bootstrapTempVoice(client).catch((err) => {
      logger?.error?.(`[TempVoice] bootstrapTempVoice error: ${err.message}`);
    });
  });
}
