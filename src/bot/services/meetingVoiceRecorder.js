// ========================
// Meeting Voice Recorder & AI Secretary Service
// Tự động vào kênh Voice, tách luồng âm thanh từng thành viên, chép lời tiếng Việt (STT),
// tự động rời phòng nếu trống người 3 phút, và xuất Biên Bản AI + file .txt lời thoại
// ========================

import { AttachmentBuilder } from 'discord.js';
import apiClient, { loadConfig } from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  decodeOpusPacketsToSpeechWav,
  MAX_UTTERANCE_DURATION_MS,
} from './voiceAudioCodec.js';
import {
  transcribeMeetingAudioWav,
  extractActionItemMentions,
} from '../../intelligence/meetingVoiceAiService.js';
import {
  buildMeetingMinutesPresentation,
  buildStage2Presentation,
  buildCancelledMeetingPresentation,
} from '../ui/meeting-presentation.js';

export const EMPTY_ROOM_TIMEOUT_MS = 3 * 60 * 1000; // Tự động kết thúc nếu phòng trống liên tục 3 phút
const SILENCE_SPLIT_DURATION_MS = 1100;             // Ngắt câu sau 1.1s ngừng nói
const MAX_STT_CONCURRENCY = 2;                      // Tối đa 2 request STT chạy song song mỗi phòng
const LIVE_EMBED_DEBOUNCE_MS = 15_000;              // Gom cập nhật bộ đếm lượt nói trên Embed mỗi 15s chống rate-limit
const REMOTE_CONTROL_POLL_MS = 5_000;               // Đồng bộ lệnh kết thúc / hủy từ Web Dashboard mỗi 5s (chỉ bật khi đang thu âm)

const activeSessionsByMeetingId = new Map();
const activeSessionByGuildId = new Map();
const finalizingMeetings = new Map();
let remoteControlTimer = null;

let voiceLibCache = null;
let sodiumReadyDone = false;

async function ensureVoiceDependencies() {
  if (!sodiumReadyDone) {
    try {
      const sodiumMod = await import('libsodium-wrappers');
      const sodium = sodiumMod.default || sodiumMod;
      if (sodium?.ready) await sodium.ready;
      sodiumReadyDone = true;
    } catch (err) {
      logger.warn('[VoiceRecorder] Không thể khởi tạo libsodium-wrappers:', err.message);
    }
  }
  if (!voiceLibCache) {
    voiceLibCache = await import('@discordjs/voice');
  }
  return voiceLibCache;
}

/**
 * Tạo hàng đợi bất đồng bộ giới hạn đồng thời (Bounded Async Queue)
 */
