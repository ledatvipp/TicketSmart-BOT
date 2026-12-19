import { createSafeRouter } from '../security/router.js';
import { acknowledgeAutoAction, runAutoActions, approvedAdminReply } from '../controllers/autoActionsController.js';
import { requireBotSecret } from '../middleware/botAuth.js';

const router = createSafeRouter();
router.post('/run', requireBotSecret, runAutoActions);
router.get('/admin-reply/:draftId', requireBotSecret, approvedAdminReply);
router.post('/:id/ack', requireBotSecret, acknowledgeAutoAction);
export default router;
