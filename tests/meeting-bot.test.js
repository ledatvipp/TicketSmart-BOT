// ============================================================================
// Unit & Integration Tests: Discord Bot Meeting System (Milestone M3)
// Tests: meeting-presentation.js, meetingInteractionHandler.js, meetingScheduler.js
// ============================================================================

import test, { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCurrency,
  formatBangkokDate,
  formatBangkokTime,
  formatBangkokDateTime,
  parseUserIds,
  buildStage1Presentation,
  buildStage2Presentation,
  buildFinalSummaryPresentation,
} from '../src/bot/ui/meeting-presentation.js';
import {
  handleMeetingButton,
  handleMeetingModal,
  handleMeetingInteraction,
} from '../src/bot/handlers/meetingInteractionHandler.js';
import {
  runMeetingSchedulerTick,
  startMeetingScheduler,
  stopMeetingScheduler,
} from '../src/bot/jobs/meetingScheduler.js';
import apiClient from '../src/bot/utils/api.js';

describe('Discord Bot Meeting System (M3)', () => {
  // ==========================================================================
  // SECTION 1: UI PRESENTATION TESTS
  // ==========================================================================
  describe('Meeting Presentation UI (meeting-presentation.js)', () => {
    it('TC-UI-01: formatCurrency và formatBangkokDateTime định dạng chuẩn VN & Bangkok', () => {
      assert.equal(formatCurrency(100000), '100.000đ');
      assert.equal(formatCurrency(500000), '500.000đ');
      assert.equal(formatCurrency(0), '0đ');

      const date = new Date('2026-10-09T10:00:00.000Z'); // 17:00 giờ Bangkok (GMT+7)
      const formattedTime = formatBangkokTime(date);
      const formattedDate = formatBangkokDate(date);
      const formattedFull = formatBangkokDateTime(date);

      assert.equal(formattedTime, '17:00');
      assert.equal(formattedDate, '09/10/2026');
      assert.equal(formattedFull, '17:00 • 09/10/2026');
    });

    it('TC-UI-02: parseUserIds trích xuất mảng discordId từ Array, JSON string, CSV', () => {
      assert.deepEqual(parseUserIds(['1001', '1002']), ['1001', '1002']);
      assert.deepEqual(parseUserIds('["1001", "1002"]'), ['1001', '1002']);
      assert.deepEqual(parseUserIds('1001, 1002, 1003'), ['1001', '1002', '1003']);
      assert.deepEqual(parseUserIds(null), []);
      assert.deepEqual(parseUserIds(''), []);
    });

    it('TC-UI-03: buildStage1Presentation tạo Embed giai đoạn 1 với 3 nhóm trạng thái & 2 buttons', () => {
      const meeting = {
        id: 'meeting-test-01',
        title: 'Họp Sprint Review',
        scheduledAt: new Date('2026-10-09T10:00:00.000Z'),
        voiceUrl: 'https://discord.gg/test-room',
        attendees: [
          { discordId: 'user-1', status: 'CONFIRMED' },
          { discordId: 'user-2', status: 'PENDING' },
          { discordId: 'user-3', status: 'EXCUSED', excuseReason: 'Bận việc gia đình' },
        ],
      };

      const presentation = buildStage1Presentation(meeting);
      assert.ok(presentation.embeds?.length === 1);
      assert.ok(presentation.components?.length === 1);

      const embedData = presentation.embeds[0].data;
      assert.ok(embedData.title.includes('Họp Sprint Review'));
      assert.ok(embedData.title.includes('09/10/2026'));
      assert.equal(embedData.color, 0x3498DB); // Xanh dương
      assert.ok(embedData.description.includes('17:00'));
      assert.ok(embedData.description.includes('https://discord.gg/test-room'));

      // Kiểm tra 3 fields phân loại
      assert.equal(embedData.fields.length, 3);
      assert.ok(embedData.fields[0].name.includes('Có thể tham gia (1)'));
      assert.ok(embedData.fields[0].value.includes('<@user-1>'));

      assert.ok(embedData.fields[1].name.includes('Chưa phản hồi (1)'));
      assert.ok(embedData.fields[1].value.includes('<@user-2>'));

      assert.ok(embedData.fields[2].name.includes('Báo vắng (1)'));
      assert.ok(embedData.fields[2].value.includes('<@user-3>'));
      assert.ok(embedData.fields[2].value.includes('Bận việc gia đình'));

      // Kiểm tra 2 buttons
      const buttons = presentation.components[0].components;
      assert.equal(buttons.length, 2);
      assert.equal(buttons[0].data.custom_id, 'meeting_confirm:meeting-test-01');
      assert.equal(buttons[0].data.label, 'Có thể tham gia');
      assert.equal(buttons[1].data.custom_id, 'meeting_absent:meeting-test-01');
      assert.equal(buttons[1].data.label, 'Báo vắng');
    });

    it('TC-UI-04: buildStage2Presentation tạo Embed giai đoạn 2 có nút Điểm danh và Link voice', () => {
      const scheduledAt = new Date('2026-10-09T10:00:00.000Z');
      const deadline = new Date(scheduledAt.getTime() + 5 * 60 * 1000);

      const meeting = {
        id: 'meeting-test-02',
        title: 'Họp Điểm Danh',
        scheduledAt,
        attendanceDeadline: deadline,
        voiceUrl: 'https://discord.gg/voice-room',
        defaultPenalty: 100000,
        thirdPenalty: 500000,
        attendees: [
          { discordId: 'user-1', status: 'ATTENDED' },
          { discordId: 'user-2', status: 'CONFIRMED' },
          { discordId: 'user-3', status: 'EXCUSED', excuseReason: 'Khám bệnh' },
        ],
      };

      const presentation = buildStage2Presentation(meeting);
      const embedData = presentation.embeds[0].data;

      assert.ok(embedData.title.includes('Mời vào voice • Điểm danh'));
      assert.equal(embedData.color, 0xE67E22); // Màu cam
      assert.ok(embedData.description.includes('100.000đ'));
      assert.ok(embedData.description.includes('500.000đ'));

      // Kiểm tra fields
      assert.equal(embedData.fields.length, 3);
      assert.ok(embedData.fields[0].name.includes('Đã điểm danh (1)'));
      assert.ok(embedData.fields[0].value.includes('<@user-1>'));

      assert.ok(embedData.fields[1].name.includes('Chưa điểm danh (1)'));
      assert.ok(embedData.fields[1].value.includes('<@user-2>'));

      // Buttons
      const buttons = presentation.components[0].components;
      assert.equal(buttons.length, 2);
      assert.equal(buttons[0].data.custom_id, 'meeting_checkin:meeting-test-02');
      assert.equal(buttons[0].data.label, 'Điểm danh phòng họp');
      assert.equal(buttons[1].data.url, 'https://discord.gg/voice-room');
    });

    it('TC-UI-05: buildFinalSummaryPresentation tạo Embed tổng kết phạt lũy tiến', () => {
      const meeting = {
        id: 'meeting-test-03',
        title: 'Họp Tổng Kết',
        scheduledAt: new Date('2026-10-09T10:00:00.000Z'),
        voiceUrl: 'https://discord.gg/voice-room',
        attendees: [
          { discordId: 'user-1', status: 'ATTENDED' },
          { discordId: 'user-2', status: 'EXCUSED', excuseReason: 'Công tác' },
          {
            discordId: 'user-3',
            status: 'ABSENT',
            penaltyAmount: 100000,
            violationCountInMonth: 1,
          },
          {
            discordId: 'user-4',
            status: 'ABSENT',
            penaltyAmount: 500000,
            violationCountInMonth: 3,
          },
        ],
      };

      const presentation = buildFinalSummaryPresentation(meeting);
      const embedData = presentation.embeds[0].data;

      assert.ok(embedData.title.includes('Tổng Kết Điểm Danh'));
      assert.equal(embedData.color, 0xE74C3C); // Đỏ vì có vi phạm
      assert.ok(embedData.description.includes('600.000đ')); // Tổng tiền phạt: 100k + 500k = 600k

      // Fields
      assert.equal(embedData.fields.length, 3);
      assert.ok(embedData.fields[2].name.includes('Vắng mặt không phép (2)'));
      assert.ok(embedData.fields[2].value.includes('Vi phạm lần 1 trong tháng (Phạt 100.000đ)'));
      assert.ok(embedData.fields[2].value.includes('Vi phạm lần 3 trong tháng (Phạt 500.000đ)'));

      // Không còn buttons
      assert.equal(presentation.components.length, 0);
    });
  });

  // ==========================================================================
  // SECTION 2: INTERACTION HANDLER TESTS
  // ==========================================================================
  describe('Meeting Interaction Handler (meetingInteractionHandler.js)', () => {
    let originalPost;
    let originalGet;
    let apiCalls = [];

    beforeEach(() => {
      apiCalls = [];
      originalPost = apiClient.post;
      originalGet = apiClient.get;

      apiClient.post = async (url, data, config) => {
        apiCalls.push({ method: 'POST', url, data, config });
        return { data: { success: true, data } };
      };

      apiClient.get = async (url, config) => {
        apiCalls.push({ method: 'GET', url, config });
        return {
          data: {
            success: true,
            data: {
              id: 'meeting-123',
              title: 'Họp Test',
              scheduledAt: new Date().toISOString(),
              voiceUrl: 'https://discord.gg/test',
              attendees: [],
            },
          },
        };
      };
    });

    afterEach(() => {
      apiClient.post = originalPost;
      apiClient.get = originalGet;
    });

    it('TC-INT-01: meeting_confirm gọi API confirm và reply ephemeral thành công', async () => {
      let deferred = false;
      let editReplyContent = null;
      let messageEdited = false;

      const interaction = {
        customId: 'meeting_confirm:meeting-123',
        user: { id: 'user-001', username: 'TestUser', displayName: 'Test User' },
        deferReply: async ({ ephemeral }) => {
          assert.equal(ephemeral, true);
          deferred = true;
        },
        editReply: async ({ content }) => {
          editReplyContent = content;
        },
        message: {
          editable: true,
          edit: async () => {
            messageEdited = true;
          },
        },
        isButton: () => true,
        isModalSubmit: () => false,
      };

      const handled = await handleMeetingButton(interaction);
      assert.equal(handled, true);
      assert.equal(deferred, true);
      assert.ok(editReplyContent.includes('Xác nhận thành công'));

      const postCall = apiCalls.find((c) => c.url === '/api/meetings/bot/confirm');
      assert.ok(postCall);
      assert.equal(postCall.data.meetingId, 'meeting-123');
      assert.equal(postCall.data.discordId, 'user-001');
      assert.equal(messageEdited, true, 'Tin nhắn Embed phải được tự động edit cập nhật');
    });

    it('TC-INT-02: meeting_absent mở Discord Modal với TextInput excuse_reason', async () => {
      let modalShown = null;

      const interaction = {
        customId: 'meeting_absent:meeting-123',
        user: { id: 'user-001' },
        showModal: async (modal) => {
          modalShown = modal;
        },
        isButton: () => true,
        isModalSubmit: () => false,
      };

      const handled = await handleMeetingButton(interaction);
      assert.equal(handled, true);
      assert.ok(modalShown);
      assert.equal(modalShown.data.custom_id, 'meeting_excuse_modal:meeting-123');
      assert.equal(modalShown.data.title, 'Báo Vắng Cuộc Họp');

      const textInput = modalShown.components[0].components[0];
      assert.equal(textInput.data.custom_id, 'excuse_reason');
      assert.equal(textInput.data.label, 'Lý do vắng mặt');
      assert.equal(textInput.data.required, true);
    });

    it('TC-INT-03: meeting_excuse_modal submit gọi API excuse và reply ephemeral', async () => {
      let deferred = false;
      let editReplyContent = null;

      const interaction = {
        customId: 'meeting_excuse_modal:meeting-123',
        user: { id: 'user-002', username: 'Member2' },
        fields: {
          getTextInputValue: (fieldId) => {
            if (fieldId === 'excuse_reason') return 'Trùng lịch thi';
            return null;
          },
        },
        deferReply: async ({ ephemeral }) => {
          deferred = true;
          assert.equal(ephemeral, true);
        },
        editReply: async ({ content }) => {
          editReplyContent = content;
        },
        message: {
          editable: true,
          edit: async () => {},
        },
        isButton: () => false,
        isModalSubmit: () => true,
      };

      const handled = await handleMeetingModal(interaction);
      assert.equal(handled, true);
      assert.equal(deferred, true);
      assert.ok(editReplyContent.includes('Báo vắng thành công'));
      assert.ok(editReplyContent.includes('Trùng lịch thi'));

      const postCall = apiCalls.find((c) => c.url === '/api/meetings/bot/excuse');
      assert.ok(postCall);
      assert.equal(postCall.data.meetingId, 'meeting-123');
      assert.equal(postCall.data.discordId, 'user-002');
      assert.equal(postCall.data.excuseReason, 'Trùng lịch thi');
    });

    it('TC-INT-04: meeting_checkin từ chối khi user CHƯA vào voice channel', async () => {
      let repliedWarning = null;

      const interaction = {
        customId: 'meeting_checkin:meeting-123',
        user: { id: 'user-003', username: 'Member3' },
        member: {
          voice: { channelId: null }, // User chưa vào voice
        },
        reply: async ({ content, ephemeral }) => {
          assert.equal(ephemeral, true);
          repliedWarning = content;
        },
        isButton: () => true,
        isModalSubmit: () => false,
      };

      const handled = await handleMeetingButton(interaction);
      assert.equal(handled, true);
      assert.ok(repliedWarning.includes('Bạn chưa tham gia phòng thoại'));

      const postCall = apiCalls.find((c) => c.url === '/api/meetings/bot/checkin');
      assert.equal(postCall, undefined, 'Không được gọi API checkin nếu user chưa ở trong voice');
    });

    it('TC-INT-05: meeting_checkin chấp nhận khi user ĐÃ ở trong voice channel', async () => {
      let deferred = false;
      let editReplyContent = null;

      const interaction = {
        customId: 'meeting_checkin:meeting-123',
        user: { id: 'user-004', username: 'Member4' },
        member: {
          voice: { channelId: 'voice-channel-999' }, // User đã ở trong voice!
        },
        deferReply: async ({ ephemeral }) => {
          deferred = true;
          assert.equal(ephemeral, true);
        },
        editReply: async ({ content }) => {
          editReplyContent = content;
        },
        message: {
          editable: true,
          edit: async () => {},
        },
        isButton: () => true,
        isModalSubmit: () => false,
      };

      const handled = await handleMeetingButton(interaction);
      assert.equal(handled, true);
      assert.equal(deferred, true);
      assert.ok(editReplyContent.includes('Điểm danh thành công'));

      const postCall = apiCalls.find((c) => c.url === '/api/meetings/bot/checkin');
      assert.ok(postCall);
      assert.equal(postCall.data.meetingId, 'meeting-123');
      assert.equal(postCall.data.discordId, 'user-004');
    });

    it('TC-INT-06: handleMeetingInteraction bỏ qua các interaction không thuộc namespace meeting_', async () => {
      const ticketInteraction = {
        customId: 'ticket_close:cuid_123',
        isButton: () => true,
        isModalSubmit: () => false,
      };

      const handled = await handleMeetingInteraction(ticketInteraction);
      assert.equal(handled, false, 'Không được can thiệp vào button của Ticket');
    });
  });

  // ==========================================================================
  // SECTION 3: MEETING SCHEDULER TESTS
  // ==========================================================================
  describe('Meeting Scheduler Job (meetingScheduler.js)', () => {
    let originalPost;
    let originalGet;
    let apiCalls = [];

    beforeEach(() => {
      apiCalls = [];
      originalPost = apiClient.post;
      originalGet = apiClient.get;
    });

    afterEach(() => {
      apiClient.post = originalPost;
      apiClient.get = originalGet;
      stopMeetingScheduler();
    });

    it('TC-SCH-01: Giai đoạn 1 — Quét SCHEDULED, gửi thông báo kênh, DM từng user với fallback 50007', async () => {
      const scheduledAt = new Date(Date.now() + 10 * 60 * 1000); // 10 phút nữa bắt đầu

      apiClient.get = async (url) => {
        if (url.startsWith('/api/meetings')) {
          return {
            data: {
              data: [
                {
                  id: 'meet-phase1',
                  title: 'Họp Ban Kỹ Thuật',
                  status: 'SCHEDULED',
                  scheduledAt: scheduledAt.toISOString(),
                  voiceUrl: 'https://discord.gg/meet',
                  announcementChannelId: 'chan-100',
                  requiredUserIds: JSON.stringify(['user-dm-ok', 'user-dm-blocked']),
                  remindMessageId: null,
                  remindDmSent: false,
                  attendees: [],
                },
              ],
            },
          };
        }
        return { data: { data: [] } };
      };

      apiClient.post = async (url, data) => {
        apiCalls.push({ url, data });
        return { data: { success: true, data } };
      };

      let channelSent = false;
      let dmSentCount = 0;
      let blockedUserAttempted = false;

      const mockClient = {
        channels: {
          fetch: async (channelId) => {
            if (channelId === 'chan-100') {
              return {
                id: 'chan-100',
                send: async (payload) => {
                  channelSent = true;
                  return { id: 'msg-remind-123' };
                },
              };
            }
            return null;
          },
        },
        users: {
          fetch: async (userId) => {
            if (userId === 'user-dm-ok') {
              return {
                id: 'user-dm-ok',
                createDM: async () => ({
                  send: async () => {
                    dmSentCount++;
                  },
                }),
              };
            }
            if (userId === 'user-dm-blocked') {
              blockedUserAttempted = true;
              return {
                id: 'user-dm-blocked',
                createDM: async () => {
                  // Giả lập lỗi Discord 50007: Cannot send messages to this user
                  const err = new Error('Cannot send messages to this user');
                  err.code = 50007;
                  throw err;
                },
              };
            }
            return null;
          },
        },
      };

      await runMeetingSchedulerTick(mockClient);

      assert.equal(channelSent, true, 'Kênh thông báo phải nhận được embed giai đoạn 1');
      assert.equal(blockedUserAttempted, true, 'User chặn DM phải được xử lý');
      assert.equal(dmSentCount, 1, 'User cho phép DM phải nhận được tin nhắn bình thường');

      // Kiểm tra API cập nhật trạng thái sang NOTIFIED
      const updateCall = apiCalls.find((c) => c.url === '/api/meetings/bot/update-message-ids');
      assert.ok(updateCall, 'Phải gọi API update-message-ids');
      assert.equal(updateCall.data.meetingId, 'meet-phase1');
      assert.equal(updateCall.data.remindMessageId, 'msg-remind-123');
      assert.equal(updateCall.data.remindDmSent, true);
      assert.equal(updateCall.data.status, 'NOTIFIED');
    });

    it('TC-SCH-02: Giai đoạn 2 — Quét NOTIFIED đúng giờ G (scheduledAt <= now), gửi nút Điểm danh và chuyển IN_PROGRESS', async () => {
      const scheduledAt = new Date(Date.now() - 60 * 1000); // Đã bắt đầu 1 phút trước

      apiClient.get = async (url) => {
        return {
          data: {
            data: [
              {
                id: 'meet-phase2',
                title: 'Họp Đang Diễn Ra',
                status: 'NOTIFIED',
                scheduledAt: scheduledAt.toISOString(),
                attendanceDeadline: new Date(scheduledAt.getTime() + 5 * 60 * 1000).toISOString(),
                voiceUrl: 'https://discord.gg/meet',
                announcementChannelId: 'chan-200',
                requiredUserIds: '["user-1"]',
                checkinMessageId: null,
                attendees: [],
              },
            ],
          },
        };
      };

      apiClient.post = async (url, data) => {
        apiCalls.push({ url, data });
        return { data: { success: true, data } };
      };

      let checkinSent = false;
      const mockClient = {
        channels: {
          fetch: async (channelId) => ({
            id: channelId,
            send: async (payload) => {
              checkinSent = true;
              return { id: 'msg-checkin-456' };
            },
          }),
        },
      };

      await runMeetingSchedulerTick(mockClient);

      assert.equal(checkinSent, true, 'Phải gửi tin nhắn giai đoạn 2 có nút điểm danh');

      const updateCall = apiCalls.find((c) => c.url === '/api/meetings/bot/update-message-ids');
      assert.ok(updateCall);
      assert.equal(updateCall.data.meetingId, 'meet-phase2');
      assert.equal(updateCall.data.checkinMessageId, 'msg-checkin-456');
      assert.equal(updateCall.data.status, 'IN_PROGRESS');
    });

    it('TC-SCH-03: Giai đoạn 3 — Quét IN_PROGRESS quá 5 phút, gọi finalize-penalties và gửi tổng kết', async () => {
      const scheduledAt = new Date(Date.now() - 10 * 60 * 1000); // Đã bắt đầu 10 phút trước
      const deadline = new Date(scheduledAt.getTime() + 5 * 60 * 1000); // Deadline là 5 phút trước

      apiClient.get = async (url) => {
        return {
          data: {
            data: [
              {
                id: 'meet-phase3',
                title: 'Họp Kết Thúc',
                status: 'IN_PROGRESS',
                scheduledAt: scheduledAt.toISOString(),
                attendanceDeadline: deadline.toISOString(),
                voiceUrl: 'https://discord.gg/meet',
                announcementChannelId: 'chan-300',
                checkinMessageId: 'msg-checkin-old',
                attendees: [
                  { discordId: 'u1', status: 'ATTENDED' },
                  { discordId: 'u2', status: 'ABSENT', penaltyAmount: 100000, violationCountInMonth: 1 },
                ],
              },
            ],
          },
        };
      };

      apiClient.post = async (url, data) => {
        apiCalls.push({ url, data });
        if (url === '/api/meetings/bot/finalize-penalties') {
          return {
            data: {
              success: true,
              data: {
                meetingId: data.meetingId,
                penalizedCount: 1,
                meeting: {
                  id: data.meetingId,
                  title: 'Họp Kết Thúc',
                  status: 'COMPLETED',
                  scheduledAt: scheduledAt.toISOString(),
                  voiceUrl: 'https://discord.gg/meet',
                  attendees: [
                    { discordId: 'u1', status: 'ATTENDED' },
                    { discordId: 'u2', status: 'ABSENT', penaltyAmount: 100000, violationCountInMonth: 1 },
                  ],
                },
              },
            },
          };
        }
        return { data: { success: true } };
      };

      let summarySent = false;
      let checkinButtonsDisabled = false;

      const mockClient = {
        channels: {
          fetch: async (channelId) => ({
            id: channelId,
            send: async (payload) => {
              summarySent = true;
              return { id: 'msg-summary-789' };
            },
            messages: {
              fetch: async (msgId) => {
                if (msgId === 'msg-checkin-old') {
                  return {
                    editable: true,
                    edit: async ({ components }) => {
                      if (Array.isArray(components) && components.length === 0) {
                        checkinButtonsDisabled = true;
                      }
                    },
                  };
                }
                return null;
              },
            },
          }),
        },
      };

      await runMeetingSchedulerTick(mockClient);

      const finalizeCall = apiCalls.find((c) => c.url === '/api/meetings/bot/finalize-penalties');
      assert.ok(finalizeCall, 'Bắt buộc gọi finalize-penalties khi hết 5 phút');
      assert.equal(finalizeCall.data.meetingId, 'meet-phase3');
      assert.equal(summarySent, true, 'Phải gửi embed tổng kết xử phạt');
      assert.equal(checkinButtonsDisabled, true, 'Phải gỡ bỏ nút điểm danh ở tin nhắn cũ');
    });

    it('TC-SCH-04: startMeetingScheduler và stopMeetingScheduler quản lý interval timer chính xác', () => {
      const mockClient = { channels: { fetch: async () => null } };
      const timer = startMeetingScheduler(mockClient, 1000);
      assert.ok(timer);

      stopMeetingScheduler();
    });
  });
});
