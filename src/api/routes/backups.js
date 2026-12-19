import { createSafeRouter } from '../security/router.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotSecret } from '../middleware/botAuth.js';
import { requirePermissionOrBot } from '../security/policy.js';
import {
  getBackupOverview,
  listBackups,
  getBackupDetail,
  createBackupHandler,
  togglePinBackup,
  deleteBackup,
  exportBackup,
  importBackup,
  restoreBackupHandler,
  getBackupPolicy,
  updateBackupPolicy,
  reportAntiNukeIncident,
} from '../controllers/backupsController.js';

const router = createSafeRouter();

// Endpoint nội bộ để Discord Bot báo cáo sự cố Anti-Nuke
router.post('/anti-nuke/incident', requireBotSecret, reportAntiNukeIncident);

// Các endpoint quản lý Sao lưu & Khôi phục yêu cầu quyền quản trị (ADMIN / config.manage) hoặc Bot Secret
router.use(botOrAuth, requirePermissionOrBot('config.manage'));

router.get('/overview', getBackupOverview);
router.get('/policy', getBackupPolicy);
router.put('/policy', updateBackupPolicy);
router.get('/', listBackups);
router.post('/', createBackupHandler);
router.post('/import', importBackup);
router.get('/:id', getBackupDetail);
router.patch('/:id/pin', togglePinBackup);
router.delete('/:id', deleteBackup);
router.get('/:id/export', exportBackup);
router.post('/:id/restore', restoreBackupHandler);

export default router;
