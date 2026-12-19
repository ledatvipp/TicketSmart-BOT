// /ticket — slash group command cho staff
// Subcommands: claim, add, remove, close, priority, tag, assign, note, canned, summary, ai-assist, watch, unwatch
import { randomUUID } from 'crypto';
import {
  SlashCommandBuilder,
  EmbedBuilder,
  Colors,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { lookupTicket, invalidate } from '../utils/ticketCache.js';
import { getConfig, getStaff, updateTicketWorkflow } from '../utils/api.js';
import { BotGuard } from '../security/botGuard.js';
import logger from '../utils/logger.js';
import axios from 'axios';
import { closingNotice, finalizeClosedTicketChannel } from '../handlers/closedTicketChannel.js';
import { interpolateMacro } from '../../services/macroInterpolator.js';

const API_URL = process.env.API_URL || `http://localhost:${process.env.PORT || 3001}`;
const SECRET = process.env.BOT_API_SECRET;
const H = SECRET ? { 'X-Bot-Secret': SECRET } : {};

const STAFF_AI_DRAFT_TTL_MS = 20 * 60_000;
const STAFF_AI_DRAFT_MAX = 200;
const staffAiDraftCache = new Map();

function saveStaffAiDraft(entry) {
  const now = Date.now();
  for (const [key, item] of staffAiDraftCache.entries()) {
    if (!item || item.expiresAt <= now) staffAiDraftCache.delete(key);
  }
  while (staffAiDraftCache.size >= STAFF_AI_DRAFT_MAX) {
    const oldestKey = staffAiDraftCache.keys().next().value;
    if (!oldestKey) break;
    staffAiDraftCache.delete(oldestKey);
  }
  const draftId = randomUUID().replace(/-/g, '').slice(0, 12);
  staffAiDraftCache.set(draftId, {
    ...entry,
    expiresAt: now + STAFF_AI_DRAFT_TTL_MS,
  });
  return draftId;
}

function getStaffAiDraft(draftId) {
  const item = staffAiDraftCache.get(draftId);
  if (!item) return null;
  if (item.expiresAt <= Date.now()) {
    staffAiDraftCache.delete(draftId);
    return null;
  }
  return item;
}

function collectMessageMedia(message) {
  const attachments = [...message.attachments.values()].map((a) => ({
    kind: 'attachment',
    url: a.url,
    name: a.name,
    contentType: a.contentType,
  }));
  const embeds = message.embeds
    .map((e, index) => ({
      kind: 'embed',
      title: e.title || '',
      description: e.description || '',
      url: e.url || '',
      color: e.color || null,
      image: e.image?.url || '',
      thumbnail: e.thumbnail?.url || '',
      author: e.author?.name || '',
      provider: e.provider?.name || '',
      footer: e.footer?.text || '',
      index,
    }))
    .filter((e) => e.title || e.description || e.image || e.thumbnail || e.url);
  return [...attachments, ...embeds];
}

export const data = new SlashCommandBuilder()
  .setName('ticket')
  .setDescription('Quản lý ticket (staff only)')
  .addSubcommand((sc) => sc
    .setName('claim').setDescription('Nhận (claim) xử lý ticket này')
  )
  .addSubcommand((sc) => sc
    .setName('add').setDescription('Thêm người chơi/thành viên vào ticket')
    .addUserOption((o) => o.setName('user').setDescription('Thành viên cần thêm').setRequired(true))
  )
  .addSubcommand((sc) => sc
    .setName('remove').setDescription('Gỡ thành viên khỏi ticket channel')
    .addUserOption((o) => o.setName('user').setDescription('Thành viên cần gỡ').setRequired(true))
  )
  .addSubcommand((sc) => sc
    .setName('close').setDescription('Đóng ticket hiện tại')
    .addStringOption((o) => o.setName('reason').setDescription('Lý do (tùy chọn)'))
  )
  .addSubcommand((sc) => sc
    .setName('priority').setDescription('Đổi priority')
    .addStringOption((o) => o.setName('level').setDescription('Mức độ').setRequired(true)
      .addChoices(
        { name: 'Normal', value: 'normal' },
        { name: 'High', value: 'high' },
        { name: 'Urgent', value: 'urgent' },
      ))
  )
  .addSubcommand((sc) => sc
    .setName('tag').setDescription('Thêm/xóa tag')
    .addStringOption((o) => o.setName('action').setDescription('add|remove').setRequired(true)
      .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }))
    .addStringOption((o) => o.setName('name').setDescription('Tag name').setRequired(true))
  )
  .addSubcommand((sc) => sc
    .setName('assign').setDescription('Transfer ticket cho staff khác')
    .addUserOption((o) => o.setName('user').setDescription('Staff').setRequired(true))
  )
  .addSubcommand((sc) => sc
    .setName('note').setDescription('Thêm ghi chú nội bộ')
    .addStringOption((o) => o.setName('text').setDescription('Ghi chú').setRequired(true))
  )
  .addSubcommand((sc) => sc
    .setName('canned').setDescription('Gửi canned response')
    .addStringOption((o) => o.setName('shortcut').setDescription('Shortcut').setRequired(true).setAutocomplete(true))
  )
  .addSubcommand((sc) => sc
    .setName('summary').setDescription('Hiện summary ticket'))
  .addSubcommand((sc) => sc
    .setName('ai-assist').setDescription('Nhờ AI tóm tắt nhanh ticket và gợi ý câu trả lời cho Staff')
    .addStringOption((o) => o
      .setName('huong_xu_ly')
      .setDescription('Gợi ý hướng xử lý để AI soạn câu trả lời (tùy chọn)')
      .setRequired(false)
      .setMaxLength(300)))
  .addSubcommand((sc) => sc
    .setName('watch').setDescription('Theo dõi ticket (nhận noti khi có activity)'))
  .addSubcommand((sc) => sc
    .setName('unwatch').setDescription('Bỏ theo dõi'));

