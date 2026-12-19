import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  createSmartLearnCandidate,
  getSmartLearnCandidate,
  saveSmartLearnDeliveryRefs,
  reviewSmartLearnCandidate,
  loadConfig,
  getClusters,
  getStaff,
} from '../utils/api.js';
import { mergeClusters, clusterColor, clusterLabel } from '../../clusters/clusterCatalog.js';
import logger from '../utils/logger.js';
import { botCanReadCandidate, requiresPublicConfirmation } from '../../smartlearn/review-access.js';
import { hasPermission } from '../../api/security/policyCore.js';
import { canonicalizeVietnameseQuestion, polishVietnameseAnswer } from '../../smartlearn/smartLearnQualityGate.js';

const reviewModalSnapshots = new Map();

function visibleReviewFingerprint(message) {
  return (message?.embeds || []).map((embed) => /\bReview ([a-f0-9]{64})\b/.exec(embed.footer?.text || '')?.[1]).find(Boolean);
}

async function showSnapshotModal(interaction, candidate, modal) {
  for (const [key, value] of reviewModalSnapshots) if (value.expiresAt <= Date.now()) reviewModalSnapshots.delete(key);
  if (reviewModalSnapshots.size >= 500) return interaction.reply({ content: 'Có quá nhiều form đang mở. Hãy thử lại sau.', flags: MessageFlags.Ephemeral });
  reviewModalSnapshots.set(interaction.id, {
    userId: interaction.user.id,
    candidateId: candidate.id,
    fingerprint: candidate.reviewFingerprint,
    expiresAt: Date.now() + 5 * 60_000,
  });
  modal.setCustomId(`${modal.data.custom_id}:${interaction.id}`);
  return interaction.showModal(modal);
}

function parseIds(value = '') {
  return String(value).split(',').map((id) => id.trim()).filter((id) => /^\d{15,22}$/.test(id));
}

