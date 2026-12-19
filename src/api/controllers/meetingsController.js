import { prisma } from '../../lib/db.js';
import { emit } from '../../lib/realtime.js';
import { logAudit } from '../../lib/audit.js';
import {
  buildAiMeetingMinutes,
  formatTranscriptDocument,
  formatTranscriptLine,
} from '../../intelligence/meetingVoiceAiService.js';
import {
  ValidationError,
  cleanBoolean,
  cleanDate,
  cleanId,
  cleanInteger,
  cleanString,
} from '../security/validation.js';

const DISCORD_VOICE_URL_RE = /^https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(\d{15,22})\/(\d{15,22})/i;

/**
 * Tự động bóc tách channelId từ URL Discord (nếu người dùng dán link kênh voice)
 */
export function extractVoiceChannelFromUrl(url) {
  const match = DISCORD_VOICE_URL_RE.exec(String(url || '').trim());
  if (!match) return null;
  return { guildId: match[1], channelId: match[2] };
}

/**
 * Chuẩn hóa và làm sạch dữ liệu đầu vào cho cuộc họp
 */
function normalizeMeeting(body = {}, { partial = false } = {}) {
  const data = {};
  if (!partial || body.title !== undefined) {
    data.title = cleanString(body.title, { field: 'title', min: 1, max: 200, allowEmpty: false });
  }
  if (body.description !== undefined) {
    data.description = cleanString(body.description, { field: 'description', max: 5000, allowEmpty: true });
  }
  if (!partial || body.scheduledAt !== undefined) {
    data.scheduledAt = cleanDate(body.scheduledAt, 'scheduledAt');
    if (!data.scheduledAt) throw new ValidationError('scheduledAt không được để trống');
  }
  if (body.attendanceDeadline !== undefined) {
    data.attendanceDeadline = body.attendanceDeadline ? cleanDate(body.attendanceDeadline, 'attendanceDeadline') : null;
  }
  if (body.voiceChannelId !== undefined) {
    data.voiceChannelId = cleanString(body.voiceChannelId, { field: 'voiceChannelId', max: 32, allowEmpty: true }) || null;
  }
  if (body.voiceUrl !== undefined) {
    const rawUrl = cleanString(body.voiceUrl, { field: 'voiceUrl', max: 2048, allowEmpty: Boolean(data.voiceChannelId || partial) });
    if (rawUrl) data.voiceUrl = rawUrl;
  }
  // Tự động đồng bộ hai chiều giữa voiceUrl <-> voiceChannelId để người dùng không phải nhập thủ công cả hai
  if (data.voiceUrl && !data.voiceChannelId && body.voiceChannelId === undefined) {
    const parsed = extractVoiceChannelFromUrl(data.voiceUrl);
    if (parsed?.channelId) data.voiceChannelId = parsed.channelId;
  }
  if (!partial && !data.voiceUrl) {
    if (data.voiceChannelId) {
      const guildId = String(body.guildId || process.env.GUILD_ID || '@me').trim();
      data.voiceUrl = `https://discord.com/channels/${guildId}/${data.voiceChannelId}`;
    } else {
      throw new ValidationError('Vui lòng cung cấp Link phòng họp hoặc ID kênh voice');
    }
  }
  if (body.announcementChannelId !== undefined) {
    data.announcementChannelId = cleanString(body.announcementChannelId, { field: 'announcementChannelId', max: 32, allowEmpty: true }) || null;
  }
  if (body.recordVoice !== undefined) {
    data.recordVoice = cleanBoolean(body.recordVoice);
  }
  if (body.status !== undefined) {
    data.status = cleanString(body.status, { field: 'status', max: 32, allowEmpty: false });
  }
  if (body.defaultPenalty !== undefined) {
    data.defaultPenalty = cleanInteger(body.defaultPenalty, { field: 'defaultPenalty', min: 0, max: 100_000_000, fallback: 100000 });
  }
  if (body.thirdPenalty !== undefined) {
    data.thirdPenalty = cleanInteger(body.thirdPenalty, { field: 'thirdPenalty', min: 0, max: 100_000_000, fallback: 500000 });
  }
  if (body.notes !== undefined) {
    data.notes = cleanString(body.notes, { field: 'notes', max: 5000, allowEmpty: true });
  }
  return data;
}

/**
 * Trích xuất mảng danh sách Discord ID từ nhiều định dạng (Array, JSON string, CSV)
 */
function extractUserIds(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return [...new Set(input.map((id) => String(id || '').trim()).filter((id) => id.length > 0))];
  }
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (Array.isArray(parsed)) {
        return [...new Set(parsed.map((id) => String(id || '').trim()).filter((id) => id.length > 0))];
      }
    } catch {
      return [...new Set(input.split(/[\s,]+/).map((s) => s.trim()).filter((s) => s.length > 0))];
    }
  }
  return [];
}