export async function autocomplete(interaction) {
  const focused = interaction.options.getFocused();
  try {
    const { data } = await axios.get(`${API_URL}/api/canned`, {
      headers: { ...H, Authorization: '' }, // canned cần auth, skip ở đây
      timeout: 3000,
    }).catch(() => ({ data: { data: [] } }));
    const items = data?.data || [];
    const filtered = items.filter((c) => c.shortcut.toLowerCase().includes(focused.toLowerCase())).slice(0, 25);
    await interaction.respond(filtered.map((c) => ({ name: `/${c.shortcut} — ${c.title}`, value: c.shortcut })));
  } catch {
    await interaction.respond([]);
  }
}

async function verifyTicketStaffAccess(interaction) {
  const config = await getConfig().catch(() => null);
  const cfg = config?.data || config || {};
  let dbStaff = [];
  try {
    dbStaff = await getStaff();
  } catch (e) {
    logger.error('Lỗi khi lấy danh sách staff từ API:', e.message);
  }
  const memberId = interaction.member?.id || interaction.user?.id;
  const isDbStaff = dbStaff.some((s) => s.discordId === memberId);
  const isStaff = (cfg.staffRoleId && interaction.member?.roles?.cache?.has(cfg.staffRoleId)) || isDbStaff;
  const isAdmin = interaction.member?.permissions?.has?.('Administrator');
  return Boolean(isStaff || isAdmin);
}