function safeJson(value, fallback = []) {
  if (Array.isArray(value) || (value && typeof value === 'object')) return value;
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function clean(value, max = 1000) {
  return String(value ?? '')
    .replace(/@everyone|@here/gi, '@ everyone')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

function shortCandidateCode(candidateId = '') {
  const str = String(candidateId || '');
  return str.length > 6 ? str.slice(-5).toUpperCase() : str;
}

function statusMeta(status) {
  return ({
    PENDING: { label: 'Chờ xác minh', color: 0xf59e0b },
    NEEDS_ADMIN: { label: 'Chờ xác minh', color: 0xf59e0b },
    CONFLICTED: { label: 'Chờ xác minh (Xung đột)', color: 0xef4444 },
    PUBLISHING: { label: 'Đang xuất bản', color: 0x5865f2 },
    APPROVED: { label: 'Đã duyệt', color: 0x22c55e },
    REJECTED: { label: 'Đã từ chối', color: 0xef4444 },
  })[status] || { label: status || 'Chờ xác minh', color: 0xf59e0b };
}

function candidateSource(candidate) {
  if (candidate.sourceChannelId && candidate.sourceMessageId) {
    return `<#${candidate.sourceChannelId}> • [Mở tin nhắn gốc](https://discord.com/channels/${candidate.guildId}/${candidate.sourceChannelId}/${candidate.sourceMessageId})`;
  }
  if (candidate.sourceChannelId) return `<#${candidate.sourceChannelId}>`;
  return candidate.sourceType || 'Smart Assistant';
}

/**
 * Xây dựng thẻ duyệt "📚 Kiến thức mới cần duyệt" tối giản, chuẩn đẹp theo phong cách SkyNet Bot (Ảnh 2 & 3)
 */
export function buildSmartLearnReviewPayload(candidate, clusters = []) {
  const status = statusMeta(candidate.status);
  const shortId = shortCandidateCode(candidate.id);
  const formattedQuestion = canonicalizeVietnameseQuestion(candidate.question) || clean(candidate.question, 1024);
  const rawAnswer = clean(candidate.proposedAnswer || '', 1024);
  const formattedAnswer = rawAnswer
    ? polishVietnameseAnswer(rawAnswer)
    : '*Chưa có câu trả lời đề xuất — nhấn **✍️ Câu trả lời khác** hoặc **✅ Duyệt** để nhập câu trả lời.*';

  const latestReview = Array.isArray(candidate.reviews) && candidate.reviews.length
    ? candidate.reviews[candidate.reviews.length - 1]
    : null;
  const reviewerName = latestReview?.reviewerName ? ` bởi ${latestReview.reviewerName}` : '';

  const footerText = candidate.status === 'APPROVED'
    ? `#${shortId} | Máy chủ ${candidate.guildId} | Đã duyệt${reviewerName}`
    : candidate.status === 'REJECTED'
      ? `#${shortId} | Máy chủ ${candidate.guildId} | Đã từ chối${reviewerName}`
      : `#${shortId} | Máy chủ ${candidate.guildId} | ${status.label}`;

  const embed = new EmbedBuilder()
    .setColor(status.color)
    .setTitle('📚 Kiến thức mới cần duyệt')
    .addFields(
      { name: 'Câu hỏi', value: clean(formattedQuestion, 1024) || '—', inline: false },
      { name: 'Trả lời', value: clean(formattedAnswer, 1024) || '—', inline: false },
      { name: 'Nguồn', value: candidateSource(candidate), inline: false },
    )
    .setFooter({ text: footerText });

  const final = ['APPROVED', 'REJECTED', 'PUBLISHING'].includes(candidate.status);
  if (final) {
    return { embeds: [embed], components: [], allowedMentions: { parse: [] } };
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`smartlearn:approve:${candidate.id}`)
      .setLabel('Duyệt')
      .setEmoji('✅')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`smartlearn:reject:${candidate.id}`)
      .setLabel('Từ chối')
      .setEmoji('❌')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`smartlearn:alternative:${candidate.id}`)
      .setLabel('Câu trả lời khác')
      .setEmoji('✍️')
      .setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

async function updateDeliveryMessages(client, candidate, clusters) {
  const payload = buildSmartLearnReviewPayload(candidate, clusters);
  for (const ref of safeJson(candidate.deliveryRefs, [])) {
    try {
      const guild = await client.guilds.fetch(candidate.guildId).catch(() => null);
      if (!guild) continue;
      if (ref.kind === 'dm') {
        const context = await reviewerContext({ client, user: { id: ref.userId } }, candidate);
        if (!context.allowed) {
          const channel = await client.channels.fetch(ref.channelId).catch(() => null);
          await channel?.messages?.delete(ref.messageId).catch(() => null);
          continue;
        }
      } else if (requiresPublicConfirmation(candidate) || !await botCanReadCandidate(guild, candidate, guild.roles.everyone)) {
        const channel = await client.channels.fetch(ref.channelId).catch(() => null);
        await channel?.messages?.delete(ref.messageId).catch(() => null);
        continue;
      }
      const channel = await client.channels.fetch(ref.channelId).catch(() => null);
      if (!channel?.isTextBased()) continue;
      const message = await channel.messages.fetch(ref.messageId).catch(() => null);
      if (message) await message.edit(payload);
    } catch (error) {
      logger.debug(`Không update được SmartLearn ref ${ref.messageId}: ${error.message}`);
    }
  }
}

async function deliverCandidate(client, guild, candidate, cfg, clusters) {
  const refs = [];
  const mode = ['channel', 'dm', 'both'].includes(cfg.smartLearnDeliveryMode) ? cfg.smartLearnDeliveryMode : 'channel';
  const payload = buildSmartLearnReviewPayload(candidate, clusters);
  const channelId = cfg.smartLearnReviewChannelId || cfg.smartEscalationChannelId || null;

  const privateSource = requiresPublicConfirmation(candidate) || !await botCanReadCandidate(guild, candidate, guild.roles.everyone);
  if (!privateSource && (mode === 'channel' || mode === 'both') && channelId) {
    const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
    if (channel?.isTextBased()) {
      const cluster = mergeClusters(clusters).find((item) => item.key === candidate.clusterKey);
      const roleIds = [...new Set([
        ...parseIds(cfg.smartLearnReviewerRoleIds),
        ...parseIds(cfg.smartLearnAdminRoleIds),
        ...parseIds(cluster?.staffRoleIds),
      ])];
      const mention = roleIds.map((id) => `<@&${id}>`).join(' ');
      const message = await channel.send({
        content: mention || undefined,
        ...payload,
        allowedMentions: { roles: roleIds },
      });
      refs.push({ kind: 'channel', channelId: channel.id, messageId: message.id });
    }
  }

  if (privateSource || mode === 'dm' || mode === 'both') {
    const cluster = mergeClusters(clusters).find((item) => item.key === candidate.clusterKey);
    const roleIds = [...new Set([
      ...parseIds(cfg.smartLearnReviewerRoleIds),
      ...parseIds(cfg.smartLearnAdminRoleIds),
      ...parseIds(cluster?.staffRoleIds),
      ...(cfg.staffRoleId ? [cfg.staffRoleId] : []),
    ])];
    if (roleIds.length) {
      await guild.members.fetch().catch(() => null);
      const reviewers = new Map();
      for (const roleId of roleIds) {
        const role = guild.roles.cache.get(roleId);
        for (const member of role?.members?.values?.() || []) {
          if (!member.user.bot) reviewers.set(member.id, member);
        }
      }
      const max = Math.min(25, Math.max(1, Number(cfg.smartLearnMaxDmReviewers) || 10));
      for (const member of [...reviewers.values()].slice(0, max)) {
        const context = await reviewerContext({ client, user: { id: member.id } }, candidate);
        if (!context.allowed) continue;
        const message = await member.send(payload).catch(() => null);
        if (message) refs.push({ kind: 'dm', channelId: message.channelId, messageId: message.id, userId: member.id });
      }
    }
  }

  if (refs.length) return saveSmartLearnDeliveryRefs(candidate.id, refs);
  return candidate;
}

export async function queueSmartLearnCandidate({ client, guild, config, clusters = [], payload }) {
  if (!config?.smartLearnEnabled || !guild) return null;
  const normalizedPayload = {
    ...payload,
    question: canonicalizeVietnameseQuestion(payload?.question) || payload?.question,
    proposedAnswer: payload?.proposedAnswer ? polishVietnameseAnswer(payload.proposedAnswer) : payload?.proposedAnswer,
  };
  const result = await createSmartLearnCandidate({ guildId: guild.id, ...normalizedPayload });
  if (!result || result.skipped || !result.candidate) return result;
  if (result.created) {
    result.candidate = await deliverCandidate(client, guild, result.candidate, config, clusters) || result.candidate;
  } else if (result.merged) {
    await updateDeliveryMessages(client, result.candidate, clusters);
  }
  return result;
}

async function reviewerContext(interaction, candidate) {
  const [configResponse, clusterRows, staff] = await Promise.all([loadConfig(), getClusters(), getStaff({ force: true })]);
  const cfg = configResponse?.data || configResponse || {};
  const clusters = mergeClusters(clusterRows);
  const guild = interaction.client.guilds.cache.get(candidate.guildId)
    || await interaction.client.guilds.fetch(candidate.guildId).catch(() => null);
  if (!guild) return { allowed: false, reason: 'Không tìm thấy guild', cfg, clusters };
  await guild.roles.fetch();
  const member = await guild.members.fetch({ user: interaction.user.id, force: true }).catch(() => null);
  if (!member) return { allowed: false, reason: 'Bạn không còn ở trong server', cfg, clusters, guild };
  const cluster = clusters.find((item) => item.key === candidate.clusterKey);
  const adminIds = parseIds(cfg.smartLearnAdminRoleIds);
  const reviewerIds = [...new Set([
    ...parseIds(cfg.smartLearnReviewerRoleIds),
    ...parseIds(cluster?.staffRoleIds),
    ...(cfg.staffRoleId ? [cfg.staffRoleId] : []),
  ])];
  const dbStaff = staff.find((item) => item.discordId === interaction.user.id);
  if (dbStaff?.role === 'VIEWER') return { allowed: false, reason: 'Tài khoản VIEWER không được duyệt kiến thức', cfg, clusters, guild, member };
  const isAdmin = member.permissions.has('Administrator')
    || adminIds.some((id) => member.roles.cache.has(id))
    || dbStaff?.role === 'ADMIN';
  const allowed = (isAdmin || reviewerIds.some((id) => member.roles.cache.has(id)) || (dbStaff && hasPermission(dbStaff, 'smartlearn.review')))
    && await botCanReadCandidate(guild, candidate, member);
  return { allowed, isAdmin, cfg, clusters, guild, member, reason: allowed ? null : 'Bạn cần quyền reviewer và quyền đọc tất cả kênh nguồn của candidate' };
}

function alternativeModal(candidateId, candidate, confirmPublic = false) {
  const modal = new ModalBuilder()
    .setCustomId(`${confirmPublic ? 'smartlearn_publication' : 'smartlearn_alternative'}:${candidateId}`)
    .setTitle(confirmPublic ? 'Xác nhận nội dung công khai' : 'Nhập / Sửa Câu Trả Lời');
  const formattedQuestion = canonicalizeVietnameseQuestion(candidate.question) || clean(candidate.proposedTitle || candidate.question, 180);
  const title = new TextInputBuilder()
    .setCustomId('title')
    .setLabel(confirmPublic ? 'Câu hỏi công khai (đã ẩn thông tin riêng)' : 'Câu hỏi chuẩn hóa')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(180)
    .setValue(clean(formattedQuestion, 180));
  const answer = new TextInputBuilder()
    .setCustomId('answer')
    .setLabel('Câu trả lời chính xác')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMinLength(3)
    .setMaxLength(4000)
    .setPlaceholder('VD: Ghi /claim rồi bấm vô claim mình thôi, hoặc vào claim menu');
  const currentAnswer = clean(candidate.proposedAnswer, 4000);
  if (currentAnswer) answer.setValue(currentAnswer);
  const keywords = new TextInputBuilder()
    .setCustomId('keywords')
    .setLabel('Từ khóa bổ sung (không bắt buộc)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(600)
    .setPlaceholder('claim, xóa claim, bảo vệ đất...');
  modal.addComponents(
    new ActionRowBuilder().addComponents(title),
    new ActionRowBuilder().addComponents(answer),
    new ActionRowBuilder().addComponents(keywords),
  );
  if (confirmPublic) {
    const confirmation = new TextInputBuilder()
      .setCustomId('confirmation')
      .setLabel('Đã ẩn thông tin riêng? Nhập CÔNG KHAI')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(30)
      .setValue('CÔNG KHAI');
    modal.addComponents(new ActionRowBuilder().addComponents(confirmation));
  }
  return modal;
}

async function processReview(interaction, candidate, context, data) {
  const result = await reviewSmartLearnCandidate(candidate.id, {
    expectedFingerprint: candidate.reviewFingerprint,
    fastTrack: true,
    ...data,
    reviewerId: interaction.user.id,
    reviewerName: interaction.user.displayName || interaction.user.username,
    isAdmin: context.isAdmin,
  });
  await updateDeliveryMessages(interaction.client, result.candidate, context.clusters);
  if (result.published && context.cfg.smartLearnNotifyUser !== false && result.candidate.sourceUserId) {
    const cluster = context.clusters.find((item) => item.key === result.candidate.clusterKey) || null;
    const target = await interaction.client.users.fetch(result.candidate.sourceUserId).catch(() => null);
    if (target) {
      const notice = new EmbedBuilder()
        .setColor(cluster ? clusterColor(cluster, 0x22c55e) : 0x22c55e)
        .setAuthor({ name: 'IS7MC SmartLearn' })
        .setTitle('✅ Câu hỏi của bạn đã có câu trả lời xác minh')
        .setDescription(clean(result.article.content, 3000))
        .addFields({ name: '🗺️ Phạm vi', value: clusterLabel(cluster), inline: true })
        .setFooter({ text: 'Câu trả lời đã được Staff kiểm duyệt' })
        .setTimestamp();
      await target.send({ embeds: [notice], allowedMentions: { parse: [] } }).catch(() => null);
    }
  }
  return result;
}

export async function handleSmartLearnButton(interaction) {
  const [, action, candidateId] = interaction.customId.split(':');
  const candidate = await getSmartLearnCandidate(candidateId);
  if (!candidate) return interaction.reply({ content: '❌ Mục này không còn tồn tại.', flags: MessageFlags.Ephemeral });
  const context = await reviewerContext(interaction, candidate);
  if (!context.allowed) return interaction.reply({ content: `❌ ${context.reason}`, flags: MessageFlags.Ephemeral });

  const msgFp = visibleReviewFingerprint(interaction.message);
  if (msgFp && candidate.reviewFingerprint && msgFp !== candidate.reviewFingerprint) {
    await updateDeliveryMessages(interaction.client, candidate, context.clusters);
    return interaction.reply({ content: 'Nội dung hoặc nguồn đã thay đổi. Hãy đọc bản vừa cập nhật và bấm duyệt lại.', flags: MessageFlags.Ephemeral });
  }

  const shortId = shortCandidateCode(candidate.id);

  // 1-Chạm Từ Chối nhanh gọn như SkyNet Bot (không bắt mở form nhập lý do rườm rà)
  if (action === 'reject') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await processReview(interaction, candidate, context, { action: 'REJECT', reason: 'Từ chối nhanh 1-chạm' });
      return interaction.editReply({ content: `❌ Đã từ chối mục **#${shortId}**.` });
    } catch (error) {
      return interaction.editReply({ content: `❌ ${error.message}` });
    }
  }

  if (action === 'alternative') {
    return showSnapshotModal(interaction, candidate, alternativeModal(candidate.id, candidate, requiresPublicConfirmation(candidate)));
  }

  if (action !== 'approve') {
    return interaction.reply({ content: '❌ Thao tác không hợp lệ.', flags: MessageFlags.Ephemeral });
  }

  // Nếu thẻ chưa có câu trả lời hoặc nguồn từ kênh riêng tư cần xác nhận -> mở ngay bảng nhập câu trả lời để xuất bản
  if (!clean(candidate.proposedAnswer) || requiresPublicConfirmation(candidate)) {
    return showSnapshotModal(interaction, candidate, alternativeModal(candidate.id, candidate, requiresPublicConfirmation(candidate)));
  }

  // 1-Chạm Duyệt & Xuất bản ngay như SkyNet Bot
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const result = await processReview(interaction, candidate, context, { action: 'APPROVE' });
    const message = result.published
      ? `✅ Đã duyệt mục **#${shortId}**!`
      : `🗳️ Đã ghi nhận phiếu duyệt cho mục **#${shortId}**.`;
    return interaction.editReply({ content: message });
  } catch (error) {
    return interaction.editReply({ content: `❌ ${error.message}` });
  }
}

