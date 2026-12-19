// ========================
// Ticket Manager
// Tạo channel, category, gửi embed. Không còn in-memory state — DB là nguồn truth.
// ========================

import {
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  Colors,
  MessageFlags,
  OverwriteType,
} from 'discord.js';
import { getConfig, createTicket as apiCreateTicket, getOptions, getClusters, updateTicketChannel, updateTicketWorkflow, getStaff, cancelTicketCreation } from '../utils/api.js';
import { setTicket } from '../utils/ticketCache.js';
import logger from '../utils/logger.js';
import { buildTicketPanelPayload } from './ticketPanel.js';
import { mergeClusters } from '../../clusters/clusterCatalog.js';
import { canReceiveTicketChannelAccess, splitTicketStaffAccess } from '../security/ticketAccessPolicy.js';
import { BotGuard } from '../security/botGuard.js';

export { canReceiveTicketChannelAccess } from '../security/ticketAccessPolicy.js';

export function ticketRoleOverwrite(id, permissions) {
  return { id: String(id), type: OverwriteType.Role, ...permissions };
}

export function ticketMemberOverwrite(id, permissions) {
  return { id: String(id), type: OverwriteType.Member, ...permissions };
}

/**
 * Tạo tiền tố (prefix) cho tên kênh ticket theo cụm máy chủ hoặc loại ticket.
 * Ví dụ: Cụm Skyblock -> skyblock-0768, Survival -> survival-0768
 */
export function getTicketChannelPrefix(cluster, optionData) {
  const raw = cluster?.key || cluster?.name || optionData?.key || optionData?.name || 'ticket';
  const prefix = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);

  return prefix || 'ticket';
}

/**
 * Trả về emoji trạng thái cho kênh ticket: Khẩn cấp là 🔴, bình thường là 🟢
 */
export function getPriorityEmoji(priority) {
  return priority === 'urgent' ? '🔴' : '🟢';
}

/**
 * Tạo tên kênh ticket kèm emoji trạng thái:
 * - Khẩn: 🔴-<prefix>-<id>
 * - Bình thường: 🟢-<prefix>-<id>
 */
export function buildTicketChannelName({ priority = 'normal', prefix = 'ticket', ticketNum, claimerName = null }) {
  const emoji = getPriorityEmoji(priority);
  const formattedNum = String(ticketNum).padStart(4, '0');
  if (claimerName) {
    const safeClaimer = claimerName.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    return `${emoji}-${safeClaimer}-${formattedNum}`;
  }
  return `${emoji}-${prefix}-${formattedNum}`;
}

/**
 * Cập nhật emoji trạng thái trên tên kênh Discord khi priority thay đổi
 */
export async function updateChannelPriorityName(channel, priority) {
  try {
    if (!channel || typeof channel.setName !== 'function') return;
    const currentName = channel.name || '';
    const targetEmoji = getPriorityEmoji(priority);

    let newName;
    if (currentName.startsWith('🟢-') || currentName.startsWith('🔴-')) {
      newName = `${targetEmoji}-${currentName.slice(3)}`;
    } else if (currentName.startsWith('🟢') || currentName.startsWith('🔴')) {
      newName = `${targetEmoji}-${currentName.slice(2).replace(/^[-\s]+/, '')}`;
    } else {
      newName = `${targetEmoji}-${currentName}`;
    }

    if (newName !== currentName) {
      await channel.setName(newName.slice(0, 100), `Cập nhật priority: ${priority}`);
    }
  } catch (error) {
    logger.warn('Không thể đổi tên channel theo priority:', error.message);
  }
}

/**
 * Tìm role Admin trên server (ưu tiên config.adminRoleId, role tên ADMIN/Admin/Quản trị viên, hoặc role có quyền Administrator)
 */