export async function execute(interaction) {
  // Verify staff
  const allowed = await verifyTicketStaffAccess(interaction);
  if (!allowed) {
    return interaction.reply({ content: '❌ Chỉ staff được dùng lệnh này.', flags: MessageFlags.Ephemeral });
  }

  const ticket = await lookupTicket(interaction.channelId);
  if (!ticket) {
    return interaction.reply({ content: '❌ Channel này không phải ticket.', flags: MessageFlags.Ephemeral });
  }

  const sub = interaction.options.getSubcommand();
  try {
    switch (sub) {
      case 'claim':     return cmdClaim(interaction, ticket);
      case 'add':       return cmdAdd(interaction, ticket);
      case 'remove':    return cmdRemove(interaction, ticket);
      case 'close':     return cmdClose(interaction, ticket);
      case 'priority':  return cmdPriority(interaction, ticket);
      case 'tag':       return cmdTag(interaction, ticket);
      case 'assign':    return cmdAssign(interaction, ticket);
      case 'note':      return cmdNote(interaction, ticket);
      case 'canned':    return cmdCanned(interaction, ticket);
      case 'summary':   return cmdSummary(interaction, ticket);
      case 'ai-assist': return cmdAiAssist(interaction, ticket, interaction.options.getString('huong_xu_ly') || '');
      case 'watch':     return cmdWatch(interaction, ticket, true);
      case 'unwatch':   return cmdWatch(interaction, ticket, false);
    }
  } catch (err) {
    logger.error(`/ticket ${sub} lỗi:`, err.message);
    const reply = { content: '❌ ' + err.message, flags: MessageFlags.Ephemeral };
    if (interaction.deferred) await interaction.editReply(reply); else await interaction.reply(reply);
  }
}

// ─── Helpers gọi API qua bot secret ─────────────────────────────────────
function actorHeaders(user) {
  return user ? { ...H, 'X-Bot-Actor': JSON.stringify({ discordId: user.id, username: user.username }) } : H;
}
async function apiPatchByChannel(channelId, path, body, actor = null) {
  return axios.patch(`${API_URL}/api/tickets/by-channel/${channelId}/${path}`, body, { headers: actorHeaders(actor), timeout: 10000 });
}
async function apiPatch(id, path, body, actor = null) {
  return axios.patch(`${API_URL}/api/tickets/${id}/${path}`, body, { headers: actorHeaders(actor), timeout: 10000 });
}
async function apiPost(id, path, body, actor = null) {
  return axios.post(`${API_URL}/api/tickets/${id}/${path}`, body, { headers: actorHeaders(actor), timeout: 10000 });
}

// ─── Subcommands ─────────────────────────────────────────────────────────
async function cmdClaim(interaction, ticket) {
  const { member, channel, user } = interaction;
  if (ticket.claimerId) {
    return interaction.reply({
      content: `❌ Ticket này đã được <@${ticket.claimerId}> nhận xử lý trước đó!`,
      flags: MessageFlags.Ephemeral,
    });
  }
  await interaction.deferReply();
  const claimerId = user.id;
  const claimerName = member.displayName || user.username;

  try {
    const config = await getConfig().catch(() => null);
    const cfg = config?.data || config || {};

    await axios.patch(`${API_URL}/api/tickets/by-channel/${channel.id}/claim`, {}, {
      headers: actorHeaders(user),
      timeout: 10000,
    });

    const updatedTicket = await updateTicketWorkflow(channel.id, {
      workflowStatus: 'waiting_staff',
      ...(cfg.ticketAiPauseWhenClaimed !== false ? { aiPaused: true } : {}),
      lastStaffMessageAt: new Date().toISOString(),
    }, { discordId: claimerId, username: claimerName, role: 'STAFF' });
    invalidate(channel.id);

    const { renameTicketChannel } = await import('../handlers/ticketManager.js');
    await renameTicketChannel(channel, claimerName, ticket.ticketNum, ticket.priority || 'normal');

    const { refreshTicketPanel } = await import('../handlers/ticketPanel.js');
    await refreshTicketPanel(channel, updatedTicket || { ...ticket, claimerId, claimerName, status: 'claimed' });

    const claimEmbed = new EmbedBuilder()
      .setColor(Colors.Green)
      .setTitle('✅ Ticket Đã Được Nhận')
      .setDescription(`Staff <@${claimerId}> đã nhận xử lý ticket này!`)
      .setTimestamp();

    await interaction.editReply({ embeds: [claimEmbed] });
    logger.ticket('CLAIM (CMD)', ticket.ticketNum, `bởi ${claimerName}`);
  } catch (error) {
    logger.error('Lỗi cmdClaim:', error.message);
    await interaction.editReply({ content: '❌ Có lỗi xảy ra khi nhận ticket. Vui lòng thử lại!' });
  }
}

