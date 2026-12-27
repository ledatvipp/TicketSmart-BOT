// ========================
// Event: voiceStateUpdate
// 1. Tự động điểm danh tức thì khi thành viên vào đúng kênh Voice cuộc họp trong giờ điểm danh
// 2. Đồng bộ quân số phòng Voice để Thư ký AI tự kết thúc nếu phòng trống quá 3 phút
// ========================

import { Events } from 'discord.js';
import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import { buildStage2Presentation } from '../ui/meeting-presentation.js';
import { handleVoiceStateForRecorder } from '../services/meetingVoiceRecorder.js';
import { handleTempVoiceStateUpdate } from '../services/tempVoiceService.js';

export const name = Events.VoiceStateUpdate;
export const once = false;

const ACTIVE_MEETINGS_CACHE_TTL_MS = 5_000;
const EARLY_CHECKIN_BUFFER_MS = 5 * 60 * 1000; // Cho phép vào phòng sớm trước giờ G 5 phút cũng được điểm danh ngay
const EMBED_EDIT_DEBOUNCE_MS = 1_500;          // Gộp nhiều người vào cùng lúc thành 1 lần edit Embed chống rate-limit

let cachedMeetings = [];
let cachedAt = 0;
const pendingEmbedRefreshTimers = new Map();

export function invalidateVoiceMeetingsCache() {
  cachedAt = 0;
}

async function getActiveMeetingsCached() {
  const now = Date.now();
  if (now - cachedAt < ACTIVE_MEETINGS_CACHE_TTL_MS) {
    return cachedMeetings;
  }
  const resp = await apiClient.get('/api/meetings?limit=50').catch(() => null);
  const items = Array.isArray(resp?.data?.data) ? resp.data.data : [];
  cachedMeetings = items.filter((m) => m.status !== 'COMPLETED' && m.status !== 'CANCELLED');
  cachedAt = now;
  return cachedMeetings;
}

function scheduleCheckinEmbedRefresh(client, meetingId) {
  if (!client || !meetingId) return;
  if (pendingEmbedRefreshTimers.has(meetingId)) return;

  const timer = setTimeout(async () => {
    pendingEmbedRefreshTimers.delete(meetingId);
    try {
      const detailResp = await apiClient.get(`/api/meetings/${meetingId}`).catch(() => null);
      const meeting = detailResp?.data?.data;
      if (!meeting?.checkinMessageId || !meeting?.announcementChannelId) return;

      const channel = await client.channels.fetch(meeting.announcementChannelId).catch(() => null);
      if (!channel?.messages?.fetch) return;

      const msg = await channel.messages.fetch(meeting.checkinMessageId).catch(() => null);
      if (!msg?.editable) return;

      const presentation = buildStage2Presentation(meeting, {
        checkinClosed: Boolean(meeting.penaltiesFinalized),
      });
      await msg.edit({
        embeds: presentation.embeds,
        components: presentation.components,
      }).catch(() => {});
    } catch (err) {
      logger.warn(`[VoiceAutoCheckin] Không thể làm mới Embed điểm danh cuộc họp ${meetingId}:`, err.message);
    }
  }, EMBED_EDIT_DEBOUNCE_MS);

  timer.unref?.();
  pendingEmbedRefreshTimers.set(meetingId, timer);
}

export async function execute(oldState, newState) {
  // 0. Xử lý TempVoice (Join-to-Create, phòng chờ và tự xóa phòng trống khi user rời!)
  handleTempVoiceStateUpdate(oldState, newState).catch((err) => {
    logger.warn(`[TempVoice] Lỗi xử lý voiceStateUpdate: ${err.message}`);
  });

  // 1. Luôn thông báo cho bộ ghi âm Thư ký AI để kiểm tra phòng trống 3 phút
  handleVoiceStateForRecorder(oldState, newState);

  // 2. Tự động điểm danh khi thành viên thật bước vào một kênh Voice
  const joinedChannelId = newState?.channelId;
  if (!joinedChannelId || joinedChannelId === oldState?.channelId) return;

  const member = newState.member;
  const user = member?.user;
  if (!user || user.bot) return;

  const meetings = await getActiveMeetingsCached();
  if (!meetings.length) return;

  const nowMs = Date.now();
  const client = newState.client || oldState?.client;

  for (const meeting of meetings) {
    if (!meeting.voiceChannelId || meeting.voiceChannelId !== joinedChannelId) continue;
    if (meeting.penaltiesFinalized) continue;

    const scheduledMs = new Date(meeting.scheduledAt).getTime();
    const deadlineMs = meeting.attendanceDeadline
      ? new Date(meeting.attendanceDeadline).getTime()
      : scheduledMs + 5 * 60 * 1000;

    // Trong khung điểm danh: từ (Giờ G - 5 phút) đến trước hạn khóa sổ (G + 5 phút)
    if (nowMs < scheduledMs - EARLY_CHECKIN_BUFFER_MS || nowMs >= deadlineMs) {
      continue;
    }

    const discordName = member.displayName || user.globalName || user.username || user.id;
    const discordAvatar = user.displayAvatarURL?.() || null;

    const resp = await apiClient.post('/api/meetings/bot/checkin', {
      meetingId: meeting.id,
      discordId: user.id,
      discordName,
      discordAvatar,
      onlyRequired: true,
    }).catch((err) => {
      logger.warn(`[VoiceAutoCheckin] Lỗi auto-checkin cho ${user.id} ở cuộc họp ${meeting.id}:`, err.message);
      return null;
    });

    if (resp?.data?.success && !resp.data.skipped && !resp.data.alreadyAttended) {
      logger.info(`[VoiceAutoCheckin] Đã tự động điểm danh cho ${discordName} (${user.id}) khi vào Voice cuộc họp "${meeting.title}".`);
      scheduleCheckinEmbedRefresh(client, meeting.id);
    }
  }
}