export function findAdminRole(guild, config = {}) {
  if (!guild?.roles?.cache) return null;

  if (config.adminRoleId && guild.roles.cache.has(config.adminRoleId)) {
    return guild.roles.cache.get(config.adminRoleId);
  }

  const roles = [...guild.roles.cache.values()];

  const nameMatched = roles.find((r) => 
    !r.managed && /^(admin|administrator|quản\s*trị\s*viên)$/i.test(r.name.trim())
  );
  if (nameMatched) return nameMatched;

  const adminPermRole = roles
    .filter((r) => !r.managed && r.id !== guild.id && r.permissions?.has?.(PermissionFlagsBits.Administrator))
    .sort((a, b) => (b.position || 0) - (a.position || 0))[0];
  if (adminPermRole) return adminPermRole;

  if (config.smartEscalationRoleId && guild.roles.cache.has(config.smartEscalationRoleId)) {
    return guild.roles.cache.get(config.smartEscalationRoleId);
  }

  return null;
}

/**
 * Thông báo và ping role Admin khi ticket chuyển sang trạng thái khẩn (urgent)
 */
export async function notifyUrgentPriority(channel, ticket, actorUser = null) {
  try {
    const config = await getConfig().catch(() => ({}));
    const cfg = config?.data || config || {};
    const adminRole = findAdminRole(channel.guild, cfg);

    const ticketNumber = String(ticket.ticketNum || 0).padStart(4, '0');
    const actorMention = actorUser ? `<@${actorUser.id}>` : 'Staff';

    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle('🚨 TICKET CHUYỂN SANG TRẠNG THÁI KHẨN')
      .setDescription([
        `• **Mức độ:** 🔴 **Ưu tiên Khẩn**`,
        `• **Người thực hiện:** ${actorMention}`,
        `• **Yêu cầu:** Cần Quản trị viên / Admin hỗ trợ xử lý ngay!`,
      ].join('\n'))
      .setFooter({ text: `Ticket #${ticketNumber}` })
      .setTimestamp();

    const payload = {
      embeds: [embed],
    };

    if (adminRole) {
      payload.content = `<@&${adminRole.id}>`;
      payload.allowedMentions = { roles: [adminRole.id] };
    }

    await channel.send(payload);
  } catch (error) {
    logger.warn('Không thể ping role admin khi đổi priority khẩn:', error.message);
  }
}

/**
 * Lấy hoặc tạo category trong guild theo tên hoặc theo cụm máy chủ
 */
export async function getOrCreateCategory(guild, categoryName, cluster = null) {
  if (cluster?.discordCategoryId) {
    const byId = guild.channels.cache.get(cluster.discordCategoryId)
      || await guild.channels.fetch(cluster.discordCategoryId).catch(() => null);
    if (byId && byId.type === ChannelType.GuildCategory) return byId;
  }

  const targetUpper = String(categoryName || '').trim().toUpperCase();
  const clusterNameUpper = cluster?.name ? String(cluster.name).trim().toUpperCase() : '';
  const clusterKeyUpper = cluster?.key ? String(cluster.key).trim().toUpperCase() : '';

  let category = guild.channels.cache.find((c) => {
    if (c.type !== ChannelType.GuildCategory) return false;
    const nameUpper = String(c.name || '').trim().toUpperCase();
    if (nameUpper === targetUpper) return true;
    if (clusterNameUpper && (
      nameUpper.includes(`TICKET ${clusterNameUpper}`) ||
      nameUpper.includes(`TICKET-${clusterNameUpper}`)
    )) return true;
    if (clusterKeyUpper && (
      nameUpper.includes(`TICKET ${clusterKeyUpper}`) ||
      nameUpper.includes(`TICKET-${clusterKeyUpper}`)
    )) return true;
    return false;
  });

  if (!category) {
    logger.info(`Tạo category mới: "${categoryName}"`);
    const permissionOverwrites = guild.roles?.everyone
      ? [{ id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] }]
      : [];
    category = await guild.channels.create({
      name: categoryName,
      type: ChannelType.GuildCategory,
      position: 0,
      ...(permissionOverwrites.length ? { permissionOverwrites } : {}),
    });
  }
  return category;
}

