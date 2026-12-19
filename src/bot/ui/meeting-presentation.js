// ========================
// Meeting Presentation UI Helper
// discord.js v14 Embeds & Action Rows cho Hệ thống Cuộc họp & Thư ký AI
// ========================

import {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from 'discord.js';

/**
 * Định dạng tiền tệ VNĐ (ví dụ: 100.000đ)
 */
export function formatCurrency(amount) {
  const num = Number(amount) || 0;
  return `${num.toLocaleString('vi-VN')}đ`;
}

/**
 * Định dạng ngày theo giờ Bangkok (ICT / GMT+7): DD/MM/YYYY
 */
export function formatBangkokDate(date) {
  if (!date) return '';
  const d = new Date(date);
  return d.toLocaleDateString('vi-VN', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * Định dạng giờ theo giờ Bangkok (ICT / GMT+7): HH:mm
 */
export function formatBangkokTime(date) {
  if (!date) return '';
  const d = new Date(date);
  return d.toLocaleTimeString('vi-VN', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/**
 * Định dạng ngày giờ đầy đủ theo giờ Bangkok: HH:mm • DD/MM/YYYY
 */
export function formatBangkokDateTime(date) {
  if (!date) return '';
  return `${formatBangkokTime(date)} • ${formatBangkokDate(date)}`;
}

/**
 * Trích xuất danh sách User ID từ trường requiredUserIds (JSON string hoặc Array)
 */
export function parseUserIds(input) {
  if (!input) return [];
  if (Array.isArray(input)) return input;
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return input.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

/**
 * GIAI ĐOẠN 1: Thông báo trước giờ G (Trước thời gian họp)
 */
export function buildStage1Presentation(meeting, options = {}) {
  const { isDm = false } = options;
  const attendees = Array.isArray(meeting.attendees) ? meeting.attendees : [];
  const scheduledDate = new Date(meeting.scheduledAt);
  const timeFormatted = formatBangkokTime(scheduledDate);
  const dateFormatted = formatBangkokDate(scheduledDate);

  const confirmed = attendees.filter((a) => a.status === 'CONFIRMED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const pending = attendees.filter((a) => a.status === 'PENDING');

  const confirmedText = confirmed.length > 0
    ? confirmed.map((a) => `<@${a.discordId}>`).join(', ')
    : '*Chưa có ai xác nhận*';

  const pendingText = pending.length > 0
    ? pending.map((a) => `<@${a.discordId}>`).join(', ')
    : '*Không có ai*';

  const excusedText = excused.length > 0
    ? excused.map((a) => {
        const reason = a.excuseReason ? `: *${a.excuseReason}*` : '';
        return `<@${a.discordId}>${reason}`;
      }).join('\n')
    : '*Không có ai*';

  const aiLine = meeting.recordVoice !== false && meeting.voiceChannelId
    ? '\n🤖 *Thư ký AI sẽ tự động vào phòng Voice điểm danh & ghi biên bản khi đến giờ.*'
    : '';

  const embed = new EmbedBuilder()
    .setTitle(`📅 ${meeting.title || 'Cuộc họp'} • ${dateFormatted}`)
    .setColor(0x3498DB)
    .setDescription(
      `🕒 **${timeFormatted}** • Giờ Bangkok\n` +
      `🎙️ Vào **[phòng họp](${meeting.voiceUrl || '#'})**\n` +
      `💬 Bạn có thể tham gia? Báo vắng kèm lý do trước **${timeFormatted}**.` +
      aiLine
    )
    .addFields(
      {
        name: `🟢 Có thể tham gia (${confirmed.length})`,
        value: confirmedText.length > 1024 ? `${confirmedText.slice(0, 1020)}...` : confirmedText,
        inline: false,
      },
      {
        name: `🟡 Chưa phản hồi (${pending.length})`,
        value: pendingText.length > 1024 ? `${pendingText.slice(0, 1020)}...` : pendingText,
        inline: false,
      },
      {
        name: `🔴 Báo vắng (${excused.length})`,
        value: excusedText.length > 1024 ? `${excusedText.slice(0, 1020)}...` : excusedText,
        inline: false,
      }
    )
    .setFooter({
      text: isDm
        ? 'Tin nhắn nhắc nhở riêng • Hệ thống Điểm danh Cuộc họp'
        : 'Hệ thống Quản lý Cuộc họp & Thư ký AI • Discord Bot',
    })
    .setTimestamp(scheduledDate);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`meeting_confirm:${meeting.id}`)
      .setLabel('Có thể tham gia')
      .setStyle(ButtonStyle.Success)
      .setEmoji('✅'),
    new ButtonBuilder()
      .setCustomId(`meeting_absent:${meeting.id}`)
      .setLabel('Báo vắng')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('📝')
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

/**
 * GIAI ĐOẠN 2: Đến giờ G (Vào giờ họp, tự động điểm danh Voice & Thư ký AI ghi biên bản)
 */
export function buildStage2Presentation(meeting, options = {}) {
  const checkinClosed = Boolean(options.checkinClosed || meeting.penaltiesFinalized);
  const attendees = Array.isArray(meeting.attendees) ? meeting.attendees : [];
  const scheduledDate = new Date(meeting.scheduledAt);
  const deadlineDate = meeting.attendanceDeadline
    ? new Date(meeting.attendanceDeadline)
    : new Date(scheduledDate.getTime() + 5 * 60 * 1000);

  const deadlineFormatted = formatBangkokTime(deadlineDate);
  const dateFormatted = formatBangkokDate(scheduledDate);

  const attended = attendees.filter((a) => a.status === 'ATTENDED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const notAttended = attendees.filter((a) => a.status === 'PENDING' || a.status === 'CONFIRMED' || a.status === 'ABSENT');

  const defaultPenaltyStr = formatCurrency(meeting.defaultPenalty || 100000);
  const thirdPenaltyStr = formatCurrency(meeting.thirdPenalty || 500000);

  const attendedText = attended.length > 0
    ? attended.map((a) => `<@${a.discordId}>`).join(', ')
    : '*Chưa có ai điểm danh*';

  const notAttendedText = notAttended.length > 0
    ? notAttended.map((a) => `<@${a.discordId}>`).join(', ')
    : '*Tất cả đã điểm danh hoặc báo vắng*';

  const excusedText = excused.length > 0
    ? excused.map((a) => {
        const reason = a.excuseReason ? `: *${a.excuseReason}*` : '';
        return `<@${a.discordId}>${reason}`;
      }).join('\n')
    : '*Không có ai*';

  const hasVoiceAi = meeting.recordVoice !== false && Boolean(meeting.voiceChannelId);
  const segmentsCount = Number(options.segmentsCount ?? meeting.transcriptSegments?.length ?? 0) || 0;
  const lastSpeakerName = String(options.lastSpeakerName || '').trim();

  const descLines = [
    checkinClosed
      ? `🔒 **Đã khóa sổ điểm danh lúc ${deadlineFormatted}** • Cuộc họp đang diễn ra tại **[phòng họp](${meeting.voiceUrl || '#'})**.`
      : `🎙️ Vào **[phòng họp](${meeting.voiceUrl || '#'})** — hệ thống **tự động điểm danh ngay khi vào Voice** (hoặc bấm nút bên dưới).`,
  ];

  if (!checkinClosed) {
    descLines.push(`⏰ Hạn điểm danh trước **${deadlineFormatted}** • Giờ Bangkok`);
    descLines.push(`⚠️ **Vắng không phép:** ${defaultPenaltyStr} | **Lần thứ 3 trong tháng:** ${thirdPenaltyStr}`);
  }
  if (hasVoiceAi) {
    if (segmentsCount > 0) {
      const speakerTail = lastSpeakerName ? ` *(vừa phát biểu: ${lastSpeakerName})*` : '';
      descLines.push(`🔴 **Thư ký AI đang ghi nhận lời thoại** • Đã chép lời: **${segmentsCount}** lượt nói${speakerTail}`);
    } else {
      descLines.push('🔴 **Thư ký AI đang ghi nhận lời thoại** *(tự kết thúc nếu phòng trống quá 3 phút)*');
    }
  }

  const embed = new EmbedBuilder()
    .setTitle(`🎙️ ${checkinClosed ? 'Đang họp trực tuyến' : 'Mời vào voice • Điểm danh'} • ${dateFormatted}`)
    .setColor(checkinClosed ? 0x9B59B6 : 0xE67E22)
    .setDescription(descLines.join('\n'))
    .addFields(
      {
        name: `🔵 Đã điểm danh (${attended.length})`,
        value: attendedText.length > 1024 ? `${attendedText.slice(0, 1020)}...` : attendedText,
        inline: false,
      },
      {
        name: `${checkinClosed ? '❌ Vắng không phép' : '⏳ Chưa điểm danh'} (${notAttended.length})`,
        value: notAttendedText.length > 1024 ? `${notAttendedText.slice(0, 1020)}...` : notAttendedText,
        inline: false,
      },
      {
        name: `🔴 Báo vắng có phép (${excused.length})`,
        value: excusedText.length > 1024 ? `${excusedText.slice(0, 1020)}...` : excusedText,
        inline: false,
      }
    )
    .setFooter({
      text: hasVoiceAi
        ? 'Chủ trì bấm [Kết thúc họp & Xuất Biên Bản AI] khi họp xong'
        : 'Vui lòng tham gia đúng phòng thoại trước khi bấm Điểm danh!',
    })
    .setTimestamp(deadlineDate);

  const buttons = [];

  if (!checkinClosed) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`meeting_checkin:${meeting.id}`)
        .setLabel('Điểm danh phòng họp')
        .setStyle(ButtonStyle.Primary)
        .setEmoji('🎙️')
    );
  }

  if (meeting.voiceUrl && /^https?:\/\//i.test(meeting.voiceUrl)) {
    buttons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setURL(meeting.voiceUrl)
        .setLabel('Vào phòng họp')
        .setEmoji('🔊')
    );
  }

  if (hasVoiceAi && meeting.status !== 'COMPLETED') {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`meeting_end:${meeting.id}`)
        .setLabel('Kết thúc họp & Xuất Biên Bản AI')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🛑')
    );
  }

  const components = buttons.length > 0
    ? [new ActionRowBuilder().addComponents(buttons)]
    : [];

  return {
    embeds: [embed],
    components,
  };
}

/**
 * EMBED TỔNG KẾT ĐIỂM DANH & XỬ PHẠT (Sau G + 5 phút)
 */
export function buildFinalSummaryPresentation(meeting, options = {}) {
  const attendees = Array.isArray(meeting.attendees) ? meeting.attendees : [];
  const scheduledDate = new Date(meeting.scheduledAt);
  const dateTimeFormatted = formatBangkokDateTime(scheduledDate);

  const attended = attendees.filter((a) => a.status === 'ATTENDED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const absent = attendees.filter((a) => a.status === 'ABSENT');

  const totalPenalties = absent.reduce((sum, a) => sum + (a.penaltyAmount || 0), 0);

  const attendedText = attended.length > 0
    ? attended.map((a) => `<@${a.discordId}>`).join(', ')
    : '*Không có ai tham gia*';

  const excusedText = excused.length > 0
    ? excused.map((a) => {
        const reason = a.excuseReason ? ` (Lý do: *${a.excuseReason}*)` : '';
        return `<@${a.discordId}>${reason}`;
      }).join('\n')
    : '*Không có ai*';

  const absentText = absent.length > 0
    ? absent.map((a) => {
        const count = a.violationCountInMonth || 1;
        const penaltyStr = formatCurrency(a.penaltyAmount || meeting.defaultPenalty || 100000);
        return `<@${a.discordId}> • Vi phạm lần ${count} trong tháng (Phạt ${penaltyStr})`;
      }).join('\n')
    : '*Không có ai vắng mặt không phép 🎉*';

  const stillRecording = meeting.recordVoice !== false && Boolean(meeting.voiceChannelId) && meeting.status !== 'COMPLETED';

  const embed = new EmbedBuilder()
    .setTitle(`📋 Tổng Kết Điểm Danh • ${meeting.title || 'Cuộc họp'}`)
    .setColor(absent.length > 0 ? 0xE74C3C : 0x2ECC71)
    .setDescription(
      `🕒 **Thời gian họp:** ${dateTimeFormatted} • Giờ Bangkok\n` +
      `🎙️ **Phòng họp:** [Vào voice](${meeting.voiceUrl || '#'})\n` +
      `📊 **Tổng tiền phạt vi phạm:** **${formatCurrency(totalPenalties)}**` +
      (stillRecording ? '\n🔴 *Thư ký AI vẫn đang tiếp tục nghe & ghi biên bản cho đến khi kết thúc cuộc họp.*' : '')
    )
    .addFields(
      {
        name: `🔵 Đã có mặt (${attended.length})`,
        value: attendedText.length > 1024 ? `${attendedText.slice(0, 1020)}...` : attendedText,
        inline: false,
      },
      {
        name: `🔴 Báo vắng có phép (${excused.length})`,
        value: excusedText.length > 1024 ? `${excusedText.slice(0, 1020)}...` : excusedText,
        inline: false,
      },
      {
        name: `❌ Vắng mặt không phép (${absent.length})`,
        value: absentText.length > 1024 ? `${absentText.slice(0, 1020)}...` : absentText,
        inline: false,
      }
    )
    .setFooter({
      text: stillRecording
        ? 'Điểm danh đã khóa • Biên bản AI sẽ được xuất ngay khi cuộc họp kết thúc'
        : 'Cuộc họp đã kết thúc • Dữ liệu vi phạm đã được đồng bộ lên hệ thống',
    })
    .setTimestamp();

  return {
    embeds: [embed],
    components: [],
  };
}

/**
 * EMBED BIÊN BẢN CUỘC HỌP AI (Khi bấm Kết thúc họp hoặc phòng trống quá 3 phút)
 */
export function buildMeetingMinutesPresentation(meeting, options = {}) {
  const {
    aiSummary = meeting?.aiSummary || '',
    segmentsCount = 0,
    endedReason = '',
  } = options;

  const attendees = Array.isArray(meeting?.attendees) ? meeting.attendees : [];
  const attended = attendees.filter((a) => a.status === 'ATTENDED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const absent = attendees.filter((a) => a.status === 'ABSENT');
  const totalPenalties = absent.reduce((sum, a) => sum + (a.penaltyAmount || 0), 0);

  const summaryClean = String(aiSummary || '').trim() || '*Không có nội dung biên bản.*';
  const maxDesc = 3900;
  const description = summaryClean.length > maxDesc
    ? `${summaryClean.slice(0, maxDesc - 60)}\n\n*(…Xem đầy đủ chi tiết trên Web Dashboard & tệp đính kèm)*`
    : summaryClean;

  const embed = new EmbedBuilder()
    .setTitle(`📑 Biên Bản Cuộc Họp AI • ${meeting?.title || 'Cuộc họp nội bộ'}`)
    .setColor(0x00B894)
    .setDescription(description)
    .addFields(
      {
        name: '👥 Điểm danh',
        value: `🔵 Có mặt: **${attended.length}** • 🔴 Có phép: **${excused.length}** • ❌ Vắng: **${absent.length}**`,
        inline: true,
      },
      {
        name: '🎙️ Dữ liệu lời thoại',
        value: `**${segmentsCount}** lượt phát biểu`,
        inline: true,
      },
      {
        name: '💰 Tổng tiền phạt',
        value: `**${formatCurrency(totalPenalties)}**`,
        inline: true,
      }
    )
    .setFooter({
      text: `Thư ký AI IS7MC${endedReason ? ` • ${endedReason}` : ''} • Tệp lời thoại .txt đính kèm bên dưới`,
    })
    .setTimestamp(meeting?.endedAt ? new Date(meeting.endedAt) : new Date());

  return {
    embeds: [embed],
    components: [],
  };
}

/**
 * EMBED THÔNG BÁO HỦY LỊCH HỌP (Gỡ sạch các nút tương tác cũ)
 */
export function buildCancelledMeetingPresentation(meeting, options = {}) {
  const { reason = '', cancelledBy = '' } = options;
  const scheduledStr = meeting?.scheduledAt ? formatBangkokDateTime(meeting.scheduledAt) : 'Chưa rõ';

  const descParts = [
    `🕒 **Lịch cũ:** ${scheduledStr} • Giờ Bangkok`,
    `🛡️ **Điểm danh & Xử phạt:** Đã hủy toàn bộ (không tính vi phạm / tiền phạt).`,
  ];
  if (reason) descParts.push(`📝 **Lý do hủy:** ${reason}`);
  if (cancelledBy) descParts.push(`👤 **Người thực hiện:** ${cancelledBy}`);

  const embed = new EmbedBuilder()
    .setTitle(`🚫 Đã Hủy Lịch Họp • ${meeting?.title || 'Cuộc họp'}`)
    .setColor(0x95A5A6)
    .setDescription(descParts.join('\n'))
    .setFooter({ text: 'Hệ thống Quản lý Cuộc họp • Lịch họp đã được hủy' })
    .setTimestamp();

  return {
    embeds: [embed],
    components: [],
  };
}
