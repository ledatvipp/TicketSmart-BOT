// Hằng số + hàm tiện ích cho tính năng Cuộc họp & Thư ký AI.

export const MEETING_STATUS = {
  SCHEDULED: { label: 'Đã lên lịch', badge: 'badge-brand' },
  NOTIFIED: { label: 'Đã thông báo', badge: 'badge-yellow' },
  REMINDED: { label: 'Đã nhắc', badge: 'badge-yellow' },
  IN_PROGRESS: { label: 'Đang họp', badge: 'badge-green' },
  ACTIVE: { label: 'Đang diễn ra', badge: 'badge-green' },
  COMPLETED: { label: 'Hoàn thành', badge: 'badge-gray' },
  CANCELLED: { label: 'Đã hủy', badge: 'badge-red' },
};

export const RECORDING_STATUS = {
  IDLE: { label: 'Chờ vào phòng', badge: 'badge-gray' },
  RECORDING: { label: '🔴 Đang thu âm AI', badge: 'badge-red' },
  STOP_REQUESTED: { label: '⏳ Đang đóng phiên & xuất biên bản…', badge: 'badge-yellow' },
  PROCESSING: { label: 'Đang tổng hợp AI…', badge: 'badge-yellow' },
  COMPLETED: { label: 'Đã xuất biên bản AI', badge: 'badge-green' },
};

export const ATTENDEE_STATUS = {
  PENDING: { label: 'Chờ phản hồi', badge: 'badge-gray' },
  CONFIRMED: { label: 'Xác nhận', badge: 'badge-brand' },
  EXCUSED: { label: 'Xin phép', badge: 'badge-yellow' },
  ATTENDED: { label: 'Có mặt', badge: 'badge-green' },
  ABSENT: { label: 'Vắng', badge: 'badge-red' },
};

export const MEETING_STATUS_FILTERS = [
  { value: 'ALL', label: 'Tất cả trạng thái' },
  { value: 'SCHEDULED', label: 'Đã lên lịch' },
  { value: 'NOTIFIED', label: 'Đã thông báo' },
  { value: 'IN_PROGRESS', label: 'Đang họp' },
  { value: 'COMPLETED', label: 'Hoàn thành' },
  { value: 'CANCELLED', label: 'Đã hủy' },
];

export const meetingStatusMeta = (status) => MEETING_STATUS[status] || { label: status || '—', badge: 'badge-gray' };
export const recordingStatusMeta = (status) => RECORDING_STATUS[status] || RECORDING_STATUS.IDLE;
export const attendeeStatusMeta = (status) => ATTENDEE_STATUS[status] || { label: status || '—', badge: 'badge-gray' };

const DISCORD_ID_RE = /^\d{15,22}$/;
const DISCORD_VOICE_URL_RE = /^https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(\d{15,22})\/(\d{15,22})/i;

export const isDiscordId = (value) => DISCORD_ID_RE.test(String(value ?? '').trim());

export function extractVoiceChannelIdFromUrl(url) {
  const m = DISCORD_VOICE_URL_RE.exec(String(url ?? '').trim());
  return m ? m[2] : '';
}

/** Tách textarea/CSV thành { ids (duy nhất), invalid } — mỗi dòng hoặc ngăn cách bởi , ; khoảng trắng. */
export function parseDiscordIds(text) {
  const tokens = String(text ?? '').split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
  const unique = [...new Set(tokens)];
  return { ids: unique.filter(isDiscordId), invalid: unique.filter((item) => !isDiscordId(item)) };
}

/** requiredUserIds lưu trong DB dạng chuỗi JSON mảng; parse an toàn, fallback sang attendees. */
export function meetingUserIds(meeting) {
  let ids = [];
  try {
    const parsed = JSON.parse(meeting?.requiredUserIds || '[]');
    if (Array.isArray(parsed)) ids = parsed.map(String);
  } catch { /* chuỗi không phải JSON → bỏ qua */ }
  if (!ids.length) ids = (meeting?.attendees || []).map((item) => item.discordId);
  return [...new Set(ids)];
}

const pad = (n) => String(n).padStart(2, '0');

/** ISO (UTC) -> giá trị cho <input type="datetime-local"> theo múi giờ máy người dùng. */
export function isoToLocalInput(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Giá trị datetime-local (giờ local) -> ISO UTC; chuỗi rỗng/sai trả về null. */
export function localInputToIso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Đầu/cuối ngày (giờ local) của chuỗi YYYY-MM-DD từ <input type="date"> -> ISO. */
export function dayBoundIso(dateText, end = false) {
  if (!dateText) return undefined;
  const date = new Date(`${dateText}T${end ? '23:59:59.999' : '00:00:00.000'}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Thống kê điểm danh: có mặt / xin phép / vắng / chờ (PENDING + CONFIRMED). */
export function attendanceSummary(attendees = []) {
  const summary = { present: 0, excused: 0, absent: 0, pending: 0, total: attendees.length };
  for (const item of attendees) {
    if (item.status === 'ATTENDED') summary.present += 1;
    else if (item.status === 'EXCUSED') summary.excused += 1;
    else if (item.status === 'ABSENT') summary.absent += 1;
    else summary.pending += 1;
  }
  return summary;
}

/** Chỉ cho phép link http/https khi render href (chống javascript:). */
export function safeHttpUrl(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
}

export const avatarUrl = (value) => safeHttpUrl(value);
export const initialOf = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
