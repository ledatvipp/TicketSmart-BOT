import { createSafeRouter } from '../security/router.js';
import { listFaqs, getFaq, createFaq, updateFaq, deleteFaq, findSimilarTickets } from '../controllers/faqController.js';
import { requireAuth } from '../middleware/auth.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { requirePermission, requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();
router.get('/similar/:id', requireAuth, requirePermission('faq.view'), findSimilarTickets);
router.get('/', botOrAuth, requirePermissionOrBot('faq.view'), listFaqs);
router.get('/:id', botOrAuth, requirePermissionOrBot('faq.view'), getFaq);
router.post('/', botOrAuth, requirePermissionOrBot('faq.manage'), requireBotAdminClaim, createFaq);
router.put('/:id', botOrAuth, requirePermissionOrBot('faq.manage'), requireBotAdminClaim, updateFaq);
router.delete('/:id', botOrAuth, requirePermissionOrBot('faq.manage'), requireBotAdminClaim, deleteFaq);
export default router;