export async function handleSmartLearnModal(interaction) {
  const [type, candidateId, snapshotId] = interaction.customId.split(':');
  const snapshot = reviewModalSnapshots.get(snapshotId);
  if (!snapshot || snapshot.userId !== interaction.user.id || snapshot.candidateId !== candidateId || snapshot.expiresAt <= Date.now()) {
    return interaction.reply({ content: 'Form đã hết hạn hoặc bot vừa khởi động lại. Hãy mở lại form từ thẻ duyệt mới nhất.', flags: MessageFlags.Ephemeral });
  }
  reviewModalSnapshots.delete(snapshotId);
  const candidate = await getSmartLearnCandidate(candidateId);
  if (!candidate) return interaction.reply({ content: '❌ Mục này không còn tồn tại.', flags: MessageFlags.Ephemeral });
  if (snapshot.fingerprint !== candidate.reviewFingerprint) {
    return interaction.reply({ content: 'Nội dung hoặc nguồn đã thay đổi. Hãy tải lại thẻ duyệt và mở form mới.', flags: MessageFlags.Ephemeral });
  }
  const context = await reviewerContext(interaction, candidate);
  if (!context.allowed) return interaction.reply({ content: `❌ ${context.reason}`, flags: MessageFlags.Ephemeral });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const shortId = shortCandidateCode(candidate.id);
  try {
    if (type === 'smartlearn_reject') {
      const reason = interaction.fields.getTextInputValue('reason');
      await processReview(interaction, candidate, context, { action: 'REJECT', reason });
      return interaction.editReply({ content: `❌ Đã từ chối mục **#${shortId}**.` });
    }
    if (type === 'smartlearn_alternative' || type === 'smartlearn_publication') {
      const publicationConfirmed = type === 'smartlearn_publication'
        && interaction.fields.getTextInputValue('confirmation').trim().toLocaleUpperCase('vi') === 'CÔNG KHAI';
      if (type === 'smartlearn_publication' && !publicationConfirmed) {
        return interaction.editReply({ content: '❌ Nhập CÔNG KHAI để xác nhận câu trả lời đã được ẩn thông tin riêng và có thể xuất bản.' });
      }
      const result = await processReview(interaction, candidate, context, {
        action: 'ALTERNATIVE',
        publicationConfirmed: type === 'smartlearn_publication' ? publicationConfirmed : true,
        title: interaction.fields.getTextInputValue('title'),
        answer: interaction.fields.getTextInputValue('answer'),
        keywords: interaction.fields.getTextInputValue('keywords') || '',
      });
      return interaction.editReply({
        content: result.published
          ? `✅ Đã lưu câu trả lời và duyệt xuất bản mục **#${shortId}**!`
          : `✍️ Đã lưu câu trả lời mới cho mục **#${shortId}**.`,
      });
    }
    return interaction.editReply({ content: '❌ Form không hợp lệ.' });
  } catch (error) {
    return interaction.editReply({ content: `❌ ${error.message}` });
  }
}