function createBoundedQueue(concurrency = MAX_STT_CONCURRENCY) {
  let running = 0;
  const queue = [];
  const idleWaiters = [];

  function checkIdle() {
    if (running === 0 && queue.length === 0) {
      while (idleWaiters.length > 0) {
        const resolve = idleWaiters.shift();
        resolve();
      }
    }
  }

  function pump() {
    while (running < concurrency && queue.length > 0) {
      const job = queue.shift();
      running += 1;
      Promise.resolve()
        .then(job)
        .catch((err) => logger.warn('[VoiceRecorder] Lỗi tác vụ STT:', err.message))
        .finally(() => {
          running -= 1;
          pump();
          checkIdle();
        });
    }
  }

  return {
    push(job) {
      queue.push(job);
      pump();
    },
    waitForIdle(timeoutMs = 20_000) {
      if (running === 0 && queue.length === 0) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
        idleWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    get pendingCount() {
      return running + queue.length;
    },
  };
}

/**
 * Đếm số thành viên thật (không tính bot) hiện đang ở trong kênh Voice
 */
export function countHumansInVoiceChannel(voiceChannel) {
  if (!voiceChannel?.members) return 0;
  let count = 0;
  for (const member of voiceChannel.members.values()) {
    if (!member.user?.bot) count += 1;
  }
  return count;
}

/**
 * Kiểm tra quân số phòng Voice để bật/hủy bộ đếm 3 phút tự động rời phòng
 */
export function evaluateSessionOccupancy(session, options = {}) {
  if (!session || session.stopping) return;
  const timeoutMs = Number(options.emptyTimeoutMs) || EMPTY_ROOM_TIMEOUT_MS;

  const guild = session.client?.guilds?.cache?.get(session.guildId);
  const channel = guild?.channels?.cache?.get(session.voiceChannelId) || session.voiceChannel;
  const humans = countHumansInVoiceChannel(channel);

  if (humans === 0) {
    if (!session.emptyRoomTimer) {
      logger.info(`[VoiceRecorder] Phòng họp "${session.meetingTitle}" hiện không có người. Sẽ tự động kết thúc sau ${Math.round(timeoutMs / 1000)}s nếu vẫn trống.`);
      session.emptyRoomTimer = setTimeout(() => {
        session.emptyRoomTimer = null;
        if (!session.stopping) {
          stopAndFinalizeMeetingRecording(session.client, session.meetingId, {
            endedReason: 'Tự động kết thúc do phòng trống quá 3 phút',
          }).catch((err) => {
            logger.error(`[VoiceRecorder] Lỗi tự động kết thúc cuộc họp ${session.meetingId}:`, err.message);
          });
        }
      }, timeoutMs);
      session.emptyRoomTimer.unref?.();
    }
  } else if (session.emptyRoomTimer) {
    clearTimeout(session.emptyRoomTimer);
    session.emptyRoomTimer = null;
    logger.info(`[VoiceRecorder] Có thành viên vào lại phòng "${session.meetingTitle}" (${humans} người) — đã hủy hẹn giờ tự tắt.`);
  }
}

async function resolveSpeakerName(guild, client, userId) {
  const cachedMember = guild?.members?.cache?.get(userId);
  if (cachedMember) {
    return cachedMember.displayName || cachedMember.user?.globalName || cachedMember.user?.username || userId;
  }
  if (guild?.members?.fetch) {
    const fetchedMember = await guild.members.fetch(userId).catch(() => null);
    if (fetchedMember) {
      return fetchedMember.displayName || fetchedMember.user?.globalName || fetchedMember.user?.username || userId;
    }
  }
  if (client?.users?.fetch) {
    const user = await client.users.fetch(userId).catch(() => null);
    if (user) return user.globalName || user.username || userId;
  }
  return userId;
}

/**
 * Đăng ký lắng nghe từng lượt phát biểu của các thành viên trong phòng
 */
function attachReceiverListeners(session, EndBehaviorType) {
  const { connection, guild, client } = session;
  const receiver = connection.receiver;

  receiver.speaking.on('start', (userId) => {
    if (session.stopping) return;
    if (!userId || userId === client.user?.id) return;

    const cachedMember = guild?.members?.cache?.get(userId);
    if (cachedMember?.user?.bot) return;
    if (session.activeStreams.has(userId)) return;

    let opusStream;
    try {
      opusStream = receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: SILENCE_SPLIT_DURATION_MS,
        },
      });
    } catch (err) {
      logger.warn(`[VoiceRecorder] Không thể subscribe luồng âm thanh của ${userId}:`, err.message);
      return;
    }

    const startedAt = new Date();
    const packets = [];
    let finalized = false;

    const maxSliceTimer = setTimeout(() => {
      try { opusStream.destroy(); } catch {}
    }, MAX_UTTERANCE_DURATION_MS);
    maxSliceTimer.unref?.();

    const finishUtterance = () => {
      if (finalized) return;
      finalized = true;
      clearTimeout(maxSliceTimer);
      session.activeStreams.delete(userId);

      if (packets.length < 15) {
        packets.length = 0;
        return;
      }

      const endedAt = new Date();
      const capturedPackets = packets.slice();
      packets.length = 0;

      session.sttQueue.push(async () => {
        const decoded = await decodeOpusPacketsToSpeechWav(capturedPackets);
        capturedPackets.length = 0;
        if (!decoded?.wavBuffer) return;

        const speakerName = await resolveSpeakerName(guild, client, userId);
        const cfgResp = await loadConfig().catch(() => null);
        const config = cfgResp?.data || cfgResp || {};

        const stt = await transcribeMeetingAudioWav(decoded.wavBuffer, {
          speakerName,
          meetingTitle: session.meetingTitle,
          config,
        });

        if (!stt.text) return;

        await apiClient.post('/api/meetings/bot/transcript-segment', {
          meetingId: session.meetingId,
          discordId: userId,
          discordName: speakerName,
          content: stt.text,
          startedAt: startedAt.toISOString(),
          endedAt: endedAt.toISOString(),
          durationMs: decoded.durationMs,
          provider: stt.provider ? `${stt.provider}:${stt.model || ''}`.slice(0, 64) : null,
        });

        session.segmentsRecorded += 1;
        session.lastSpeakerName = speakerName;
        scheduleLiveCounterEmbedUpdate(session);
      });
    };

    session.activeStreams.set(userId, { stream: opusStream, flush: finishUtterance });

    opusStream.on('data', (chunk) => {
      if (chunk && chunk.length > 0) {
        packets.push(Buffer.from(chunk));
      }
    });
    opusStream.once('end', finishUtterance);
    opusStream.once('close', finishUtterance);
    opusStream.once('error', () => finishUtterance());
  });
}

