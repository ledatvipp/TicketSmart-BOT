import { createSafeRouter } from '../security/router.js';
import { getClusters, createCluster, updateCluster, deleteCluster, toggleCluster } from '../controllers/clusterController.js';
import { botOrAuth } from '../middleware/botOrAuth.js';
import { requireBotAdminClaim } from '../middleware/botPrivilege.js';
import { requirePermissionOrBot } from '../security/policy.js';

const router = createSafeRouter();
router.get('/', botOrAuth, requirePermissionOrBot('ticket.view'), getClusters);
router.post('/', botOrAuth, requirePermissionOrBot('cluster.manage'), requireBotAdminClaim, createCluster);
router.put('/:id', botOrAuth, requirePermissionOrBot('cluster.manage'), requireBotAdminClaim, updateCluster);
router.delete('/:id', botOrAuth, requirePermissionOrBot('cluster.manage'), requireBotAdminClaim, deleteCluster);
router.patch('/:id/toggle', botOrAuth, requirePermissionOrBot('cluster.manage'), requireBotAdminClaim, toggleCluster);
export default router;