/**
 * Chốt vắng mặt & tính phạt lũy tiến cho cuộc họp (Idempotent — an toàn khi gọi nhiều lần)
 */
async function finalizePenaltiesInternal(meetingId, { forceComplete = false } = {}) {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    include: { attendees: true },
  });
  if (!meeting) return null;

  const penalizedAttendees = [];

  if (!meeting.penaltiesFinalized) {
    const meetingDate = meeting.scheduledAt ? new Date(meeting.scheduledAt) : new Date();
    const startOfMonth = new Date(meetingDate.getFullYear(), meetingDate.getMonth(), 1);
    const endOfMonth = new Date(meetingDate.getFullYear(), meetingDate.getMonth() + 1, 0, 23, 59, 59, 999);

    for (const att of meeting.attendees) {
      if (att.status === 'PENDING' || att.status === 'CONFIRMED') {
        const priorViolations = await prisma.meetingAttendee.count({
          where: {
            discordId: att.discordId,
            status: 'ABSENT',
            meetingId: { not: meeting.id },
            createdAt: { gte: startOfMonth, lte: endOfMonth },
          },
        });

        const violationCount = priorViolations + 1;
        const penaltyAmount = violationCount >= 3 ? meeting.thirdPenalty : meeting.defaultPenalty;
        const penaltyReason = `Vắng mặt không phép (lần ${violationCount} trong tháng)`;

        const updated = await prisma.meetingAttendee.update({
          where: { id: att.id },
          data: {
            status: 'ABSENT',
            penaltyAmount,
            violationCountInMonth: violationCount,
            penaltyReason,
          },
        });

        penalizedAttendees.push(updated);

        emit('meeting:attendee_updated', {
          meetingId,
          discordId: att.discordId,
          status: 'ABSENT',
          penaltyAmount,
          violationCountInMonth: violationCount,
          penaltyReason,
          updatedAt: updated.updatedAt,
        });
      }
    }
  }

  // Nếu Thư ký AI đang trực tiếp thu âm trong kênh Voice (RECORDING), giữ nguyên IN_PROGRESS để thu tiếp đến hết cuộc họp
  const keepInProgressForVoice = (
    !forceComplete
    && meeting.recordVoice !== false
    && Boolean(meeting.voiceChannelId)
    && meeting.recordingStatus === 'RECORDING'
  );

  const nextStatus = keepInProgressForVoice ? 'IN_PROGRESS' : 'COMPLETED';

  const updatedMeeting = await prisma.meeting.update({
    where: { id: meetingId },
    data: {
      penaltiesFinalized: true,
      status: nextStatus,
    },
    include: { attendees: true },
  });

  emit('meeting:updated', updatedMeeting);

  return {
    meetingId,
    penalizedCount: penalizedAttendees.length,
    penalizedAttendees,
    meeting: updatedMeeting,
  };
}

/**
 * GET /api/meetings
 * Danh sách cuộc họp (hỗ trợ lọc status, khoảng thời gian from/to, phân trang)
 */