/**
 * Cập nhật bộ đếm lượt phát biểu trực tiếp trên Embed Giai đoạn 2 (có debounce 15s)
 */
function scheduleLiveCounterEmbedUpdate(session) {
  if (!session || session.stopping || session.liveEmbedTimer) return;
  const channelId = session.announcementChannelId;
  const messageId = session.checkinMessageId;
  if (!channelId || !messageId || !session.client?.channels?.fetch) return;

  session.liveEmbedTimer = setTimeout(async () => {
    session.liveEmbedTimer = null;
    if (session.stopping) return;
    try {
      const detailResp = await apiClient.get(`/api/meetings/${session.meetingId}`).catch(() => null);
      const meeting = detailResp?.data?.data;
      if (!meeting || meeting.status === 'COMPLETED' || meeting.status === 'CANCELLED') return;

      const targetChannelId = meeting.announcementChannelId || session.announcementChannelId;
      const targetMessageId = meeting.checkinMessageId || session.checkinMessageId;
      if (!targetChannelId || !targetMessageId) return;

      const channel = await session.client.channels.fetch(targetChannelId).catch(() => null);
      if (!channel?.messages?.fetch) return;
      const msg = await channel.messages.fetch(targetMessageId).catch(() => null);
      if (!msg?.editable) return;

      const presentation = buildStage2Presentation(meeting, {
        checkinClosed: Boolean(meeting.penaltiesFinalized),
        segmentsCount: Math.max(session.segmentsRecorded, meeting.transcriptSegments?.length || 0),
        lastSpeakerName: session.lastSpeakerName || '',
      });
      await msg.edit({
        embeds: presentation.embeds,
        components: presentation.components,
      }).catch(() => {});
    } catch (err) {
      logger.warn(`[VoiceRecorder] Không thể cập nhật bộ đếm trực tiếp cuộc họp ${session.meetingId}:`, err.message);
    }
  }, LIVE_EMBED_DEBOUNCE_MS);
  session.liveEmbedTimer.unref?.();
}

function stopRemoteControlWatcherIfIdle() {
  if (activeSessionsByMeetingId.size === 0 && remoteControlTimer) {
    clearInterval(remoteControlTimer);
    remoteControlTimer = null;
  }
}

function ensureRemoteControlWatcher() {
  if (remoteControlTimer || activeSessionsByMeetingId.size === 0) return;
  remoteControlTimer = setInterval(async () => {
    if (activeSessionsByMeetingId.size === 0) {
      stopRemoteControlWatcherIfIdle();
      return;
    }
    for (const session of [...activeSessionsByMeetingId.values()]) {
      if (!session || session.stopping || finalizingMeetings.has(session.meetingId)) continue;
      try {
        const resp = await apiClient.get(`/api/meetings/${session.meetingId}`).catch(() => null);
        const remoteMeeting = resp?.data?.data;
        if (!remoteMeeting) continue;

        if (remoteMeeting.status === 'CANCELLED') {
          await abortMeetingRecording(session.client, session.meetingId, {
            reason: 'Cuộc họp đã bị hủy từ Web Dashboard',
          });
        } else if (remoteMeeting.recordingStatus === 'STOP_REQUESTED' || remoteMeeting.status === 'COMPLETED') {
          await stopAndFinalizeMeetingRecording(session.client, session.meetingId, {
            endedReason: 'Kết thúc từ Web Dashboard',
          });
        }
      } catch (err) {
        logger.warn(`[VoiceRecorder] Lỗi kiểm tra tín hiệu điều khiển cuộc họp ${session.meetingId}:`, err.message);
      }
    }
  }, REMOTE_CONTROL_POLL_MS);
  remoteControlTimer.unref?.();
}

