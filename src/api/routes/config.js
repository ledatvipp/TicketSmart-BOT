import { createSafeRouter } from '../security/router.js';
import { getConfig, updateConfig, publishSetupMessage, sendAnnouncement } from '../controllers/configController.js';
import {
  deleteOpenRouterKey,
  getAiProvider,
  playgroundOpenRouter,
  setOpenRouterKey,
  testOpenRouter,
  deleteProviderKey,
  playgroundProvider,
  setProviderKey,
  testProvider,
  getSystemDiagnostics,
  getTicketDiagnostics,
  getDatabaseStats,
  getTableData,
} from '../controllers/aiProviderController.js';
import { discordResources } from '../controllers/discord-resources-controller.js';
import { createDraft, readDraft, updateDraft, approveDraft, listDrafts, listDraftTargets, analyzeModerationCase } from '../controllers/admin-ai-draft-controller.js';
import { requireAuth } from '../middleware/auth.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { requirePermission, requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();
router.get('/', botOrAuth, requirePermissionOrBot('config.manage'), getConfig);
router.get('/discord-resources', requireAuth, requirePermission('config.manage'), discordResources);
router.get('/ai-provider', botOrAuth, requirePermissionOrBot('config.manage'), requireBotAdminClaim, getAiProvider);
router.get('/ai-provider/drafts', requireAuth, requirePermission('config.manage'), listDrafts);
router.get('/ai-provider/draft-targets', requireAuth, requirePermission('config.manage'), listDraftTargets);
router.post('/ai-provider/drafts', requireAuth, requirePermission('config.manage'), createDraft);
router.get('/ai-provider/drafts/:id', requireAuth, requirePermission('config.manage'), readDraft);
router.patch('/ai-provider/drafts/:id', requireAuth, requirePermission('config.manage'), updateDraft);
router.post('/ai-provider/drafts/:id/approve', requireAuth, requirePermission('config.manage'), approveDraft);
router.post('/ai-provider/moderation-analysis', requireAuth, requirePermission('config.manage'), analyzeModerationCase);
router.get('/ai-provider/diagnostics', requireAuth, requirePermission('config.manage'), getSystemDiagnostics);
router.get('/ai-provider/diagnostics/ticket/:ticketNum', requireAuth, requirePermission('config.manage'), getTicketDiagnostics);
router.get('/ai-provider/database/stats', requireAuth, requirePermission('config.manage'), getDatabaseStats);
router.get('/ai-provider/database/table/:tableName', requireAuth, requirePermission('config.manage'), getTableData);
router.put('/ai-provider/key', requireAuth, requirePermission('config.manage'), setOpenRouterKey);
router.delete('/ai-provider/key', requireAuth, requirePermission('config.manage'), deleteOpenRouterKey);
router.post('/ai-provider/test', requireAuth, requirePermission('config.manage'), testOpenRouter);
router.post('/ai-provider/playground', requireAuth, requirePermission('config.manage'), playgroundOpenRouter);
router.put('/ai-provider/:provider/key', botOrAuth, requirePermissionOrBot('config.manage'), requireBotAdminClaim, setProviderKey);
router.delete('/ai-provider/:provider/key', botOrAuth, requirePermissionOrBot('config.manage'), requireBotAdminClaim, deleteProviderKey);
router.post('/ai-provider/:provider/test', botOrAuth, requirePermissionOrBot('config.manage'), requireBotAdminClaim, testProvider);
router.post('/ai-provider/:provider/playground', requireAuth, requirePermission('config.manage'), playgroundProvider);
router.put('/', botOrAuth, requirePermissionOrBot('config.manage'), requireBotAdminClaim, updateConfig);
router.post('/setup-message', botOrAuth, requirePermissionOrBot('config.manage'), requireBotAdminClaim, publishSetupMessage);
router.post('/announcement', requireAuth, requirePermission('config.manage'), sendAnnouncement);
export default router;
