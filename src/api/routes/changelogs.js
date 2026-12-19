import { createSafeRouter } from '../security/router.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireAdmin } from '../middleware/auth.js';
import {
  listChangelogs,
  getChangelog,
  createChangelog,
  updateChangelog,
  deleteChangelog,
  publishChangelog,
  refineChangelogAi,
  recordBotChangelog,
  synthesizeBroadcastAi,
  broadcastChangelog,
  togglePinChangelog,
  scheduleBroadcastChangelog,
  runDueScheduledChangelogs,
  publishScheduledChangelogNow,
  rescheduleChangelog,
  getChangelogStats,
  sendReminderNow,
  getScheduleConfig,
  updateScheduleConfig,
} from '../controllers/changelogsController.js';

const router = createSafeRouter();

// Thống kê & Cấu hình lịch nhắc nhở 3 ngày + Phát sóng hẹn giờ (Đăng ký trước /:id)
router.get('/stats', botOrAuth, getChangelogStats);
router.get('/schedule/config', botOrAuth, getScheduleConfig);
router.put('/schedule/config', botOrAuth, requireAdmin, updateScheduleConfig);
router.post('/schedule/remind-now', botOrAuth, requireAdmin, sendReminderNow);
router.post('/schedule-broadcast', botOrAuth, requireAdmin, scheduleBroadcastChangelog);
router.post('/schedule/run-due', botOrAuth, requireAdmin, runDueScheduledChangelogs);

// Bot Modal record/patch & Broadcast Studio (AI Summary + Broadcast kèm Banner)
router.post('/bot/record', botOrAuth, requireAdmin, recordBotChangelog);
router.post('/ai-summary', botOrAuth, requireAdmin, synthesizeBroadcastAi);
router.post('/broadcast', botOrAuth, requireAdmin, broadcastChangelog);

// CRUD Changelogs
router.get('/', botOrAuth, listChangelogs);
router.post('/', botOrAuth, requireAdmin, createChangelog);
router.get('/:id', botOrAuth, getChangelog);
router.put('/:id', botOrAuth, requireAdmin, updateChangelog);
router.delete('/:id', botOrAuth, requireAdmin, deleteChangelog);

// Xuất bản sang Discord, Ghim, Phát ngay, Đổi giờ hẹn & Trợ lý AI
router.post('/:id/publish', botOrAuth, requireAdmin, publishChangelog);
router.post('/:id/pin', botOrAuth, requireAdmin, togglePinChangelog);
router.post('/:id/publish-now', botOrAuth, requireAdmin, publishScheduledChangelogNow);
router.post('/:id/reschedule', botOrAuth, requireAdmin, rescheduleChangelog);
router.post('/:id/ai-refine', botOrAuth, requireAdmin, refineChangelogAi);

export default router;
