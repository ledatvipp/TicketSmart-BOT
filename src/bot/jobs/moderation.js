import { EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { createHash } from 'node:crypto';
import { moderationRequest } from '../handlers/moderation-client.js';
import { resolveContext, assertManualPermission } from '../handlers/moderation-permissions.js';
import { exemptMember } from '../handlers/moderation-observer.js';
import { isSelectedModerationChannel, blockedDomain, contentHash } from '../../moderation/policy.js';
import { inspectDiscordInvites } from '../../moderation/invites.js';
import logger from '../utils/logger.js';
export { observeModerationMessage } from '../handlers/moderation-observer.js';
let timer; let initial; let running = false;

export function staffOnlyLog(channel, guild, cfg, me) {
  if (!channel || channel.id !== cfg.logChannelId || channel.type !== 0 || channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel) || !channel.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) return false;
  // Never publish evidence into a channel granted to arbitrary non-staff roles
  // or individual members. Administrator overrides are inherently privileged.
  return ![...channel.permissionOverwrites.cache.values()].some((o) => {
    if (o.id === guild.id || !o.allow.has(P.ViewChannel)) return false;
    const role = guild.roles.cache.get(o.id);
    return o.type === 1 || (o.id !== cfg.staffRoleId && !role?.permissions.has(P.Administrator) && !role?.permissions.has(P.ModerateMembers));
  });
}
async function sendLog(context, cfg, row, error, attempt = 1) {
  if (!cfg.logChannelId) return;
  const channel = await context.guild.channels.fetch(cfg.logChannelId, { force: true });
  if (!staffOnlyLog(channel, context.guild, { ...cfg, staffRoleId: context.staffRoleId }, context.me)) throw new Error('Kênh log phải chỉ cho staff xem và bot có đủ quyền');
  const marker = `${error ? 'Lỗi' : 'Hồ sơ'} ${row.id}`;
  if (attempt > 1) {
    const messages = await channel.messages.fetch({ limit: 100 });
    const found = messages.some(m => m.author?.id === context.me.id && !m.webhookId && (m.embeds || []).some(e => e.footer?.text === marker));
    return { delivered: found, outcome: found ? 'reconciled' : 'uncertain_no_resend' };
  }
  await channel.send({ nonce: createHash('sha256').update(marker).digest('hex').slice(0, 24), enforceNonce: true, embeds: [new EmbedBuilder().setColor(error ? 0xE74C3C : 0x5865F2).setTitle(error ? 'Kiểm duyệt cần hỗ trợ' : 'Nhật ký kiểm duyệt').setDescription(`Hồ sơ **${row.id}** · ${row.category}\nThành viên: <@${row.userId}>\nKênh: <#${row.channelId}>\n${String(error || row.reason || '').slice(0, 900)}`).setFooter({ text: marker }).setTimestamp()], allowedMentions: { parse: [] } });
  return { delivered: true };
}
export async function reconcileReminder(channel, botId, deliveryId) {
  const messages = await channel.messages.fetch({ limit: 100 });
  const marker = `moderation delivery ${deliveryId}`;
  return messages.some((m) => m.author?.id === botId && !m.webhookId && (m.embeds || []).some((e) => e.footer?.text === marker));
}
async function executeManual(context, action, row, cfg, staffRoleId) {
  if (action.attempt > 1 && ['kick', 'ban'].includes(action.action)) {
    try { await context.guild.members.fetch({ user: action.userId, force: true }); }
    catch (e) {
      if (e.code !== 10007) throw e;
      const actor = await context.guild.members.fetch({ user: action.actorId, force: true });
      const flag = action.action === 'kick' ? P.KickMembers : P.BanMembers;
      if (!actor.permissions.has(flag) || !context.me.permissions.has(flag) || !context.channel.permissionsFor(actor)?.has(P.ViewChannel)) throw new Error('Không còn quyền xác nhận thao tác trước đó');
      if (action.action === 'ban') await context.guild.bans.fetch(action.userId);
      return { delivered: true, outcome: 'completed' };
    }
    return { delivered: false, outcome: 'uncertain_no_resend' };
  }
  const { target } = await assertManualPermission(context, action, cfg, staffRoleId);
  const reason = `${row.reason} · ${row.actorId} · ${row.id}`.slice(0, 500);
  if (action.action === 'warn') return;
  if (action.action === 'mute') { if (new Date(action.timeoutUntil).getTime() > Date.now()) await target.disableCommunicationUntil(new Date(action.timeoutUntil), reason); return; }
  if (action.action === 'unmute') { await target.timeout(null, reason); return; }
  if (action.action === 'kick') { await target.kick(reason); return; }
  if (action.action === 'ban') { await context.guild.members.ban(action.userId, { reason, deleteMessageSeconds: 0 }); return; }
  if (action.action === 'unban') { try { await context.guild.bans.remove(action.userId, reason); } catch (e) { if (e.code !== 10026) throw e; } return; }
  if (['clear', 'deletemessage'].includes(action.action)) {
    for (const id of action.messageIds.slice(0, 100)) {
      let message; try { message = await context.channel.messages.fetch(id); } catch (e) { if (e.code === 10008) continue; throw e; }
      if (Date.now() - message.createdTimestamp > 86400_000 || (action.action === 'deletemessage' && message.author.id !== action.userId)) throw new Error('Tin nhắn không còn phù hợp bản xem trước trong 24 giờ');
      await message.delete();
    }
    return;
  }
  throw new Error('Thao tác thủ công không được hỗ trợ');
}
export async function executeModerationAction(client, action) {
  if (action.kind === 'moderation-log' && action.error && !action.caseId) {
    if (action.expiresAt && new Date(action.expiresAt) <= new Date()) return { delivered: false, outcome: 'expired' };
    const info = await moderationRequest('get', '/configuration/bot');
    if (info.guildId !== action.guildId || !info.config.enabled) return { delivered: false, outcome: 'disabled' };
    const context = await resolveContext(client, action); context.staffRoleId = info.staffRoleId;
    return sendLog(context, info.config, { id: action.deliveryId, category: 'provider-error', userId: action.userId, channelId: action.sourceChannelId }, action.error, action.attempt);
  }
  const info = await moderationRequest('get', `/cases/${encodeURIComponent(action.caseId)}/bot?channelId=${encodeURIComponent(action.channelId)}`);
  const row = info.case; const cfg = info.config;
  if (['DISMISSED', 'CANCELLED', 'FAILED'].includes(row.status) || (action.expiresAt && new Date(action.expiresAt).getTime() <= Date.now())) return { outcome: 'cancelled', delivered: false };
  const context = await resolveContext(client, action); context.staffRoleId = info.staffRoleId;
  if (context.guild.id !== row.guildId) throw new Error('Guild không khớp hồ sơ');
  if (action.kind === 'moderation-log') {
    if (row.origin !== 'MANUAL' && !cfg.enabled) return { delivered: false, outcome: 'disabled' };
    if (action.attempt > 1) {
      const messages = await context.channel.messages.fetch({ limit: 100 });
      const found = messages.some((m) => m.author?.id === client.user.id && !m.webhookId && (m.embeds || []).some((e) => e.footer?.text === `Hồ sơ ${row.id}`));
      return { delivered: found, outcome: found ? 'reconciled' : 'uncertain_no_resend' };
    }
    await sendLog(context, cfg, row); return { delivered: true };
  }
  if (action.kind === 'moderation-manual') {
    if (info.ticketChannel && ['clear', 'deletemessage'].includes(action.action)) throw new Error('Không dọn ticket');
    if (row.origin !== 'MANUAL' || row.actorId !== action.actorId || row.category !== action.action) throw new Error('Hồ sơ thủ công không khớp thao tác');
    return await executeManual(context, action, row, cfg, info.staffRoleId) || { delivered: true, outcome: 'completed' };
  }
  if (action.kind === 'moderation-warn-notice') {
    if (row.origin !== 'MANUAL' || row.category !== 'warn' || row.status !== 'COMPLETED' || row.actorId !== action.actorId) throw new Error('Thông báo cảnh cáo không khớp hồ sơ');
    const { target } = await assertManualPermission(context, action, cfg, info.staffRoleId);
    const dm = await target.createDM();
    if (action.attempt > 1) {
      const found = await reconcileReminder(dm, client.user.id, action.deliveryId);
      return { delivered: found, outcome: found ? 'reconciled' : 'uncertain_no_resend' };
    }
    await dm.send({ nonce: createHash('sha256').update(action.deliveryId).digest('hex').slice(0, 24), enforceNonce: true,
      embeds: [new EmbedBuilder().setColor(0xF1C40F).setTitle('Nhắc nhở từ staff').setDescription(`Server: ${context.guild.name}\n${row.reason}`.slice(0, 1800)).setFooter({ text: `moderation delivery ${action.deliveryId}` })], allowedMentions: { parse: [] } });
    return { delivered: true };
  }
  if (!cfg.enabled || info.ticketChannel || !isSelectedModerationChannel(context.channel, context.guild, cfg)) return { outcome: 'disabled_or_out_of_scope', delivered: false };
  const member = await context.guild.members.fetch({ user: action.userId, force: true });
  if (exemptMember(member, cfg, info.staffRoleId)) return { outcome: 'exempt', delivered: false };
  if (context.me.roles.highest.comparePositionTo(member.roles.highest) <= 0) throw new Error('Bot không thể thao tác thành viên có vai trò bằng hoặc cao hơn');
  const permissions = context.channel.permissionsFor(context.me);
  if (!permissions?.has([P.ViewChannel, P.ReadMessageHistory])) throw new Error('Bot không có quyền đọc kênh');
  if (action.kind === 'moderation-slowmode') {
    return { delivered: false, outcome: 'slowmode_disabled' };
  }
  if (action.kind === 'moderation-delete') {
    const canDeleteCategory = ['scam', 'advertisement'].includes(row.category)
      || (row.category === 'spam' && cfg.autoDeleteSpam && row.confidence >= 0.95)
      || (row.category === 'toxic' && cfg.autoDeleteToxic && row.confidence >= 0.95);
    if (row.status !== 'CONFIRMED' || !canDeleteCategory) return { outcome: 'no_longer_authorized', delivered: false };
    if (!permissions.has(P.ManageMessages)) throw new Error('Bot thiếu quyền xóa tin nhắn');
    for (const id of action.messageIds || []) {
      const proof = row.evidence.find((e) => e.messageId === id && e.channelId === context.channel.id);
      if (!proof) continue;
      let message; try { message = await context.channel.messages.fetch(id); } catch (e) { if (e.code === 10008) continue; throw e; }
      if (message.author?.id !== action.userId || message.webhookId || contentHash(message.content) !== proof.contentHash) continue;
      if (row.category === 'scam' && !blockedDomain(message.content, cfg.blockedDomains)) continue;
      if (row.category === 'advertisement' && (await inspectDiscordInvites(message.content, cfg, row.guildId))?.status !== 'blocked') continue;
      await message.delete();
    }
    return { delivered: true };
  }
  if (action.kind === 'moderation-remind') {
    if (!cfg.remindersEnabled || !permissions.has([P.SendMessages, P.EmbedLinks])) return { delivered: false, outcome: 'reminder_unavailable' };
    if (action.attempt > 1) {
      const found = await reconcileReminder(context.channel, client.user.id, action.deliveryId);
      // Missing from a bounded history is ambiguous: do not resend or grant
      // escalation credit when Discord may already have accepted the send.
      return { delivered: found, outcome: found ? 'reconciled' : 'uncertain_no_resend' };
    }
    const reminderDesc = row.category === 'spam'
      ? 'Bạn gửi nhiều tin tương tự liên tiếp. Hãy gộp nội dung và chờ một chút nhé.'
      : row.category === 'rmt'
        ? 'Vui lòng không trao đổi tài khoản hoặc vật phẩm bằng tiền thật trong kênh này nhé.'
        : ['scam', 'advertisement'].includes(row.category)
          ? 'Đường dẫn hoặc invite này chưa được phép chia sẻ. Bạn hãy kiểm tra nguồn hoặc hỏi staff nhé.'
          : row.category === 'toxic'
            ? '🛡️ **Nhắc nhở văn minh kênh chat:** Hệ thống ghi nhận ngôn từ công kích hoặc chưa chuẩn mực. Vui lòng giữ thái độ lịch sự, tôn trọng mọi người trong cộng đồng nhé.'
            : row.category === 'drama'
              ? '⚖️ **Kiểm soát tranh luận (Anti-War):** Hệ thống nhận thấy cuộc trò chuyện đang căng thẳng. Đề nghị các thành viên hạ nhiệt, ngừng công kích cá nhân để giữ hòa khí chung nhé.'
              : 'Mọi người giữ bình tĩnh và trao đổi lịch sự nhé. Staff sẽ xem thêm nếu cần.';
    await context.channel.send({ nonce: createHash('sha256').update(action.deliveryId).digest('hex').slice(0, 24), enforceNonce: true, content: `<@${action.userId}>`, embeds: [new EmbedBuilder().setColor(row.category === 'drama' || row.category === 'toxic' ? 0xE67E22 : 0xF1C40F).setDescription(reminderDesc).setFooter({ text: `moderation delivery ${action.deliveryId}` })], allowedMentions: { parse: [], users: [action.userId] } });
    return { delivered: true };
  }
  if (action.kind === 'moderation-timeout') {
    if (!cfg.autoTimeoutSpam || !info.timeoutAuthorized || row.category !== 'spam' || row.status !== 'CONFIRMED' || row.confidence < 0.95 || !context.me.permissions.has(P.ModerateMembers) || !member.moderatable) throw new Error('Không còn đủ điều kiện timeout tự động');
    const until = new Date(action.timeoutUntil);
    if (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now() || until.getTime() - new Date(row.createdAt).getTime() > 300_000) return { delivered: false, outcome: 'expired_timeout' };
    if ((member.communicationDisabledUntilTimestamp || 0) < until.getTime()) await member.disableCommunicationUntil(until, `Spam lặp lại · ${row.id}`);
    return { delivered: true };
  }
  throw new Error('Loại kiểm duyệt không được hỗ trợ');
}
async function tick(client) {
  if (running) return; running = true;
  try {
    const states = await moderationRequest('get', '/slowmode/bot');
    for (const state of states) {
      if (!state.restore) continue;
      try {
        const guild = await client.guilds.fetch(state.guildId);
        let channel; try { channel = await guild.channels.fetch(state.channelId, { force: true }); } catch (e) { if (e.code !== 10003) throw e; }
        if (channel && channel.rateLimitPerUser === state.appliedDelay) await channel.setRateLimitPerUser(state.originalDelay, 'Khôi phục slowmode do bot tạm đặt');
        await moderationRequest('delete', `/slowmode/${state.id}/bot`);
      } catch (e) { logger.warn('[Moderation] Khôi phục slowmode lỗi:', e.message); }
    }
    const data = await moderationRequest('post', '/run', {});
    for (const action of data.actions || []) {
      try { const result = await executeModerationAction(client, action); await moderationRequest('post', `/deliveries/${action.deliveryId}/ack`, { success: true, attempt: action.attempt, ...result }); }
      catch (error) {
        logger.warn('[Moderation] Delivery lỗi:', error.message);
        try { await moderationRequest('post', `/deliveries/${action.deliveryId}/ack`, { success: false, attempt: action.attempt, error: error.message }); } catch (e) { logger.warn('[Moderation] ACK lỗi:', e.message); }
        try { const info = await moderationRequest('get', `/cases/${action.caseId}/bot`); const ctx = await resolveContext(client, action); ctx.staffRoleId = info.staffRoleId; await sendLog(ctx, info.config, info.case, error.message, action.attempt); } catch (e) { logger.warn('[Moderation] Staff log lỗi:', e.message); }
      }
    }
  } catch (error) { logger.warn('[Moderation] Worker lỗi:', error.message); }
  finally { running = false; }
}
export function runModerationTickNow(client) { return tick(client); }
export function startModerationScheduler(client, intervalMs = 10_000) { stopModerationScheduler(); timer = setInterval(() => void tick(client), Math.max(5000, intervalMs)); initial = setTimeout(() => void tick(client), 3000); }
export function stopModerationScheduler() { clearInterval(timer); clearTimeout(initial); timer = null; initial = null; }

