import { createSafeRouter } from '../security/router.js';
import { requireAuth } from '../middleware/auth.js';
import {
  getNotifications, getUnreadCount, postMarkRead, postMarkAllRead, deleteNotification,
} from '../controllers/notificationsController.js';

const router = createSafeRouter();
router.use(requireAuth);
router.get('/', getNotifications);
router.get('/unread-count', getUnreadCount);
router.post('/read', postMarkRead);
router.post('/read-all', postMarkAllRead);
router.delete('/:id', deleteNotification);

export default router;