async function cmdAdd(interaction, ticket) {
  const targetUser = interaction.options.getUser('user');
  const { channel, user } = interaction;

  if (targetUser.bot) {
    return interaction.reply({ content: '❌ Không thể thêm tài khoản Bot vào ticket.', flags: MessageFlags.Ephemeral });
  }

  try {
    await channel.permissionOverwrites.edit(targetUser.id, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      AttachFiles: true,
    }, { reason: `Thêm vào ticket bởi ${user.username}` });

    const embed = new EmbedBuilder()
      .setColor(Colors.Green)
      .setDescription(`➕ <@${targetUser.id}> đã được thêm vào ticket bởi <@${user.id}>.`)
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  } catch (error) {
    logger.error('Lỗi khi thêm thành viên vào ticket:', error.message);
    await interaction.reply({ content: `❌ Không thể thêm thành viên: ${error.message}`, flags: MessageFlags.Ephemeral });
  }
}

async function cmdRemove(interaction, ticket) {
  const targetUser = interaction.options.getUser('user');
  const { channel, user } = interaction;

  if (targetUser.id === ticket.creatorId) {
    return interaction.reply({ content: '❌ Không thể gỡ người tạo ticket khỏi channel!', flags: MessageFlags.Ephemeral });
  }

  try {
    await channel.permissionOverwrites.delete(targetUser.id, `Gỡ khỏi ticket bởi ${user.username}`);

    const embed = new EmbedBuilder()
      .setColor(Colors.Orange)
      .setDescription(`➖ <@${targetUser.id}> đã được gỡ khỏi ticket bởi <@${user.id}>.`)
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  } catch (error) {
    logger.error('Lỗi khi gỡ thành viên khỏi ticket:', error.message);
    await interaction.reply({ content: `❌ Không thể gỡ thành viên: ${error.message}`, flags: MessageFlags.Ephemeral });
  }
}