/**
 * Đảm bảo toàn bộ các cụm đang hoạt động đều có sẵn Category TICKET trên Discord
 */
export async function ensureClusterCategories(guild, clusters = []) {
  if (!guild?.channels) return [];
  await guild.channels.fetch().catch(() => {});
  const results = [];
  for (const cluster of (Array.isArray(clusters) ? clusters : [])) {
    if (!cluster || cluster.isActive === false) continue;
    const categoryName = `${cluster.emoji || '🗺️'} TICKET ${String(cluster.name || cluster.key).toUpperCase()}`;
    const cat = await getOrCreateCategory(guild, categoryName, cluster).catch((err) => {
      logger.warn(`Không thể tạo category cho cụm ${cluster.key}:`, err.message);
      return null;
    });
    if (cat) results.push({ clusterKey: cluster.key, categoryId: cat.id, name: cat.name });
  }
  return results;
}


/**
 * Tạo ticket channel mới
 */
export async function createTicket(interaction, type, optionId, formData = null, ticketOptions = {}) {
  const { guild, user } = interaction;
  let createdChannel = null;
  let createdTicketId = null;

  try {
    if (user?.id) {
      const rateLimit = BotGuard.checkTicketRateLimit(user.id);
      if (!rateLimit.allowed) {
        const msg = `⏳ Bạn đang thao tác quá nhanh. Vui lòng đợi **${rateLimit.retryAfterSeconds}s** trước khi tạo ticket tiếp theo.`;
        if (interaction.deferred && interaction.editReply) {
          await interaction.editReply({ content: msg, components: [] }).catch(() => {});
        } else if (interaction.reply) {
          await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        throw new Error(rateLimit.reason);
      }
    }

    if (guild?.id) {
      const guildVelocity = BotGuard.checkGuildTicketVelocity(guild.id);
      if (!guildVelocity.allowed) {
        const msg = guildVelocity.reason;
        if (interaction.deferred && interaction.editReply) {
          await interaction.editReply({ content: msg, components: [] }).catch(() => {});
        } else if (interaction.reply) {
          await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        throw new Error(guildVelocity.reason);
      }
    }

    // Làm sạch và khử mã độc trong formData (ngăn Command Injection, Mass Mentions, XSS)
    let sanitizedFormData = formData;
    if (formData && typeof formData === 'object') {
      sanitizedFormData = {};
      for (const [k, v] of Object.entries(formData)) {
        if (v && typeof v === 'object') {
          sanitizedFormData[k] = { ...v, value: BotGuard.sanitizeInput(v.value, { maxLength: 1000 }) };
        } else {
          sanitizedFormData[k] = BotGuard.sanitizeInput(v, { maxLength: 1000 });
        }
      }
    }

    // Lấy song song config, options, và clusters để giảm latency
    if (!optionId) throw new Error('Thiếu optionId');
    const [config, options, clusterRows] = await Promise.all([
      getConfig().catch(() => ({})),
      getOptions(),
      getClusters().catch(() => []),
    ]);
    const cfg = config?.data || config || {};

    const optionData = options.find((o) => String(o.id) === String(optionId));
    if (!optionData) throw new Error(`Option không tồn tại: ${optionId}`);
    const clusters = mergeClusters(clusterRows);
    const cluster = ticketOptions.clusterKey ? clusters.find((item) => item.key === ticketOptions.clusterKey) : null;
    if (ticketOptions.clusterKey && !cluster) throw new Error('Cụm máy chủ không tồn tại hoặc đang tắt');
    if (cluster && optionData.clusterKeys && optionData.clusterKeys !== '*') {
      const scopes = optionData.clusterKeys.split(',').map((item) => item.trim()).filter(Boolean);
      if (!scopes.includes(cluster.key)) throw new Error(`Loại ticket này không áp dụng cho cụm ${cluster.name}`);
    }

    // Ưu tiên category theo cụm, sau đó mới dùng category theo loại ticket.
    let category;
    if (cluster?.discordCategoryId) {
      category = guild.channels.cache.get(cluster.discordCategoryId)
        || await guild.channels.fetch(cluster.discordCategoryId).catch(() => null);
    }
    if (category && category.type !== ChannelType.GuildCategory) category = null;
    if (!category && optionData.discordCategoryId) {
      category = guild.channels.cache.get(optionData.discordCategoryId)
        || await guild.channels.fetch(optionData.discordCategoryId).catch(() => null);
    }
    if (category && category.type !== ChannelType.GuildCategory) category = null;
    if (!category) {
      const categoryName = cluster
        ? `${cluster.emoji || '🗺️'} TICKET ${cluster.name.toUpperCase()}`
        : `${optionData.emoji || '🗺️'} ${optionData.name.toUpperCase()}`;
      category = await getOrCreateCategory(guild, categoryName, cluster);
    }

    const ticketPayload = {
      guildId: guild.id,
      creationKey: interaction.id,
      creatorId: user.id,
      creatorName: user.displayName || user.username,
      creatorAvatar: user.displayAvatarURL(),
      type,
      clusterKey: cluster?.key || null,
      optionId: optionId || null,
      formData: sanitizedFormData || null,
      priority: ['normal', 'high', 'urgent'].includes(ticketOptions.priority) ? ticketOptions.priority : 'normal',
    };

    // Chạy song song: gọi API tạo ticket VÀ lấy danh sách staff từ API
    const [ticketApiResp, dbStaff] = await Promise.all([
      apiCreateTicket(ticketPayload),
      getStaff().catch((e) => {
        logger.error('Lỗi khi lấy danh sách staff từ API:', e.message);
        return [];
      }),
    ]);

    if (!ticketApiResp?.success) {
      // API thường ném error nhưng phòng case unexpected
      throw new Error(ticketApiResp?.message || 'API tạo ticket lỗi');
    }
    const ticketData = ticketApiResp.data;
    const { ticketNum, id: ticketId } = ticketData;
    createdTicketId = ticketId;

    const prefix = getTicketChannelPrefix(cluster, optionData);
    const initialPriority = ['normal', 'high', 'urgent'].includes(ticketOptions.priority) ? ticketOptions.priority : 'normal';
    const channelName = buildTicketChannelName({
      priority: initialPriority,
      prefix,
      ticketNum,
    });

    const permissionOverwrites = [
      { id: guild.roles.everyone, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
        ],
      },
    ];

    // DB option scope là authority cho staff đã đăng ký trong dashboard.
    // Staff bị scope khỏi option nhận member-level ViewChannel deny để role-level
    // overwrite không thể vô tình bypass REST/Socket RBAC.
    const { eligible: eligibleStaff, denied: deniedStaff } = splitTicketStaffAccess(dbStaff, optionId, { creatorId: user.id });

    // Quyết định role pings/view cho staff (ưu tiên allowedStaffRoles của Option, fallback về global staffRoleId)
    const roleSet = new Set();
    for (const roleId of String(cluster?.staffRoleIds || '').split(',').map((r) => r.trim()).filter(Boolean)) roleSet.add(roleId);
    for (const roleId of String(optionData.allowedStaffRoles || '').split(',').map((r) => r.trim()).filter(Boolean)) roleSet.add(roleId);
    if (!roleSet.size && cfg.staffRoleId) roleSet.add(cfg.staffRoleId);
    const allowedRoles = [...roleSet];

    const panelPingRoleIds = [...new Set([
      ...(cfg.smartEscalationRoleId ? [String(cfg.smartEscalationRoleId)] : []),
      ...(cfg.staffRoleId ? [String(cfg.staffRoleId)] : []),
      ...allowedRoles,
    ])].filter((roleId) => /^\d{15,25}$/.test(String(roleId).trim())).slice(0, 1);

    const MOD_ROLE_ID = '1581972253514670130';
    const hasModRoleInGuild = Boolean(guild?.roles?.cache?.has?.(MOD_ROLE_ID));
    const ticketAccessRoles = hasModRoleInGuild
      ? [...new Set([...allowedRoles, MOD_ROLE_ID])]
      : allowedRoles;

    // Add role permission overwrites
    for (const roleId of ticketAccessRoles) {
      permissionOverwrites.push(ticketRoleOverwrite(roleId, {
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ManageMessages,
        ],
      }));
    }

    // Add individual staff permission overwrites. Creator đã có overwrite riêng ở trên.
    for (const staff of eligibleStaff) {
      if (String(staff.discordId) === String(user.id)) continue;
      permissionOverwrites.push(ticketMemberOverwrite(staff.discordId, {
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ManageMessages,
        ],
      }));
    }

    // Discord resolves member overwrites after role overwrites. Explicitly deny
    // scoped-out DB staff so a broad Support role cannot leak another queue.
    for (const staff of deniedStaff) {
      permissionOverwrites.push(ticketMemberOverwrite(staff.discordId, {
        deny: [PermissionFlagsBits.ViewChannel],
      }));
    }

    const channel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites,
      topic: `Ticket #${ticketNum} | ${cluster ? `${cluster.name} | ` : ''}${optionData.name} | Tạo bởi ${user.username}`,
    });

    createdChannel = channel;
    logger.ticket('TẠO CHANNEL', ticketNum, `→ #${channelName}`);

    // Đẩy ngay vào cache (tránh GET lại sau vài giây)
    setTicket(channel.id, {
      id: ticketId,
      ticketNum,
      type,
      clusterKey: cluster?.key || null,
      creatorId: user.id,
      creatorName: user.displayName || user.username,
      claimerId: null,
      claimerName: null,
      channelId: channel.id,
      option: optionData,
      cluster: cluster || null,
      status: 'open',
      workflowStatus: ticketData.workflowStatus || 'waiting_staff',
      priority: ticketData.priority || 'normal',
      aiPaused: Boolean(ticketData.aiPaused),
      aiReplyCount: Number(ticketData.aiReplyCount || 0),
      messageCount: Number(ticketData.messageCount || 0),
      openedAt: ticketData.openedAt || new Date(),
      formData: formData || ticketData.formData || '{}',
    });

    const panelTicket = {
      ...ticketData,
      channelId: channel.id,
      status: 'open',
      workflowStatus: ticketData.workflowStatus || 'waiting_staff',
      option: optionData,
      clusterKey: cluster?.key || ticketData.clusterKey || null,
      cluster: cluster || null,
      formData: formData || ticketData.formData || '{}',
    };

    // Chạy song song: cập nhật channelId lên DB và gửi tin nhắn Panel vào channel
    const [, panelMessage] = await Promise.all([
      updateTicketChannel(ticketId, channel.id),
      channel.send(buildTicketPanelPayload({
        ticket: panelTicket,
        config: cfg,
        option: optionData,
        creator: user,
        formData,
        clusters,
        cluster,
        pingRoleIds: panelPingRoleIds,
      })),
    ]);

    // Phản hồi NGAY LẬP TỨC cho người chơi kèm nút Link trực tiếp vào channel
    try {
      const channelUrl = `https://discord.com/channels/${guild.id}/${channel.id}`;
      const replyContent = `✅ Ticket **#${String(ticketNum).padStart(4, '0')}** đã sẵn sàng${cluster ? ` · **${cluster.name}**` : ''}.`;

      const linkButton = new ButtonBuilder()
        .setLabel('Mở ticket')
        .setEmoji('🎫')
        .setStyle(ButtonStyle.Link)
        .setURL(channelUrl);

      const actionRow = new ActionRowBuilder().addComponents(linkButton);

      const responsePayload = {
        content: `${replyContent}\nGửi mô tả và ảnh/video tại ${channel}.`,
        components: [actionRow],
      };

      if (interaction.deferred) {
        await interaction.editReply({ ...responsePayload, embeds: [] });
      } else {
        await interaction.reply({ ...responsePayload, flags: MessageFlags.Ephemeral });
      }
    } catch (replyError) {
      logger.warn('Không thể reply user:', replyError.message);
    }

    // Các tác vụ nền chạy ngầm (non-blocking) để không làm bot "thinking..." lâu
    (async () => {
      try {
        await Promise.allSettled([
          panelMessage.pin(),
          updateTicketWorkflow(channel.id, { panelMessageId: panelMessage.id, workflowStatus: 'waiting_staff' }),
          (async () => {
            if (optionData && cfg.ticketCompactMode === false) {
              if (optionData.welcomeMessage) await channel.send(optionData.welcomeMessage);
              const autoMessages = JSON.parse(optionData.autoMessages || '[]');
              for (const msg of autoMessages) {
                if (msg.content && msg.delay >= 0) {
                  setTimeout(() => channel.send(msg.content).catch(() => {}), msg.delay * 1000);
                }
              }
            }
          })(),
        ]);
      } catch (bgError) {
        logger.warn('Lỗi tác vụ nền ticket:', bgError.message);
      }
    })();

    return { channel, ticketNum, ticketId };
  } catch (error) {
    logger.error('Lỗi createTicket:', error.message);

    // Bảo đảm không để lại channel hoặc record ticket mồ côi.
    if (createdChannel) {
      await createdChannel.delete(`Rollback ticket creation: ${error.message}`).catch((cleanupError) => {
        logger.warn('Không xóa được channel rollback:', cleanupError.message);
      });
    }
    if (createdTicketId) {
      await cancelTicketCreation(createdTicketId, error.message);
    }

    throw error;
  }
}

