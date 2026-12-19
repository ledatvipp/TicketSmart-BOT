import { createSafeRouter } from '../security/router.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  listMeetings,
  getMeeting,
  createMeeting,
  updateMeeting,
  deleteMeeting,
  updateAttendee,
  getMeetingPenaltyStats,
  endMeetingSession,
  cancelMeeting,
  botConfirmMeeting,
  botExcuseMeeting,
  botCheckinMeeting,
  botCheckinBulkMeeting,
  botFinalizePenalties,
  botUpdateMessageIds,
  botUpdateRecordingState,
  botAppendTranscriptSegment,
  botCompleteMeetingSession,
  summarizeMeetingAi,
} from '../controllers/meetingsController.js';

const router = createSafeRouter();

// Thống kê tiền phạt tháng (Đăng ký trước /:id để tránh xung đột route param)
router.get('/stats/penalties', botOrAuth, getMeetingPenaltyStats);

// Endpoints tương tác từ Discord Bot (Đăng ký trước /:id)
router.post('/bot/confirm', botOrAuth, botConfirmMeeting);
router.post('/bot/excuse', botOrAuth, botExcuseMeeting);
router.post('/bot/checkin', botOrAuth, botCheckinMeeting);
router.post('/bot/checkin-bulk', botOrAuth, botCheckinBulkMeeting);
router.post('/bot/finalize-penalties', botOrAuth, botFinalizePenalties);
router.post('/bot/update-message-ids', botOrAuth, botUpdateMessageIds);
router.post('/bot/recording-state', botOrAuth, botUpdateRecordingState);
router.post('/bot/transcript-segment', botOrAuth, botAppendTranscriptSegment);
router.post('/bot/complete-session', botOrAuth, botCompleteMeetingSession);

// CRUD Cuộc họp
router.get('/', botOrAuth, listMeetings);
router.post('/', botOrAuth, requireAdmin, createMeeting);
router.get('/:id', botOrAuth, getMeeting);
router.put('/:id', botOrAuth, requireAdmin, updateMeeting);
router.delete('/:id', botOrAuth, requireAdmin, deleteMeeting);

// Quản lý Attendees & Trợ lý AI & Điều khiển phiên họp
router.patch('/:id/attendees/:discordId', botOrAuth, requireAdmin, updateAttendee);
router.post('/:id/summarize-ai', botOrAuth, requireAdmin, summarizeMeetingAi);
router.post('/:id/end-session', botOrAuth, requireAdmin, endMeetingSession);
router.post('/:id/cancel', botOrAuth, requireAdmin, cancelMeeting);

export default router;