/**
 * Bắt đầu phiên Thư ký AI vào kênh Voice của cuộc họp
 */
export async function startMeetingRecording(client, meeting) {
  if (!client || !meeting?.id || !meeting?.voiceChannelId) return null;
  if (meeting.recordVoice === false) return null;

  const existing = activeSessionsByMeetingId.get(meeting.id);
  if (existing && !existing.stopping) {
    return existing;
  }

  let voiceChannel = null;
  try {
    voiceChannel = await client.channels.fetch(meeting.voiceChannelId).catch(() => null);
  } catch {
    voiceChannel = null;
  }

  if (!voiceChannel || !voiceChannel.guild || !voiceChannel.isVoiceBased?.()) {
    logger.warn(`[VoiceRecorder] Không tìm thấy kênh Voice hợp lệ (${meeting.voiceChannelId}) cho cuộc họp "${meeting.title}".`);
    return null;
  }

  const guild = voiceChannel.guild;

  // Nếu Guild đang có phiên ghi âm của cuộc họp cũ bị treo, dọn dẹp nhẹ nhàng trước khi vào phòng mới
  const prevGuildSession = activeSessionByGuildId.get(guild.id);
  if (prevGuildSession && prevGuildSession.meetingId !== meeting.id) {
    await cleanupSessionOnly(prevGuildSession);
  }

  try {
    const {
      joinVoiceChannel,
      VoiceConnectionStatus,
      entersState,
      EndBehaviorType,
    } = await ensureVoiceDependencies();

    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, // Bắt buộc selfDeaf = false để Discord gửi gói RTP âm thanh cho Bot!
      selfMute: true,  // Tắt mic của Bot để không phát tiếng động lạ trong phòng họp
    });

    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);

    const session = {
      meetingId: meeting.id,
      meetingTitle: meeting.title || 'Cuộc họp nội bộ',
      guildId: guild.id,
      voiceChannelId: voiceChannel.id,
      announcementChannelId: meeting.announcementChannelId || null,
      checkinMessageId: meeting.checkinMessageId || null,
      client,
      guild,
      voiceChannel,
      connection,
      activeStreams: new Map(),
      sttQueue: createBoundedQueue(MAX_STT_CONCURRENCY),
      emptyRoomTimer: null,
      liveEmbedTimer: null,
      stopping: false,
      segmentsRecorded: 0,
      lastSpeakerName: '',
      startedAt: new Date(),
    };

    // Tự phục hồi nếu kết nối UDP/WebSocket bị chập chờn tạm thời
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      if (session.stopping) return;
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        // Bị kick khỏi phòng Voice thủ công -> Kết thúc phiên và xuất biên bản luôn
        if (!session.stopping) {
          logger.warn(`[VoiceRecorder] Bot bị ngắt kết nối khỏi phòng Voice "${session.meetingTitle}" — tiến hành chốt biên bản.`);
          stopAndFinalizeMeetingRecording(client, session.meetingId, {
            endedReason: 'Bot rời phòng thoại',
          }).catch(() => {});
        }
      }
    });

    attachReceiverListeners(session, EndBehaviorType);

    activeSessionsByMeetingId.set(meeting.id, session);
    activeSessionByGuildId.set(guild.id, session);
    ensureRemoteControlWatcher();

    await apiClient.post('/api/meetings/bot/recording-state', {
      meetingId: meeting.id,
      recordingStatus: 'RECORDING',
      startedAt: session.startedAt.toISOString(),
    }).catch((err) => {
      logger.warn(`[VoiceRecorder] Không thể lưu trạng thái RECORDING cho ${meeting.id}:`, err.message);
    });

    logger.success(`[VoiceRecorder] Thư ký AI đã vào kênh Voice "${voiceChannel.name}" cho cuộc họp "${meeting.title}"!`);

    // Kiểm tra ngay xem phòng có trống người không để kích hoạt bộ đếm 3 phút
    evaluateSessionOccupancy(session);

    return session;
  } catch (error) {
    logger.error(`[VoiceRecorder] Không thể kết nối Voice cho cuộc họp "${meeting.title}":`, error.message);
    return null;
  }
}