async function cmdClose(interaction, ticket) {
  const { member, channel, guild, user } = interaction;
  await interaction.deferReply();
  const reason = interaction.options.getString('reason') || '';

  // 1. Flush 100 message cuối vào DB
  let flushedMessages = [];
  try {
    const fetched = await channel.messages.fetch({ limit: 100 });
    const messagesArray = [...fetched.values()]
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => ({
        discordMessageId: m.id,
        authorId: m.author?.id,
        authorName: m.author?.displayName || m.author?.username,
        authorAvatar: m.author?.displayAvatarURL?.() || null,
        isBot: m.author?.bot || false,
        content: m.content || '',
        attachments: collectMessageMedia(m),
        timestamp: m.createdAt,
      }));
    flushedMessages = messagesArray;
    if (messagesArray.length) {
      await axios.post(`${API_URL}/api/messages`, { channelId: channel.id, messages: messagesArray }, { headers: H, timeout: 5000 }).catch(() => {});
    }
  } catch (e) {
    logger.warn('Lỗi flush messages trong cmdClose:', e.message);
  }

  // 2. Gọi API close ticket
  try {
    await apiPatchByChannel(channel.id, 'close', {
      reason,
      closeType: reason ? 'custom' : 'silent',
    }, user);
  } catch (e) {
    logger.warn('Lỗi API close trong cmdClose:', e.message);
  }

  let autoCloseSummary = '';
  if (!reason && flushedMessages.some((m) => !m.isBot && String(m.content || '').trim())) {
    const aiCloseResp = await axios.post(`${API_URL}/api/intelligence/bot/admin-assist`, {
      mode: 'TicketCloseSummary',
      guildId: interaction.guildId || guild?.id || '',
      ticket: {
        ticketNum: ticket.ticketNum,
        optionName: ticket.option?.name || '',
        clusterKey: ticket.clusterKey || '',
      },
      messages: flushedMessages.slice(-20).map((m) => ({
        authorName: m.authorName,
        isBot: m.isBot,
        content: m.content,
      })),
    }, { headers: H, timeout: 6500 }).catch(() => null);
    autoCloseSummary = String(aiCloseResp?.data?.data?.closeSummary || '').trim();
    if (autoCloseSummary) {
      axios.post(`${API_URL}/api/messages/internal`, {
        ticketId: ticket.id,
        content: `[AI Đóng Ticket] ${autoCloseSummary}`,
      }, { headers: actorHeaders(user), timeout: 4000 }).catch(() => {});
    }
  }

  invalidate(channel.id);

  // Nạp cấu hình trước: thông báo đóng phụ thuộc closedTicketRetentionHours.
  const config = await getConfig().catch(() => null);
  const cfg = config?.data || config || {};

  // Gửi thông báo đóng trong kênh
  const closingEmbed = new EmbedBuilder()
    .setColor(Colors.Red)
    .setTitle('🔒 Đang Đóng Ticket...')
    .setDescription(
      `Đóng bởi <@${user.id}>.` +
      `${reason ? `\n\n**Lý do:** ${reason}` : ''}` +
      `${autoCloseSummary ? `\n🤖 **Tóm tắt phiên hỗ trợ:** ${autoCloseSummary}` : ''}` +
      `\n\n${closingNotice(cfg)}`,
    )
    .setTimestamp();
  await interaction.editReply({ embeds: [closingEmbed] });

  // 3. DM rating cho creator nếu enabled
  if (reason && cfg.ratingDmEnabled !== false) {
    const { sendRatingDM } = await import('../handlers/ratingHandler.js');
    sendRatingDM(interaction.client, {
      ...ticket,
      claimerId: ticket.claimerId || user.id,
      claimerName: ticket.claimerName || member.displayName || user.username,
      closeReason: reason,
    }, { reason, closeType: 'custom', staffName: ticket.claimerName || member.displayName || user.username }).catch(() => {});
  }

  // 4. Gửi transcript vào log channel
  if (cfg.logChannelId) {
    try {
      await axios.post(
        `${API_URL}/api/tickets/${ticket.id}/send-to-channel`,
        { channelId: cfg.logChannelId, includeTranscript: true },
        { headers: H, timeout: 15000 }
      );
    } catch (err) {
      logger.warn('Lỗi khi gửi transcript log trong cmdClose:', err.message);
      // Fallback log cơ bản
      const { sendCloseLog } = await import('../handlers/ticketManager.js');
      await sendCloseLog(guild, cfg.logChannelId, {
        ticketId: ticket.id,
        ticketNum: ticket.ticketNum,
        optionName: ticket.option?.name ? `${ticket.option.emoji || ''} ${ticket.option.name}` : 'Option',
        creatorName: ticket.creatorName,
        claimerName: ticket.claimerName,
        closedBy: member.displayName || user.username,
      });
    }
  }

  logger.ticket('ĐÓNG (CMD)', ticket.ticketNum, `bởi ${user.username}`);

  // 5. Xóa ngay (sau 5s) hoặc lưu trữ N giờ rồi để Auto Cleanup xóa — tùy closedTicketRetentionHours.
  await finalizeClosedTicketChannel({ channel, ticket, cfg, reason: `Ticket #${ticket.ticketNum} đã đóng bởi lệnh` });
}

async function cmdPriority(interaction, ticket) {
  const level = interaction.options.getString('level');
  await axios.patch(`${API_URL}/api/tickets/${ticket.id}/priority`, { priority: level }, {
    headers: { ...H, 'X-Bot-Actor': JSON.stringify({ discordId: interaction.user.id, username: interaction.user.username }) },
    timeout: 10000,
  }).catch(async () => {
    // Fallback: gọi trực tiếp bằng prisma không khả thi từ bot → dùng audit qua API
    await apiPatch(ticket.id, 'priority', { priority: level }, interaction.user);
  });
  invalidate(interaction.channelId);

  const { updateChannelPriorityName, notifyUrgentPriority } = await import('../handlers/ticketManager.js');
  await updateChannelPriorityName(interaction.channel, level);

  if (level === 'urgent') {
    await notifyUrgentPriority(interaction.channel, ticket, interaction.user);
  }

  await interaction.reply({ content: `⚡ Priority → **${level}**` });
}

