import { stripThinkingTags } from './aiChangelogService.js';

export function summarizeMeetingFallback(meeting, attendees = []) {
  const attended = attendees.filter((a) => a.status === 'ATTENDED');
  const excused = attendees.filter((a) => a.status === 'EXCUSED');
  const absent = attendees.filter((a) => a.status === 'ABSENT');
  const totalFine = absent.reduce((sum, a) => sum + (a.penaltyAmount || 0), 0);

  const sections = [
    `# 📋 Biên Bản Cuộc Họp: ${meeting.title}`,
    `**Thời gian**: ${new Date(meeting.scheduledAt).toLocaleString('vi-VN')}`,
    `**Tổng số thành viên**: ${attendees.length}`,
    `- ✅ Có mặt (${attended.length}): ${attended.map((a) => a.discordName || a.discordId).join(', ') || 'Không có'}`,
    `- 📝 Báo vắng (${excused.length}): ${excused.map((a) => `${a.discordName || a.discordId} (${a.excuseReason || 'Không rõ'})`).join(', ') || 'Không có'}`,
    `- ⚠️ Vắng không phép (${absent.length}): ${absent.map((a) => `${a.discordName || a.discordId} (Phạt: ${(a.penaltyAmount || 0).toLocaleString('vi-VN')}đ)`).join(', ') || 'Không có'}`,
    `**Tổng tiền phạt ghi nhận**: ${totalFine.toLocaleString('vi-VN')} VNĐ`,
  ];

  return stripThinkingTags(sections.join('\n\n'));
}
