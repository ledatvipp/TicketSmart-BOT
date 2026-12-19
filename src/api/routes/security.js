import { createSafeRouter } from '../security/router.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import {
  getSecurityOverview, getSecurityEvents, getAllSessions, revokeAnySession,
} from '../controllers/securityController.js';

const router = createSafeRouter();
router.use(requireAuth, requireAdmin);
router.get('/overview', getSecurityOverview);
router.get('/events', getSecurityEvents);
router.get('/sessions', getAllSessions);
router.delete('/sessions/:id', revokeAnySession);

export default router;