async function cleanupSessionOnly(session, { flushPendingStt = true } = {}) {
  if (!session || session.stopping) return;
  session.stopping = true;

  if (session.emptyRoomTimer) {
    clearTimeout(session.emptyRoomTimer);
    session.emptyRoomTimer = null;
  }
  if (session.liveEmbedTimer) {
    clearTimeout(session.liveEmbedTimer);
    session.liveEmbedTimer = null;
  }

  for (const entry of session.activeStreams.values()) {
    try { entry.stream.destroy(); } catch {}
    if (flushPendingStt) {
      try { entry.flush(); } catch {}
    }
  }
  session.activeStreams.clear();

  if (flushPendingStt) {
    await session.sttQueue.waitForIdle(18_000);
  }

  try {
    session.connection?.destroy();
  } catch {}

  activeSessionsByMeetingId.delete(session.meetingId);
  if (activeSessionByGuildId.get(session.guildId)?.meetingId === session.meetingId) {
    activeSessionByGuildId.delete(session.guildId);
  }
  stopRemoteControlWatcherIfIdle();
}

/**
 * Hủy phiên thu âm khẩn cấp khi cuộc họp bị hủy (không xuất biên bản AI) & gỡ nút Embed Discord
 */
export async function abortMeetingRecording(client, meetingId, options = {}) {
  if (!meetingId) return false;
  const session = activeSessionsByMeetingId.get(meetingId) || null;
  if (session) {
    await cleanupSessionOnly(session, { flushPendingStt: false });
  }

  try {
    const resp = await apiClient.get(`/api/meetings/${meetingId}`).catch(() => null);
    const meeting = resp?.data?.data;
    const channelId = meeting?.announcementChannelId || session?.announcementChannelId || null;
    if (meeting && channelId && client?.channels?.fetch) {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (channel?.messages?.fetch) {
        const presentation = buildCancelledMeetingPresentation(meeting, {
          reason: options.reason || '',
          cancelledBy: options.cancelledBy || '',
        });
        const msgIds = [...new Set([meeting.checkinMessageId, meeting.remindMessageId, session?.checkinMessageId].filter(Boolean))];
        for (const msgId of msgIds) {
          const msg = await channel.messages.fetch(msgId).catch(() => null);
          if (msg?.editable) {
            await msg.edit({
              embeds: presentation.embeds,
              components: [],
            }).catch(() => {});
          }
        }
      }
    }
  } catch (err) {
    logger.warn(`[VoiceRecorder] Không thể cập nhật Embed hủy cho cuộc họp ${meetingId}:`, err.message);
  }

  return true;
}

/**
 * Dừng thu âm, rời kênh Voice, tổng hợp Biên Bản AI và đăng kèm file .txt lên kênh thông báo
 */
