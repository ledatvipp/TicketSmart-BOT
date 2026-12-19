import { createSafeRouter } from '../security/router.js';
import { appendMessages, getMessages, addInternalMessage } from '../controllers/messageController.js';
import { requireAuth } from '../middleware/auth.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotSecret } from '../middleware/botAuth.js';
import { requirePermission, requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();
router.post('/internal', botOrAuth, requirePermissionOrBot('ticket.note'), addInternalMessage);
router.post('/', requireBotSecret, appendMessages);
router.get('/', requireAuth, requirePermission('ticket.view'), getMessages);
export default router;