export const listMeetings = async (req, res, next) => {
  try {
    const status = req.query.status ? cleanString(req.query.status, { max: 32 }) : null;
    const from = req.query.from ? cleanDate(req.query.from, 'from') : null;
    const to = req.query.to ? cleanDate(req.query.to, 'to') : null;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const where = {};
    if (status && status !== 'ALL') {
      where.status = status;
    }
    if (from || to) {
      where.scheduledAt = {};
      if (from) where.scheduledAt.gte = from;
      if (to) where.scheduledAt.lte = to;
    }

    const [items, total] = await Promise.all([
      prisma.meeting.findMany({
        where,
        include: {
          attendees: true,
        },
        orderBy: { scheduledAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.meeting.count({ where }),
    ]);

    res.json({
      success: true,
      data: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) { next(error); }
};

/**
 * GET /api/meetings/:id
 * Chi tiết cuộc họp kèm danh sách attendees & lời thoại transcriptSegments
 */
export const getMeeting = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const item = await prisma.meeting.findUnique({
      where: { id },
      include: {
        attendees: {
          orderBy: [{ status: 'asc' }, { discordName: 'asc' }, { createdAt: 'asc' }],
        },
        transcriptSegments: {
          orderBy: { startedAt: 'asc' },
        },
      },
    });

    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    res.json({ success: true, data: item });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings
 * Tạo cuộc họp mới và tự động tạo MeetingAttendee PENDING cho từng requiredUserIds
 */
export const createMeeting = async (req, res, next) => {
  try {
    const data = normalizeMeeting(req.body);
    const userIds = extractUserIds(req.body.requiredUserIds);

    // Mặc định attendanceDeadline là scheduledAt + 5 phút nếu chưa thiết lập
    if (!data.attendanceDeadline && data.scheduledAt) {
      data.attendanceDeadline = new Date(data.scheduledAt.getTime() + 5 * 60 * 1000);
    }

    const creatorId = (req.authKind === 'bot' && req.body.creatorId)
      ? cleanString(req.body.creatorId, { max: 32 })
      : (req.user?.discordId || 'system');
    const creatorName = (req.authKind === 'bot' && req.body.creatorName)
      ? cleanString(req.body.creatorName, { max: 100 })
      : (req.user?.username || 'Admin');

    data.creatorId = creatorId;
    data.creatorName = creatorName;
    data.requiredUserIds = JSON.stringify(userIds);
    data.status = data.status || 'SCHEDULED';
    if (data.recordVoice === undefined) {
      data.recordVoice = true;
    }

    const attendeeCreates = userIds.map((discordId) => ({
      discordId,
      status: 'PENDING',
      penaltyAmount: 0,
      violationCountInMonth: 0,
    }));

    const meeting = await prisma.meeting.create({
      data: {
        ...data,
        attendees: {
          create: attendeeCreates,
        },
      },
      include: {
        attendees: true,
      },
    });

    emit('meeting:created', meeting);

    await logAudit({
      action: 'meeting.create',
      actorId: creatorId,
      actorName: creatorName,
      metadata: { id: meeting.id, title: meeting.title, attendeesCount: userIds.length, recordVoice: meeting.recordVoice },
    });

    res.status(201).json({
      success: true,
      id: meeting.id,
      data: meeting,
    });
  } catch (error) { next(error); }
};

/**
 * PUT /api/meetings/:id
 * Cập nhật thông tin cuộc họp
 */
export const updateMeeting = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.meeting.findUnique({
      where: { id },
      include: { attendees: true },
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const data = normalizeMeeting(req.body, { partial: true });

    // Cập nhật danh sách requiredUserIds nếu được truyền lên
    if (req.body.requiredUserIds !== undefined) {
      const userIds = extractUserIds(req.body.requiredUserIds);
      data.requiredUserIds = JSON.stringify(userIds);

      const existingUserIds = new Set(existing.attendees.map((a) => a.discordId));
      const toAdd = userIds.filter((uid) => !existingUserIds.has(uid));
      if (toAdd.length > 0) {
        await prisma.meetingAttendee.createMany({
          data: toAdd.map((uid) => ({
            meetingId: id,
            discordId: uid,
            status: 'PENDING',
            penaltyAmount: 0,
            violationCountInMonth: 0,
          })),
        });
      }
    }

    const updated = await prisma.meeting.update({
      where: { id },
      data,
      include: { attendees: true },
    });

    emit('meeting:updated', updated);

    await logAudit({
      action: 'meeting.update',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id: updated.id, title: updated.title, fields: Object.keys(data) },
    });

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * DELETE /api/meetings/:id
 * Xóa cuộc họp (Cascade delete attendees & transcriptSegments qua foreign key relation)
 */
export const deleteMeeting = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.meeting.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    await prisma.meeting.delete({ where: { id } });

    emit('meeting:deleted', { id });

    await logAudit({
      action: 'meeting.delete',
      actorId: req.user?.discordId || 'system',
      actorName: req.user?.username || 'Admin',
      metadata: { id, title: existing.title },
    });

    res.json({ success: true, message: 'Đã xóa cuộc họp thành công' });
  } catch (error) { next(error); }
};

/**
 * PATCH /api/meetings/:id/attendees/:discordId
 * Admin điều chỉnh thủ công người tham gia (điểm danh, xin phép, miễn phạt, ghi chú)
 * Hỗ trợ upsert cho cả thành viên bổ sung ngoài danh sách requiredUserIds ban đầu
 */
export const updateAttendee = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.params.id, { field: 'meetingId' });
    const discordId = cleanString(req.params.discordId, { field: 'discordId', min: 1, max: 32 });

    const meeting = await prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const existing = await prisma.meetingAttendee.findUnique({
      where: { meetingId_discordId: { meetingId, discordId } },
    });

    const data = {};
    if (req.body.status !== undefined) {
      data.status = cleanString(req.body.status, { field: 'status', max: 32 });
    }
    if (req.body.discordName !== undefined) {
      data.discordName = req.body.discordName ? cleanString(req.body.discordName, { field: 'discordName', max: 100, allowEmpty: true }) : null;
    }
    if (req.body.discordAvatar !== undefined) {
      data.discordAvatar = req.body.discordAvatar ? cleanString(req.body.discordAvatar, { field: 'discordAvatar', max: 255, allowEmpty: true }) : null;
    }
    if (req.body.penaltyAmount !== undefined) {
      data.penaltyAmount = cleanInteger(req.body.penaltyAmount, { field: 'penaltyAmount', min: 0, max: 100_000_000 });
    }
    if (req.body.penaltyReason !== undefined) {
      data.penaltyReason = cleanString(req.body.penaltyReason, { field: 'penaltyReason', max: 500, allowEmpty: true });
    }
    if (req.body.excuseReason !== undefined) {
      data.excuseReason = cleanString(req.body.excuseReason, { field: 'excuseReason', max: 1000, allowEmpty: true });
    }
    if (req.body.adminNote !== undefined) {
      data.adminNote = cleanString(req.body.adminNote, { field: 'adminNote', max: 1000, allowEmpty: true });
    }

    // Khi chuyển sang Có mặt hoặc Xin phép hợp lệ -> tự động xóa phạt (trừ khi admin cố tình set penaltyAmount)
    if (data.status === 'ATTENDED') {
      data.checkedInAt = existing?.checkedInAt || new Date();
      if (req.body.penaltyAmount === undefined) {
        data.penaltyAmount = 0;
        data.penaltyReason = null;
        data.violationCountInMonth = 0;
      }
    } else if (data.status === 'EXCUSED') {
      data.excusedAt = existing?.excusedAt || new Date();
      if (req.body.penaltyAmount === undefined) {
        data.penaltyAmount = 0;
        data.penaltyReason = null;
        data.violationCountInMonth = 0;
      }
    }

    const updated = await prisma.meetingAttendee.upsert({
      where: { meetingId_discordId: { meetingId, discordId } },
      update: data,
      create: {
        meetingId,
        discordId,
        discordName: data.discordName ?? null,
        discordAvatar: data.discordAvatar ?? null,
        status: data.status || 'PENDING',
        penaltyAmount: data.penaltyAmount ?? 0,
        penaltyReason: data.penaltyReason ?? null,
        excuseReason: data.excuseReason ?? null,
        adminNote: data.adminNote ?? null,
        checkedInAt: data.checkedInAt ?? null,
        excusedAt: data.excusedAt ?? null,
        violationCountInMonth: data.violationCountInMonth ?? 0,
      },
    });

    emit('meeting:attendee_updated', {
      meetingId,
      discordId,
      status: updated.status,
      excuseReason: updated.excuseReason,
      penaltyAmount: updated.penaltyAmount,
      adminNote: updated.adminNote,
      updatedAt: updated.updatedAt,
    });

    await logAudit({
      action: 'meeting.attendee_update',
      actorId: req.body?.actorId || req.user?.discordId || 'system',
      actorName: req.body?.actorName || req.user?.username || 'Admin',
      metadata: { meetingId, discordId, changes: data, upserted: !existing },
    });

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * GET /api/meetings/stats/penalties
 * Thống kê tổng phạt và số lần vi phạm trong tháng của từng thành viên
 */
export const getMeetingPenaltyStats = async (req, res, next) => {
  try {
    const now = new Date();
    const year = req.query.year ? Number.parseInt(req.query.year, 10) : now.getFullYear();
    const month = req.query.month ? Number.parseInt(req.query.month, 10) : (now.getMonth() + 1);

    const startOfMonth = new Date(year, month - 1, 1);
    const endOfMonth = new Date(year, month, 0, 23, 59, 59, 999);

    const absents = await prisma.meetingAttendee.findMany({
      where: {
        createdAt: { gte: startOfMonth, lte: endOfMonth },
        OR: [
          { status: 'ABSENT' },
          { penaltyAmount: { gt: 0 } },
        ],
      },
      include: {
        meeting: {
          select: { id: true, title: true, scheduledAt: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const userStatsMap = new Map();
    let totalPenalty = 0;
    let totalViolations = 0;

    for (const item of absents) {
      totalPenalty += item.penaltyAmount;
      totalViolations += 1;

      const current = userStatsMap.get(item.discordId) || {
        discordId: item.discordId,
        discordName: item.discordName || null,
        discordAvatar: item.discordAvatar || null,
        totalPenalty: 0,
        violationCount: 0,
        records: [],
      };

      if (item.discordName) current.discordName = item.discordName;
      if (item.discordAvatar) current.discordAvatar = item.discordAvatar;
      current.totalPenalty += item.penaltyAmount;
      current.violationCount += 1;
      current.records.push({
        meetingId: item.meetingId,
        meetingTitle: item.meeting?.title || '',
        scheduledAt: item.meeting?.scheduledAt || null,
        penaltyAmount: item.penaltyAmount,
        penaltyReason: item.penaltyReason,
        adminNote: item.adminNote,
        createdAt: item.createdAt,
      });

      userStatsMap.set(item.discordId, current);
    }

    const users = Array.from(userStatsMap.values()).sort((a, b) => b.totalPenalty - a.totalPenalty);

    res.json({
      success: true,
      data: {
        month,
        year,
        totalPenalty,
        totalViolations,
        userCount: users.length,
        users,
      },
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/confirm
 * Discord Bot gọi khi user bấm [✅ Có thể họp]
 */
export const botConfirmMeeting = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const discordId = cleanString(req.body.discordId, { field: 'discordId', min: 1, max: 32 });
    const discordName = req.body.discordName ? cleanString(req.body.discordName, { max: 100 }) : null;
    const discordAvatar = req.body.discordAvatar ? cleanString(req.body.discordAvatar, { max: 255 }) : null;

    const meeting = await prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const updated = await prisma.meetingAttendee.upsert({
      where: { meetingId_discordId: { meetingId, discordId } },
      update: {
        status: 'CONFIRMED',
        ...(discordName ? { discordName } : {}),
        ...(discordAvatar ? { discordAvatar } : {}),
      },
      create: {
        meetingId,
        discordId,
        discordName,
        discordAvatar,
        status: 'CONFIRMED',
        penaltyAmount: 0,
        violationCountInMonth: 0,
      },
    });

    emit('meeting:attendee_updated', {
      meetingId,
      discordId,
      status: 'CONFIRMED',
      excuseReason: updated.excuseReason,
      penaltyAmount: updated.penaltyAmount,
      updatedAt: updated.updatedAt,
    });

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/excuse
 * Discord Bot gọi khi user gửi Modal [📝 Báo vắng • Lý do]
 */
export const botExcuseMeeting = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const discordId = cleanString(req.body.discordId, { field: 'discordId', min: 1, max: 32 });
    const excuseReason = cleanString(req.body.excuseReason, { field: 'excuseReason', min: 1, max: 1000, allowEmpty: false });
    const discordName = req.body.discordName ? cleanString(req.body.discordName, { max: 100 }) : null;
    const discordAvatar = req.body.discordAvatar ? cleanString(req.body.discordAvatar, { max: 255 }) : null;

    const meeting = await prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const now = new Date();
    const updated = await prisma.meetingAttendee.upsert({
      where: { meetingId_discordId: { meetingId, discordId } },
      update: {
        status: 'EXCUSED',
        excuseReason,
        excusedAt: now,
        penaltyAmount: 0,
        ...(discordName ? { discordName } : {}),
        ...(discordAvatar ? { discordAvatar } : {}),
      },
      create: {
        meetingId,
        discordId,
        discordName,
        discordAvatar,
        status: 'EXCUSED',
        excuseReason,
        excusedAt: now,
        penaltyAmount: 0,
        violationCountInMonth: 0,
      },
    });

    emit('meeting:attendee_updated', {
      meetingId,
      discordId,
      status: 'EXCUSED',
      excuseReason,
      penaltyAmount: 0,
      updatedAt: updated.updatedAt,
    });

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/checkin
 * Discord Bot gọi khi user bấm [✅ Điểm danh] hoặc tự động vào Voice trong giờ G + 5 phút
 */
export const botCheckinMeeting = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const discordId = cleanString(req.body.discordId, { field: 'discordId', min: 1, max: 32 });
    const discordName = req.body.discordName ? cleanString(req.body.discordName, { max: 100 }) : null;
    const discordAvatar = req.body.discordAvatar ? cleanString(req.body.discordAvatar, { max: 255 }) : null;
    const onlyRequired = req.body.onlyRequired === true;

    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      include: { attendees: true },
    });
    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const existing = meeting.attendees.find((a) => a.discordId === discordId);
    const requiredIds = extractUserIds(meeting.requiredUserIds);

    // Nếu điểm danh tự động từ sự kiện vào phòng Voice và cuộc họp có danh sách bắt buộc riêng,
    // chỉ tự động điểm danh những thành viên thuộc diện tham gia cuộc họp (tránh khách vãng lai làm nhiễu)
    if (onlyRequired && requiredIds.length > 0 && !existing && !requiredIds.includes(discordId)) {
      return res.json({ success: true, skipped: true, data: null });
    }

    if (existing?.status === 'ATTENDED') {
      return res.json({ success: true, alreadyAttended: true, data: existing });
    }

    const now = new Date();
    const updated = await prisma.meetingAttendee.upsert({
      where: { meetingId_discordId: { meetingId, discordId } },
      update: {
        status: 'ATTENDED',
        checkedInAt: now,
        penaltyAmount: 0,
        penaltyReason: null,
        violationCountInMonth: 0,
        ...(discordName ? { discordName } : {}),
        ...(discordAvatar ? { discordAvatar } : {}),
      },
      create: {
        meetingId,
        discordId,
        discordName,
        discordAvatar,
        status: 'ATTENDED',
        checkedInAt: now,
        penaltyAmount: 0,
        violationCountInMonth: 0,
      },
    });

    emit('meeting:attendee_updated', {
      meetingId,
      discordId,
      status: 'ATTENDED',
      checkedInAt: now,
      penaltyAmount: 0,
      updatedAt: updated.updatedAt,
    });

    res.json({ success: true, alreadyAttended: false, data: updated });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/checkin-bulk
 * Tự động điểm danh hàng loạt các thành viên đã có mặt sẵn trong kênh Voice lúc mở điểm danh (Giờ G)
 */
export const botCheckinBulkMeeting = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const rawMembers = Array.isArray(req.body.members) ? req.body.members.slice(0, 200) : [];

    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      include: { attendees: true },
    });
    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const requiredIds = new Set(extractUserIds(meeting.requiredUserIds));
    const existingByDiscordId = new Map(meeting.attendees.map((a) => [a.discordId, a]));
    const now = new Date();
    const checkedInIds = [];

    for (const raw of rawMembers) {
      const discordId = raw?.discordId ? cleanString(raw.discordId, { max: 32, allowEmpty: true }) : '';
      if (!discordId) continue;

      const existing = existingByDiscordId.get(discordId);
      if (requiredIds.size > 0 && !existing && !requiredIds.has(discordId)) {
        continue;
      }
      if (existing?.status === 'ATTENDED') {
        continue;
      }

      const discordName = raw.discordName ? cleanString(raw.discordName, { max: 100, allowEmpty: true }) : null;
      const discordAvatar = raw.discordAvatar ? cleanString(raw.discordAvatar, { max: 255, allowEmpty: true }) : null;

      const updated = await prisma.meetingAttendee.upsert({
        where: { meetingId_discordId: { meetingId, discordId } },
        update: {
          status: 'ATTENDED',
          checkedInAt: now,
          penaltyAmount: 0,
          penaltyReason: null,
          violationCountInMonth: 0,
          ...(discordName ? { discordName } : {}),
          ...(discordAvatar ? { discordAvatar } : {}),
        },
        create: {
          meetingId,
          discordId,
          discordName,
          discordAvatar,
          status: 'ATTENDED',
          checkedInAt: now,
          penaltyAmount: 0,
          violationCountInMonth: 0,
        },
      });

      checkedInIds.push(discordId);
      emit('meeting:attendee_updated', {
        meetingId,
        discordId,
        status: 'ATTENDED',
        checkedInAt: now,
        penaltyAmount: 0,
        updatedAt: updated.updatedAt,
      });
    }

    const refreshed = await prisma.meeting.findUnique({
      where: { id: meetingId },
      include: { attendees: true },
    });

    if (checkedInIds.length > 0 && refreshed) {
      emit('meeting:updated', refreshed);
    }

    res.json({
      success: true,
      data: {
        checkedInCount: checkedInIds.length,
        checkedInIds,
        meeting: refreshed,
      },
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/finalize-penalties
 * Sau giờ G + 5 phút, đánh dấu ABSENT các thành viên còn lại (PENDING hoặc CONFIRMED),
 * tính phạt lũy tiến (lần 1-2: defaultPenalty 100k, lần 3+: thirdPenalty 500k) và lưu DB.
 */
export const botFinalizePenalties = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const forceComplete = req.body.forceComplete === true;
    const result = await finalizePenaltiesInternal(meetingId, { forceComplete });

    if (!result) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    res.json({
      success: true,
      data: result,
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/update-message-ids
 * Cập nhật remindMessageId hoặc checkinMessageId khi Bot gửi tin nhắn Embed
 */
export const botUpdateMessageIds = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const meeting = await prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const data = {};
    if (req.body.remindMessageId !== undefined) {
      data.remindMessageId = req.body.remindMessageId ? cleanString(req.body.remindMessageId, { max: 32 }) : null;
    }
    if (req.body.checkinMessageId !== undefined) {
      data.checkinMessageId = req.body.checkinMessageId ? cleanString(req.body.checkinMessageId, { max: 32 }) : null;
    }
    if (req.body.summaryMessageId !== undefined) {
      data.summaryMessageId = req.body.summaryMessageId ? cleanString(req.body.summaryMessageId, { max: 32 }) : null;
    }
    if (req.body.remindDmSent !== undefined) {
      data.remindDmSent = cleanBoolean(req.body.remindDmSent);
    }
    if (req.body.status !== undefined) {
      data.status = cleanString(req.body.status, { max: 32 });
    }

    const updated = await prisma.meeting.update({
      where: { id: meetingId },
      data,
      include: { attendees: true },
    });

    emit('meeting:updated', updated);

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/recording-state
 * Cập nhật trạng thái thu âm giọng nói của Thư ký AI (IDLE | RECORDING | PROCESSING | COMPLETED)
 */
export const botUpdateRecordingState = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const existing = await prisma.meeting.findUnique({ where: { id: meetingId } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const data = {};
    if (req.body.recordingStatus !== undefined) {
      data.recordingStatus = cleanString(req.body.recordingStatus, { max: 32 });
    }
    if (req.body.startedAt !== undefined) {
      data.startedAt = req.body.startedAt ? cleanDate(req.body.startedAt, 'startedAt') : null;
    }
    if (req.body.endedAt !== undefined) {
      data.endedAt = req.body.endedAt ? cleanDate(req.body.endedAt, 'endedAt') : null;
    }
    if (req.body.summaryMessageId !== undefined) {
      data.summaryMessageId = req.body.summaryMessageId ? cleanString(req.body.summaryMessageId, { max: 32 }) : null;
    }

    const updated = await prisma.meeting.update({
      where: { id: meetingId },
      data,
      include: { attendees: true },
    });

    emit('meeting:updated', updated);
    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/transcript-segment
 * Lưu từng lượt nói vừa chép lời xong lên DB theo thời gian thực
 */
export const botAppendTranscriptSegment = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const rawSpeakerId = req.body.speakerId ?? req.body.discordId;
    const rawSpeakerName = req.body.speakerName ?? req.body.discordName ?? rawSpeakerId;
    const speakerId = cleanString(rawSpeakerId, { field: 'speakerId', min: 1, max: 32 });
    const speakerName = cleanString(rawSpeakerName, { field: 'speakerName', min: 1, max: 100 });
    const content = cleanString(req.body.content, { field: 'content', min: 1, max: 4000, allowEmpty: false });
    const startedAt = req.body.startedAt ? cleanDate(req.body.startedAt, 'startedAt') : new Date();
    const durationMs = cleanInteger(req.body.durationMs ?? 0, { field: 'durationMs', min: 0, max: 600_000, fallback: 0 });

    const existing = await prisma.meeting.findUnique({
      where: { id: meetingId },
      select: { id: true, transcriptText: true },
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const segment = await prisma.meetingTranscriptSegment.create({
      data: {
        meetingId,
        speakerId,
        speakerName,
        content,
        startedAt,
        durationMs,
      },
    });

    const formattedLine = formatTranscriptLine(segment);
    const nextTranscriptText = existing.transcriptText
      ? `${existing.transcriptText}\n${formattedLine}`
      : formattedLine;

    await prisma.meeting.update({
      where: { id: meetingId },
      data: { transcriptText: nextTranscriptText },
    });

    emit('meeting:transcript_segment', {
      meetingId,
      segment,
      formattedLine,
    });

    res.status(201).json({ success: true, data: segment });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/bot/complete-session
 * Kết thúc phiên họp: chốt phạt nếu chưa chốt, tổng hợp Biên Bản AI + xuất tài liệu Transcript .txt
 */
export const botCompleteMeetingSession = async (req, res, next) => {
  try {
    const meetingId = cleanId(req.body.meetingId, { field: 'meetingId' });
    const existing = await prisma.meeting.findUnique({
      where: { id: meetingId },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    // 1. Đảm bảo chốt vắng mặt & tiền phạt trước khi tạo biên bản
    if (!existing.penaltiesFinalized) {
      await finalizePenaltiesInternal(meetingId, { forceComplete: true });
    }

    const refreshed = await prisma.meeting.findUnique({
      where: { id: meetingId },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    const now = new Date();
    const endedAt = refreshed.endedAt || now;
    const segments = refreshed.transcriptSegments || [];
    const chronologicalText = segments.length > 0
      ? segments.map((seg) => formatTranscriptLine(seg)).filter(Boolean).join('\n')
      : (refreshed.transcriptText || '');

    const config = await prisma.guildConfig.findFirst().catch(() => null);
    const aiSummary = await buildAiMeetingMinutes({
      meeting: { ...refreshed, endedAt },
      attendees: refreshed.attendees,
      segments,
      config: config || {},
    });

    const transcriptDocument = formatTranscriptDocument({ ...refreshed, endedAt }, segments);

    const completedMeeting = await prisma.meeting.update({
      where: { id: meetingId },
      data: {
        status: 'COMPLETED',
        penaltiesFinalized: true,
        recordingStatus: 'COMPLETED',
        endedAt,
        aiSummary,
        transcriptText: chronologicalText || null,
      },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    emit('meeting:updated', completedMeeting);

    res.json({
      success: true,
      data: {
        meeting: completedMeeting,
        aiSummary,
        transcriptDocument,
        segmentsCount: segments.length,
      },
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/:id/summarize-ai
 * Tóm tắt cuộc họp bằng AI dựa trên thông tin cuộc họp, điểm danh, ghi chú và toàn bộ lời thoại Voice
 */
export const summarizeMeetingAi = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const meeting = await prisma.meeting.findUnique({
      where: { id },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    if (!meeting) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    const config = await prisma.guildConfig.findFirst().catch(() => null);
    const summaryText = await buildAiMeetingMinutes({
      meeting,
      attendees: meeting.attendees,
      segments: meeting.transcriptSegments || [],
      config: config || {},
    });

    const updated = await prisma.meeting.update({
      where: { id },
      data: { aiSummary: summaryText },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    emit('meeting:updated', updated);

    res.json({
      success: true,
      data: {
        id: updated.id,
        aiSummary: updated.aiSummary,
        meeting: updated,
      },
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/:id/end-session
 * Điều khiển kết thúc cuộc họp & xuất Biên Bản AI từ Web Dashboard
 * - Nếu Bot đang thu âm trực tiếp (RECORDING): phát tín hiệu STOP_REQUESTED để Bot rời Voice & đăng Discord
 * - Nếu không thu âm trực tiếp: chốt phạt & tổng hợp Biên Bản AI ngay lập tức
 */
export const endMeetingSession = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.meeting.findUnique({
      where: { id },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      return res.json({
        success: true,
        data: {
          awaitingBotFinalize: false,
          alreadyClosed: true,
          meeting: existing,
        },
      });
    }

    const actorId = req.body?.actorId || req.user?.discordId || 'system';
    const actorName = req.body?.actorName || req.user?.username || 'Admin';

    // Nếu Bot đang trực tiếp thu âm Voice, ra hiệu STOP_REQUESTED để Bot xả lời thoại & rời kênh sạch sẽ
    if (existing.recordingStatus === 'RECORDING') {
      const updated = await prisma.meeting.update({
        where: { id },
        data: { recordingStatus: 'STOP_REQUESTED' },
        include: {
          attendees: true,
          transcriptSegments: { orderBy: { startedAt: 'asc' } },
        },
      });

      emit('meeting:updated', updated);

      await logAudit({
        action: 'meeting.end_session_requested',
        actorId,
        actorName,
        metadata: { id, title: updated.title },
      });

      return res.json({
        success: true,
        data: {
          awaitingBotFinalize: true,
          meeting: updated,
        },
      });
    }

    if (!existing.penaltiesFinalized) {
      await finalizePenaltiesInternal(id, { forceComplete: true });
    }

    const refreshed = await prisma.meeting.findUnique({
      where: { id },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    const endedAt = refreshed.endedAt || new Date();
    const segments = refreshed.transcriptSegments || [];
    const chronologicalText = segments.length > 0
      ? segments.map((seg) => formatTranscriptLine(seg)).filter(Boolean).join('\n')
      : (refreshed.transcriptText || '');

    const config = await prisma.guildConfig.findFirst().catch(() => null);
    const aiSummary = await buildAiMeetingMinutes({
      meeting: { ...refreshed, endedAt },
      attendees: refreshed.attendees,
      segments,
      config: config || {},
    });

    const completedMeeting = await prisma.meeting.update({
      where: { id },
      data: {
        status: 'COMPLETED',
        penaltiesFinalized: true,
        recordingStatus: 'COMPLETED',
        endedAt,
        aiSummary,
        transcriptText: chronologicalText || null,
      },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    emit('meeting:updated', completedMeeting);

    await logAudit({
      action: 'meeting.end_session',
      actorId,
      actorName,
      metadata: { id, title: completedMeeting.title, segmentsCount: segments.length },
    });

    res.json({
      success: true,
      data: {
        awaitingBotFinalize: false,
        meeting: completedMeeting,
        aiSummary,
      },
    });
  } catch (error) { next(error); }
};

/**
 * POST /api/meetings/:id/cancel
 * Hủy lịch họp (không tính phạt vắng mặt & xóa các khoản phạt đang gắn nếu có)
 */
export const cancelMeeting = async (req, res, next) => {
  try {
    const id = cleanId(req.params.id, { field: 'id' });
    const existing = await prisma.meeting.findUnique({
      where: { id },
      include: { attendees: true },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cuộc họp' });
    }

    if (existing.status === 'COMPLETED') {
      return res.status(400).json({ success: false, message: 'Cuộc họp đã hoàn thành, không thể hủy' });
    }

    const reason = req.body?.reason
      ? cleanString(req.body.reason, { field: 'reason', max: 500, allowEmpty: true })
      : '';

    await prisma.meetingAttendee.updateMany({
      where: { meetingId: id },
      data: {
        penaltyAmount: 0,
        penaltyReason: null,
        violationCountInMonth: 0,
      },
    });

    const nextNotes = reason
      ? (existing.notes ? `${existing.notes}\n[Hủy cuộc họp] ${reason}` : `[Hủy cuộc họp] ${reason}`)
      : existing.notes;

    const updated = await prisma.meeting.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        recordingStatus: 'IDLE',
        penaltiesFinalized: true,
        endedAt: existing.endedAt || new Date(),
        ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
      },
      include: {
        attendees: true,
        transcriptSegments: { orderBy: { startedAt: 'asc' } },
      },
    });

    emit('meeting:updated', updated);

    await logAudit({
      action: 'meeting.cancel',
      actorId: req.body?.actorId || req.user?.discordId || 'system',
      actorName: req.body?.actorName || req.user?.username || 'Admin',
      metadata: { id, title: updated.title, reason: reason || null },
    });

    res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};