export async function stopAndFinalizeMeetingRecording(client, meetingId, options = {}) {
  if (!meetingId) return null;
  if (finalizingMeetings.has(meetingId)) {
    return finalizingMeetings.get(meetingId);
  }

  const task = (async () => {
    const session = activeSessionsByMeetingId.get(meetingId) || null;
    if (session) {
      await cleanupSessionOnly(session);
    }

    await apiClient.post('/api/meetings/bot/recording-state', {
      meetingId,
      recordingStatus: 'PROCESSING',
      endedAt: new Date().toISOString(),
    }).catch(() => {});

    const completeResp = await apiClient.post('/api/meetings/bot/complete-session', {
      meetingId,
    });

    const result = completeResp?.data?.data;
    const completedMeeting = result?.meeting;
    if (!completedMeeting) return null;

    const targetChannelId = completedMeeting.announcementChannelId
      || session?.announcementChannelId
      || options.fallbackChannelId
      || null;

    let summaryMessageId = null;

    if (client?.channels?.fetch && targetChannelId) {
      try {
        const channel = await client.channels.fetch(targetChannelId).catch(() => null);
        if (channel?.send) {
          const presentation = buildMeetingMinutesPresentation(completedMeeting, {
            aiSummary: result.aiSummary,
            segmentsCount: result.segmentsCount || 0,
            endedReason: options.endedReason || '',
          });

          const fileSlug = String(completedMeeting.id).slice(-8);
          const transcriptBuffer = Buffer.from(result.transcriptDocument || '', 'utf8');
          const attachment = new AttachmentBuilder(transcriptBuffer, {
            name: `bien-ban-loi-thoai-${fileSlug}.txt`,
          });

          const participantIds = (completedMeeting.attendees || []).map((a) => a.discordId).filter(Boolean);
          const actionMentions = extractActionItemMentions(result.aiSummary || '', participantIds);
          const mentionLine = actionMentions.length > 0
            ? `\n📌 **Phân công công việc cần lưu ý:** ${actionMentions.join(', ')}`
            : '';

          const sent = await channel.send({
            content: `📑 **Cuộc họp "${completedMeeting.title}" đã kết thúc!** Dưới đây là Biên bản tổng hợp từ Thư ký AI và tệp lời thoại chi tiết:${mentionLine}`,
            embeds: presentation.embeds,
            files: [attachment],
          });
          summaryMessageId = sent?.id || null;

          // Tắt các nút tương tác trên tin nhắn điểm danh giai đoạn 2 (nếu còn mở)
          const checkinMsgId = completedMeeting.checkinMessageId || session?.checkinMessageId;
          if (checkinMsgId && channel.messages?.fetch) {
            const checkinMsg = await channel.messages.fetch(checkinMsgId).catch(() => null);
            if (checkinMsg?.editable) {
              await checkinMsg.edit({ components: [] }).catch(() => {});
            }
          }
        }
      } catch (chanErr) {
        logger.warn(`[VoiceRecorder] Không thể đăng Biên Bản AI lên kênh ${targetChannelId}:`, chanErr.message);
      }
    }

    if (summaryMessageId) {
      await apiClient.post('/api/meetings/bot/update-message-ids', {
        meetingId,
        summaryMessageId,
      }).catch(() => {});
    }

    logger.success(`[VoiceRecorder] Đã hoàn tất xuất Biên Bản AI cho cuộc họp "${completedMeeting.title}" (${result.segmentsCount || 0} lượt nói).`);
    return result;
  })();

  finalizingMeetings.set(meetingId, task);
  try {
    return await task;
  } finally {
    finalizingMeetings.delete(meetingId);
  }
}

/**
 * Kiểm tra xem một cuộc họp hiện có đang được Bot thu âm trực tiếp không
 */
export function getActiveMeetingRecording(meetingId) {
  return activeSessionsByMeetingId.get(meetingId) || null;
}

/**
 * Tìm phiên ghi âm đang chạy trên Guild
 */
export function getActiveGuildRecording(guildId) {
  return activeSessionByGuildId.get(guildId) || null;
}

/**
 * Đồng bộ sự kiện voiceStateUpdate để quản lý bộ đếm 3 phút phòng trống
 */
export function handleVoiceStateForRecorder(oldState, newState) {
  const guildId = newState?.guild?.id || oldState?.guild?.id;
  if (!guildId) return;
  const session = activeSessionByGuildId.get(guildId);
  if (!session || session.stopping) return;

  if (
    oldState?.channelId === session.voiceChannelId
    || newState?.channelId === session.voiceChannelId
  ) {
    evaluateSessionOccupancy(session);
  }
}

/**
 * Dọn dẹp toàn bộ kết nối Voice khi tiến trình Bot tắt (SIGINT / SIGTERM)
 */
export function stopAllMeetingRecordings() {
  if (remoteControlTimer) {
    clearInterval(remoteControlTimer);
    remoteControlTimer = null;
  }
  for (const session of activeSessionsByMeetingId.values()) {
    session.stopping = true;
    if (session.emptyRoomTimer) {
      clearTimeout(session.emptyRoomTimer);
      session.emptyRoomTimer = null;
    }
    if (session.liveEmbedTimer) {
      clearTimeout(session.liveEmbedTimer);
      session.liveEmbedTimer = null;
    }
    try { session.connection?.destroy(); } catch {}
  }
  activeSessionsByMeetingId.clear();
  activeSessionByGuildId.clear();
}