function parsePings(guild, pingString) {
  if (!pingString) return '';
  const cleanString = pingString.replace(/roles:|users:/gi, '');
  const parts = cleanString.split(/[,\s|]+/).map(x => x.trim()).filter(Boolean);
  const pings = parts.map(x => {
    if (x.startsWith('<@') && x.endsWith('>')) return x;
    if (/^\d+$/.test(x)) {
      if (guild.roles.cache.has(x)) {
        return `<@&${x}>`;
      }
      return `<@${x}>`;
    }
    return '';
  }).filter(Boolean);
  return pings.join(' ');
}

async function sendTicketEmbed(channel, { ticketNum, creator, optionData, globalCfg = {}, formData = null }) {
  const typeDisplay = `${optionData?.emoji || '🗺️'} ${optionData?.name || 'Option'}`;

  const useCustom = optionData?.customEmbedEnabled;
  const c = useCustom ? {
    ticketTitle:    optionData.ticketTitle    || globalCfg.ticketTitle,
    ticketDesc:     optionData.ticketDesc     || globalCfg.ticketDesc,
    ticketGuidance: optionData.ticketGuidance || globalCfg.ticketGuidance,
    ticketFooter:   optionData.ticketFooter   || globalCfg.ticketFooter,
    ticketColor:    optionData.ticketColor    || globalCfg.ticketColor,
    ticketShowType: globalCfg.ticketShowType, ticketShowCreator: globalCfg.ticketShowCreator,
    ticketShowTime: globalCfg.ticketShowTime, ticketShowGuide: globalCfg.ticketShowGuide,
  } : globalCfg;

  const r = (str = '') => str
    .replace(/\{ticketNum\}/g, String(ticketNum).padStart(4, '0'))
    .replace(/\{user\}/g, `${creator}`)
    .replace(/\{optionName\}/g, optionData?.name || '');

  const embed = new EmbedBuilder()
    .setTitle(r(c.ticketTitle || `🎫 Ticket #${String(ticketNum).padStart(4, '0')}`))
    .setDescription(r(c.ticketDesc || `Xin chào ${creator}!`))
    .setTimestamp();

  const rawColor = c.ticketColor ?? optionData?.color;
  const cleanColor = rawColor && rawColor !== 'none' ? String(rawColor).replace('#', '') : '';
  if (/^[0-9a-fA-F]{6}$/.test(cleanColor)) {
    embed.setColor(parseInt(cleanColor, 16));
  }

  const fields = [];
  if (c.ticketShowType !== false) fields.push({ name: '📋 Loại Ticket', value: typeDisplay, inline: true });
  if (c.ticketShowCreator !== false) fields.push({ name: '👤 Người Tạo', value: `${creator} (${creator.username})`, inline: true });
  if (c.ticketShowTime !== false) fields.push({ name: '📅 Thời Gian', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true });
  if (c.ticketShowGuide !== false) {
    const guidance = c.ticketGuidance || '• Mô tả chi tiết\n• Kèm ảnh/video nếu có';
    fields.push({ name: '📌 Hướng Dẫn', value: guidance, inline: false });
  }
  // Form data → 1 field tổng hợp
  if (formData && Object.keys(formData).length > 0) {
    const formText = Object.values(formData)
      .map((f) => `**${f.label}**: ${f.value || '_(trống)_'}`)
      .join('\n');
    fields.push({ name: '📝 Thông Tin User Cung Cấp', value: formText.slice(0, 1000), inline: false });
  }

  if (fields.length) embed.addFields(fields);

  embed.setFooter({ text: r(c.ticketFooter || `ID: ${ticketNum}`) });

  const claimButton = new ButtonBuilder().setCustomId('ticket_claim').setLabel('Claim').setStyle(ButtonStyle.Success);
  const closeButton = new ButtonBuilder().setCustomId('ticket_close').setLabel('Đóng').setStyle(ButtonStyle.Danger);
  const row = new ActionRowBuilder().addComponents(claimButton, closeButton);

  let pingContent = `${creator}`;
  if (optionData?.pingStaff) {
    const pings = parsePings(channel.guild, optionData.pingStaff);
    if (pings) pingContent += ` ${pings}`;
  }

  const msg = await channel.send({ content: pingContent, embeds: [embed], components: [row] });
  await msg.pin().catch(() => {});
}