async function cmdTag(interaction, ticket) {
  const action = interaction.options.getString('action');
  const name = interaction.options.getString('name').trim();
  const current = (ticket.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  let updated;
  if (action === 'add') updated = Array.from(new Set([...current, name]));
  else updated = current.filter((t) => t !== name);
  await apiPatch(ticket.id, 'tags', { tags: updated }, interaction.user);
  invalidate(interaction.channelId);
  await interaction.reply({ content: `🏷️ Tags: ${updated.length ? updated.join(', ') : '_(trống)_'}` });
}

async function cmdAssign(interaction, ticket) {
  const target = interaction.options.getUser('user');
  const dbStaff = await getStaff();
  if (!dbStaff.some((staff) => staff.discordId === target.id)) {
    return interaction.reply({ content: '❌ Người được giao phải có trong danh sách staff dashboard.', flags: MessageFlags.Ephemeral });
  }
  await apiPatchByChannel(interaction.channelId, 'assign', { discordId: target.id }, interaction.user);
  invalidate(interaction.channelId);
  await interaction.reply({
    embeds: [new EmbedBuilder().setColor(Colors.Blue).setTitle('🔄 Ticket transfer').setDescription(`Đã giao cho <@${target.id}> bởi <@${interaction.user.id}>`).setTimestamp()],
  });
}

async function cmdNote(interaction, ticket) {
  const text = interaction.options.getString('text');
  await axios.post(`${API_URL}/api/messages/internal`, {
    ticketId: ticket.id,
    content: text,
  }, {
    headers: actorHeaders(interaction.user),
    timeout: 10000,
  });
  await interaction.reply({ content: '📝 Đã lưu ghi chú nội bộ.', flags: MessageFlags.Ephemeral });
}

async function cmdCanned(interaction, ticket) {
  const shortcut = interaction.options.getString('shortcut');
  // Lookup canned từ API
  const { data } = await axios.get(`${API_URL}/api/canned/lookup/${encodeURIComponent(shortcut)}`, {
    headers: H, timeout: 5000,
  }).catch(() => ({ data: null }));
  const canned = data?.data;
  if (!canned) return interaction.reply({ content: '❌ Không tìm thấy canned: /' + shortcut, flags: MessageFlags.Ephemeral });

  const content = interpolateMacro(canned.content, {
    ticket,
    staff: { id: interaction.user.id, name: interaction.member?.displayName || interaction.user.username },
  }, { platform: 'discord' });

  await interaction.reply({
    content: `**${interaction.user.username}** (Staff):\n${content}`,
    allowedMentions: { parse: ['users'] },
  });
}

async function cmdSummary(interaction, ticket) {
  const sinceOpen = Math.floor((Date.now() - new Date(ticket.openedAt).getTime()) / 60_000);
  const embed = new EmbedBuilder()
    .setColor(Colors.Blue)
    .setTitle(`📊 Summary #${String(ticket.ticketNum).padStart(4, '0')}`)
    .addFields(
      { name: 'Status', value: ticket.status, inline: true },
      { name: 'Priority', value: ticket.priority, inline: true },
      { name: 'Open', value: `${sinceOpen}m`, inline: true },
      { name: 'Creator', value: `<@${ticket.creatorId}>`, inline: true },
      { name: 'Staff', value: ticket.claimerId ? `<@${ticket.claimerId}>` : '—', inline: true },
      { name: 'Messages', value: String(ticket.messageCount || 0), inline: true },
      ...(ticket.tags ? [{ name: 'Tags', value: ticket.tags }] : []),
      ...(ticket.note ? [{ name: 'Note', value: ticket.note.slice(0, 200) }] : []),
    )
    .setTimestamp();
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_staff_ai_run')
      .setLabel('✨ AI Tóm tắt & Gợi ý')
      .setStyle(ButtonStyle.Primary),
  );
  await interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral });
}

