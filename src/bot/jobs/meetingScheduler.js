// ========================
// Meeting Scheduler Job
// Quét định kỳ mỗi 30s các cuộc họp theo 3 giai đoạn:
// 1. SCHEDULED: Nhắc nhở trước giờ G (Kênh chung + DM fallback 50007) -> NOTIFIED
// 2. NOTIFIED: Đến giờ G quét tự động điểm danh Voice + đưa Thư ký AI vào phòng -> IN_PROGRESS
// 3. IN_PROGRESS: Sau G + 5 phút chốt vắng không phép & phạt lũy tiến (vẫn giữ ghi âm Voice đến khi kết thúc họp)
// ========================

import apiClient from '../utils/api.js';
import logger from '../utils/logger.js';
import {
  buildStage1Presentation,
  buildStage2Presentation,
  buildFinalSummaryPresentation,
  parseUserIds,
} from '../ui/meeting-presentation.js';
import {
  startMeetingRecording,
  getActiveMeetingRecording,
} from '../services/meetingVoiceRecorder.js';
import { invalidateVoiceMeetingsCache } from '../events/voiceStateUpdate.js';

let schedulerInterval = null;
let isTicking = false;

/**
 * Quét danh sách thành viên thật đang ở sẵn trong kênh Voice để điểm danh tự động lúc mở giờ G
 */
async function sweepInitialVoiceCheckin(client, meeting) {
  if (!meeting?.voiceChannelId || !client?.channels?.fetch) return meeting;
  try {
    const voiceChannel = await client.channels.fetch(meeting.voiceChannelId).catch(() => null);
    if (!voiceChannel?.members?.values) return meeting;

    const presentMembers = [];
    for (const member of voiceChannel.members.values()) {
      if (member?.user && !member.user.bot) {
        presentMembers.push({
          discordId: member.user.id,
          discordName: member.displayName || member.user.globalName || member.user.username || member.user.id,
          discordAvatar: member.user.displayAvatarURL?.() || null,
        });
      }
    }

    if (presentMembers.length === 0) return meeting;

    const bulkResp = await apiClient.post('/api/meetings/bot/checkin-bulk', {
      meetingId: meeting.id,
      members: presentMembers,
    }).catch((err) => {
      logger.warn(`[Scheduler] Lỗi checkin-bulk cho cuộc họp ${meeting.id}:`, err.message);
      return null;
    });

    if (bulkResp?.data?.data?.meeting) {
      logger.info(`[Scheduler] Đã tự động điểm danh ${bulkResp.data.data.checkedInCount || 0} thành viên đang có mặt sẵn trong phòng Voice "${meeting.title}".`);
      return bulkResp.data.data.meeting;
    }
  } catch (err) {
    logger.warn(`[Scheduler] Không thể quét kênh Voice ${meeting.voiceChannelId}:`, err.message);
  }
  return meeting;
}

/**
 * Thực thi một chu kỳ quét (Tick) của Meeting Scheduler
 */