/**
 * Đổi tên channel sau khi claim
 */
export async function renameTicketChannel(channel, claimerName, ticketNum, priority = 'normal') {
  try {
    const newName = buildTicketChannelName({
      priority,
      claimerName,
      ticketNum,
    });
    await channel.setName(newName);
    return newName;
  } catch (error) {
    logger.error('Lỗi đổi tên:', error.message);
    throw error;
  }
}

/**
 * Gửi embed log khi đóng ticket
 */
export async function sendCloseLog(guild, logChannelId, ticketInfo) {
  try {
    const logChannel = guild.channels.cache.get(logChannelId);
    if (!logChannel) return;

    const { ticketNum, optionName, creatorName, claimerName, closedBy, ticketId } = ticketInfo;
    const webUrl = process.env.WEB_URL || '';
    const transcriptLink = webUrl ? `${webUrl}/tickets/${ticketId}` : null;

    const embed = new EmbedBuilder()
      .setColor(Colors.Grey)
      .setTitle(`🔒 Ticket #${String(ticketNum).padStart(4, '0')} Đã Đóng`)
      .addFields(
        { name: '📋 Loại', value: optionName || 'Option', inline: true },
        { name: '👤 Người Tạo', value: creatorName || 'Không rõ', inline: true },
        { name: '👮 Staff', value: claimerName || 'Chưa claim', inline: true },
        { name: '🔒 Đóng Bởi', value: closedBy || 'Không rõ', inline: true },
        { name: '🕐 Thời Gian', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true },
        ...(transcriptLink ? [{ name: '📄 Transcript', value: `[Xem trên dashboard](${transcriptLink})`, inline: false }] : []),
      )
      .setTimestamp();

    await logChannel.send({ embeds: [embed] });
  } catch (error) {
    logger.error('Lỗi gửi log đóng:', error.message);
  }
}