async function fetchRecentTicketMessagesForAi(channel, limit = 25) {
  const fetched = await channel.messages.fetch({ limit }).catch(() => null);
  if (!fetched) return [];
  return [...fetched.values()]
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .map((m) => {
      const embedSnippet = !m.content && m.embeds?.[0]
        ? [m.embeds[0].title, m.embeds[0].description].filter(Boolean).join(' — ')
        : '';
      return {
        authorName: m.member?.displayName || m.author?.displayName || m.author?.username || 'Member',
        isBot: Boolean(m.author?.bot),
        content: (m.content || embedSnippet || '').trim(),
      };
    })
    .filter((m) => m.content.length > 0);
}

export function buildStaffAiDraftPayload({ ticket, draftId, draft }) {
  const embed = new EmbedBuilder()
    .setColor(0x8B5CF6)
    .setTitle(`✨ Trợ lý AI Ticket #${String(ticket?.ticketNum || 0).padStart(4, '0')}`)
    .setDescription(`**📌 Tóm tắt nhanh:**\n${String(draft.summary || '').slice(0, 1200)}`)
    .addFields(
      ...(Array.isArray(draft.missingInfo) && draft.missingInfo.length
        ? [{
          name: '❓ Thông tin nên hỏi thêm',
          value: draft.missingInfo.map((i) => `• ${i}`).join('\n').slice(0, 1000),
          inline: false,
        }]
        : []),
      { name: '⚡ Độ ưu tiên gợi ý', value: `\`${draft.suggestedPriority || 'normal'}\``, inline: true },
      { name: '📚 FAQ / Canned khớp', value: draft.matchedKnowledge || '*(Không có mẫu khớp sẵn)*', inline: true },
      { name: '💬 Câu trả lời đề xuất', value: String(draft.suggestedReply || '').slice(0, 1020), inline: false },
    )
    .setFooter({ text: `Model: ${draft.modelUsed || 'MiniMax'} • Chỉ hiển thị riêng cho Staff` })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`ticket_staff_ai_send:${draftId}`)
      .setLabel('📤 Gửi câu trả lời')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`ticket_staff_ai_edit:${draftId}`)
      .setLabel('✏️ Sửa rồi gửi')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`ticket_staff_ai_note:${draftId}`)
      .setLabel('📝 Lưu Note nội bộ')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

async function cmdAiAssist(interaction, ticket, staffHint = '') {
  const aiLimit = BotGuard.checkAiCommandRateLimit(interaction.user.id);
  if (!aiLimit.allowed) {
    return interaction.reply({ content: aiLimit.reason, flags: MessageFlags.Ephemeral });
  }

  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  const messages = await fetchRecentTicketMessagesForAi(interaction.channel, 25);
  const resp = await axios.post(`${API_URL}/api/intelligence/bot/admin-assist`, {
    mode: 'TicketStaffAssist',
    guildId: interaction.guildId || '',
    ticket: {
      id: ticket.id,
      ticketNum: ticket.ticketNum,
      optionName: ticket.option?.name || '',
      clusterKey: ticket.clusterKey || '',
      priority: ticket.priority || 'normal',
      formData: ticket.formData || '',
    },
    messages,
    staffHint: String(staffHint || '').slice(0, 300),
  }, { headers: H, timeout: 22_000 });

  const draft = resp?.data?.data;
  if (!draft?.suggestedReply) {
    return interaction.editReply({ content: '❌ AI chưa tạo được bản gợi ý lúc này. Vui lòng thử lại.' });
  }

  const draftId = saveStaffAiDraft({
    ticketId: ticket.id,
    channelId: interaction.channelId,
    creatorId: ticket.creatorId || '',
    summary: draft.summary,
    suggestedReply: draft.suggestedReply,
  });

  const payload = buildStaffAiDraftPayload({ ticket, draftId, draft });
  return interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
}

async function sendStaffAiReplyToChannel(interaction, replyText, creatorId = '') {
  const staffDisplayName = interaction.member?.displayName || interaction.user?.username || 'Staff';
  const safeContent = String(replyText || '').replace(/@(everyone|here)/gi, '@\u200b$1').trim();
  await interaction.channel.send({
    content: `**${staffDisplayName}** (Staff):\n${safeContent}`,
    allowedMentions: { parse: [], users: creatorId ? [creatorId] : [] },
  });
  await updateTicketWorkflow(interaction.channelId, {
    workflowStatus: 'waiting_user',
    lastStaffMessageAt: new Date().toISOString(),
  }, {
    discordId: interaction.user.id,
    username: staffDisplayName,
    role: 'STAFF',
  }).catch(() => {});
}