export async function runMeetingSchedulerTick(client) {
  if (!client) return;

  try {
    const resp = await apiClient.get('/api/meetings?limit=100').catch((err) => {
      logger.warn('Lỗi khi fetch danh sách cuộc họp từ API:', err.message);
      return null;
    });

    if (!resp?.data?.data) return;

    const meetings = resp.data.data.filter(
      (m) => m.status !== 'COMPLETED' && m.status !== 'CANCELLED'
    );

    const now = new Date();

    for (let meeting of meetings) {
      try {
        const scheduledAt = new Date(meeting.scheduledAt);
        const deadline = meeting.attendanceDeadline
          ? new Date(meeting.attendanceDeadline)
          : new Date(scheduledAt.getTime() + 5 * 60 * 1000);
        const channelId = meeting.announcementChannelId || meeting.discordChannelId;
        const diffToScheduledMs = scheduledAt.getTime() - now.getTime();

        // --------------------------------------------------------------------
        // GIAI ĐOẠN 1: Quét các cuộc họp SCHEDULED sắp diễn ra (trước giờ G <= 30 phút)
        // --------------------------------------------------------------------
        if (
          meeting.status === 'SCHEDULED' &&
          (!meeting.remindMessageId || !meeting.remindDmSent) &&
          diffToScheduledMs <= 30 * 60 * 1000
        ) {
          const alreadyStarted = scheduledAt.getTime() <= now.getTime() && now.getTime() < deadline.getTime();

          // Nếu cuộc họp được tạo bắt đầu ngay lập tức (scheduledAt <= now), chuyển thẳng sang giai đoạn 2
          // để mở Voice & Điểm danh ngay mà không gửi tin nhắc trước giờ G bị trễ
          if (!alreadyStarted) {
            logger.info(`[Scheduler] Kích hoạt thông báo trước giờ G cho cuộc họp "${meeting.title}" (ID: ${meeting.id})`);

            const userIds = parseUserIds(meeting.requiredUserIds);
            let remindMessageId = null;

            if (channelId && client.channels?.fetch) {
              try {
                const channel = await client.channels.fetch(channelId).catch(() => null);
                if (channel && channel.send) {
                  const payload = buildStage1Presentation(meeting);
                  const mentions = userIds.map((id) => `<@${id}>`).join(' ');
                  if (mentions) {
                    payload.content = `📢 **Thông báo cuộc họp sắp diễn ra:** ${mentions}`;
                  }
                  const sentMsg = await channel.send(payload);
                  remindMessageId = sentMsg?.id || null;
                }
              } catch (chanErr) {
                logger.warn(`Không thể gửi tin nhắn giai đoạn 1 vào kênh ${channelId}:`, chanErr.message);
              }
            }

            for (const userId of userIds) {
              try {
                if (client.users?.fetch) {
                  const user = await client.users.fetch(userId).catch(() => null);
                  if (user && user.createDM) {
                    const dm = await user.createDM();
                    await dm.send(buildStage1Presentation(meeting, { isDm: true }));
                  }
                }
              } catch (dmErr) {
                logger.warn(`Không thể gửi DM cho user ${userId} (Mã lỗi ${dmErr.code || 'UNKNOWN'}): ${dmErr.message}`);
              }
            }

            await apiClient.post('/api/meetings/bot/update-message-ids', {
              meetingId: meeting.id,
              remindMessageId: remindMessageId || meeting.remindMessageId || undefined,
              remindDmSent: true,
              status: 'NOTIFIED',
            }).catch((upErr) => {
              logger.error(`Lỗi cập nhật trạng thái NOTIFIED cho cuộc họp ${meeting.id}:`, upErr.message);
            });

            invalidateVoiceMeetingsCache();
            continue;
          } else {
            meeting = { ...meeting, status: 'NOTIFIED', remindDmSent: true };
          }
        }

        // --------------------------------------------------------------------
        // GIAI ĐOẠN 2: Quét các cuộc họp NOTIFIED/REMINDED đến giờ G (scheduledAt <= now)
        // --------------------------------------------------------------------
        if (
          (meeting.status === 'NOTIFIED' || meeting.status === 'REMINDED') &&
          !meeting.checkinMessageId &&
          scheduledAt.getTime() <= now.getTime() &&
          now.getTime() < deadline.getTime()
        ) {
          logger.info(`[Scheduler] Kích hoạt điểm danh giờ G & Thư ký AI cho cuộc họp "${meeting.title}" (ID: ${meeting.id})`);

          // 1. Quét tự động điểm danh những thành viên đã ngồi sẵn trong phòng Voice
          const activeMeeting = await sweepInitialVoiceCheckin(client, meeting);

          // 2. Tự động đưa Thư ký AI vào kênh Voice bắt đầu thu nhận lời thoại
          if (activeMeeting.recordVoice !== false && activeMeeting.voiceChannelId) {
            await startMeetingRecording(client, activeMeeting);
          }

          let checkinMessageId = null;

          // 3. Gửi thông báo giai đoạn 2 có nút [Điểm danh] & [Kết thúc họp & Xuất Biên Bản AI]
          if (channelId && client.channels?.fetch) {
            try {
              const channel = await client.channels.fetch(channelId).catch(() => null);
              if (channel && channel.send) {
                const userIds = parseUserIds(activeMeeting.requiredUserIds);
                const mentions = userIds.map((id) => `<@${id}>`).join(' ');
                const payload = buildStage2Presentation(activeMeeting);
                payload.content = `🎙️ **Đã đến giờ họp! Mời các thành viên vào phòng Voice (hệ thống tự động điểm danh khi vào phòng):** ${mentions}`;
                const sentCheckinMsg = await channel.send(payload);
                checkinMessageId = sentCheckinMsg?.id || null;
              }
            } catch (chanErr) {
              logger.warn(`Không thể gửi tin nhắn điểm danh vào kênh ${channelId}:`, chanErr.message);
            }
          }

          // 4. Cập nhật checkinMessageId và chuyển trạng thái sang IN_PROGRESS
          await apiClient.post('/api/meetings/bot/update-message-ids', {
            meetingId: activeMeeting.id,
            checkinMessageId: checkinMessageId || undefined,
            remindDmSent: true,
            status: 'IN_PROGRESS',
          }).catch((upErr) => {
            logger.error(`Lỗi cập nhật trạng thái IN_PROGRESS cho cuộc họp ${activeMeeting.id}:`, upErr.message);
          });

          // Đồng bộ lại checkinMessageId vào phiên ghi âm trên RAM để lát kết thúc họp có thể đóng nút
          const recSession = getActiveMeetingRecording(activeMeeting.id);
          if (recSession && checkinMessageId) {
            recSession.checkinMessageId = checkinMessageId;
          }

          invalidateVoiceMeetingsCache();
          continue;
        }

        // --------------------------------------------------------------------
        // KHÔI PHỤC GHI ÂM VOICE KHI BOT VỪA HOT-RELOAD GIỮA CUỘC HỌP
        // --------------------------------------------------------------------
        if (
          meeting.status === 'IN_PROGRESS' &&
          meeting.recordVoice !== false &&
          meeting.voiceChannelId &&
          meeting.recordingStatus === 'RECORDING' &&
          !getActiveMeetingRecording(meeting.id)
        ) {
          logger.info(`[Scheduler] Khôi phục kết nối Thư ký AI vào kênh Voice cho cuộc họp đang diễn ra "${meeting.title}"`);
          await startMeetingRecording(client, meeting);
        }

        // --------------------------------------------------------------------
        // GIAI ĐOẠN 3: Đã qua giờ G + 5 phút (deadline <= now) & chưa chốt sổ phạt
        // --------------------------------------------------------------------
        if (
          (meeting.status === 'IN_PROGRESS' || meeting.status === 'ACTIVE' || meeting.status === 'NOTIFIED') &&
          !meeting.penaltiesFinalized &&
          now.getTime() >= deadline.getTime()
        ) {
          logger.info(`[Scheduler] Hết giờ điểm danh, tổng kết xử phạt cuộc họp "${meeting.title}" (ID: ${meeting.id})`);

          const finalizeResp = await apiClient.post('/api/meetings/bot/finalize-penalties', {
            meetingId: meeting.id,
          }).catch((finErr) => {
            logger.error(`Lỗi finalize-penalties cho cuộc họp ${meeting.id}:`, finErr.message);
            return null;
          });

          const finalizedMeeting = finalizeResp?.data?.data?.meeting || meeting;
          invalidateVoiceMeetingsCache();

          if (channelId && client.channels?.fetch) {
            try {
              const channel = await client.channels.fetch(channelId).catch(() => null);
              if (channel && channel.send) {
                const summaryPayload = buildFinalSummaryPresentation(finalizedMeeting);
                summaryPayload.content = '📊 **Đã hết thời gian điểm danh (G + 5 phút). Báo cáo tổng kết và xử phạt:**';
                await channel.send(summaryPayload);

                // Nếu cuộc họp đã COMPLETED hẳn -> gỡ toàn bộ nút.
                // Nếu vẫn đang IN_PROGRESS (đang ghi âm Voice AI) -> chỉ gỡ nút Điểm danh, giữ nút [Kết thúc họp & Xuất Biên Bản AI]!
                if (meeting.checkinMessageId && channel.messages?.fetch) {
                  try {
                    const checkinMsg = await channel.messages.fetch(meeting.checkinMessageId).catch(() => null);
                    if (checkinMsg && checkinMsg.editable) {
                      if (finalizedMeeting.status === 'COMPLETED') {
                        await checkinMsg.edit({ components: [] });
                      } else {
                        const updatedStage2 = buildStage2Presentation(finalizedMeeting, { checkinClosed: true });
                        await checkinMsg.edit({
                          embeds: updatedStage2.embeds,
                          components: updatedStage2.components,
                        });
                      }
                    }
                  } catch (_) {}
                }
              }
            } catch (chanErr) {
              logger.warn(`Không thể gửi tổng kết xử phạt vào kênh ${channelId}:`, chanErr.message);
            }
          }
        }
      } catch (meetingLoopError) {
        logger.error(`Lỗi xử lý meeting [${meeting.id}]:`, meetingLoopError.message);
      }
    }
  } catch (error) {
    logger.error('Lỗi trong vòng lặp Meeting Scheduler:', error.message);
  }
}

/**
 * Khởi động scheduler quét định kỳ mỗi 30s
 */
export function startMeetingScheduler(client, intervalMs = 30000) {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  logger.info(`Meeting Scheduler đã bắt đầu chạy định kỳ mỗi ${intervalMs / 1000}s`);

  schedulerInterval = setInterval(async () => {
    if (isTicking) return;
    isTicking = true;
    try {
      await runMeetingSchedulerTick(client);
    } finally {
      isTicking = false;
    }
  }, intervalMs);

  return schedulerInterval;
}

/**
 * Dừng scheduler khi bot tắt
 */
export function stopMeetingScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
    logger.info('Meeting Scheduler đã dừng.');
  }
}