export async function handleTicketStaffAiInteraction(interaction) {
  const customId = interaction?.customId || '';
  if (!customId.startsWith('ticket_staff_ai_')) return false;

  const allowed = await verifyTicketStaffAccess(interaction);
  if (!allowed) {
    await interaction.reply({ content: '❌ Chỉ Staff mới được dùng trợ lý AI ticket.', flags: MessageFlags.Ephemeral });
    return true;
  }

  if (customId === 'ticket_staff_ai_run') {
    const ticket = await lookupTicket(interaction.channelId);
    if (!ticket) {
      await interaction.reply({ content: '❌ Không tìm thấy dữ liệu ticket cho kênh này.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await cmdAiAssist(interaction, ticket, '');
    return true;
  }

  const [, draftId = ''] = customId.split(':');

  if (customId.startsWith('ticket_staff_ai_send:')) {
    const draft = getStaffAiDraft(draftId);
    if (!draft || draft.channelId !== interaction.channelId) {
      await interaction.reply({ content: '⏳ Bản nháp gợi ý này đã hết hạn, vui lòng chạy lại `/ticket ai-assist`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferUpdate();
    await sendStaffAiReplyToChannel(interaction, draft.suggestedReply, draft.creatorId);
    await interaction.editReply({
      content: '✅ Đã gửi câu trả lời đề xuất vào kênh ticket!',
      embeds: [],
      components: [],
    });
    return true;
  }

  if (customId.startsWith('ticket_staff_ai_edit:')) {
    const draft = getStaffAiDraft(draftId);
    if (!draft || draft.channelId !== interaction.channelId) {
      await interaction.reply({ content: '⏳ Bản nháp gợi ý này đã hết hạn, vui lòng chạy lại `/ticket ai-assist`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const modal = new ModalBuilder()
      .setCustomId(`ticket_staff_ai_modal:${draftId}`)
      .setTitle('Chỉnh sửa câu trả lời AI')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reply_content')
            .setLabel('Nội dung gửi vào ticket')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(1900)
            .setValue(String(draft.suggestedReply || '').slice(0, 1900)),
        ),
      );
    await interaction.showModal(modal);
    return true;
  }

  if (customId.startsWith('ticket_staff_ai_modal:') && interaction.isModalSubmit?.()) {
    const draft = getStaffAiDraft(draftId);
    const edited = interaction.fields.getTextInputValue('reply_content')?.trim();
    if (!edited) {
      await interaction.reply({ content: '❌ Nội dung câu trả lời không được để trống.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await sendStaffAiReplyToChannel(interaction, edited, draft?.creatorId || '');
    await interaction.editReply({ content: '✅ Đã gửi câu trả lời (đã chỉnh sửa) vào kênh ticket!' });
    return true;
  }

  if (customId.startsWith('ticket_staff_ai_note:')) {
    const draft = getStaffAiDraft(draftId);
    if (!draft || draft.channelId !== interaction.channelId) {
      await interaction.reply({ content: '⏳ Bản nháp gợi ý này đã hết hạn, vui lòng chạy lại `/ticket ai-assist`.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await axios.post(`${API_URL}/api/messages/internal`, {
      ticketId: draft.ticketId,
      content: `[AI Tóm tắt] ${draft.summary}`,
    }, { headers: actorHeaders(interaction.user), timeout: 10_000 });
    await interaction.editReply({ content: '📝 Đã lưu tóm tắt AI vào ghi chú nội bộ của ticket.' });
    return true;
  }

  return false;
}

async function cmdWatch(interaction, ticket, watch) {
  await apiPost(ticket.id, watch ? 'watch' : 'unwatch', { discordId: interaction.user.id });
  invalidate(interaction.channelId);
  await interaction.reply({ content: watch ? '👁️ Đã watch ticket này' : '👁️ Bỏ watch', flags: MessageFlags.Ephemeral });
}
