import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getAuditLog, getAuditLogById } from '../src/api/controllers/auditController.js';
import auditRoutes from '../src/api/routes/audit.js';
import { prisma } from '../src/lib/db.js';

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('Feature 11: Filterable Audit Logs & Inspector Pipeline', () => {
  test('Routes: GET / and GET /:id are properly registered', () => {
    const listRoute = auditRoutes.stack.find(
      (layer) => layer.route && layer.route.path === '/' && layer.route.methods.get
    );
    const detailRoute = auditRoutes.stack.find(
      (layer) => layer.route && layer.route.path === '/:id' && layer.route.methods.get
    );

    assert.ok(listRoute, 'GET / route must exist');
    assert.ok(detailRoute, 'GET /:id route must exist');
  });

  test('Pagination: Computes page, limit, offset, and totalPages correctly', async () => {
    const originalCount = prisma.auditLog.count;
    const originalFindMany = prisma.auditLog.findMany;

    let capturedQuery = null;

    try {
      prisma.auditLog.count = async () => 125;
      prisma.auditLog.findMany = async (args) => {
        capturedQuery = args;
        return [
          { id: 'log-1', action: 'ticket.create', actorId: '1', actorName: 'User', actorKind: 'user', metadata: '{}', createdAt: new Date() },
        ];
      };

      const req = {
        user: { role: 'ADMIN' },
        query: { page: '3', limit: '25' },
      };
      const res = mockRes();

      await getAuditLog(req, res, (err) => { if (err) throw err; });

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.total, 125);
      assert.equal(res.body.data.page, 3);
      assert.equal(res.body.data.limit, 25);
      assert.equal(res.body.data.totalPages, 5); // 125 / 25 = 5
      assert.equal(res.body.pagination.totalPages, 5);

      assert.equal(capturedQuery.take, 25);
      assert.equal(capturedQuery.skip, 50); // (3 - 1) * 25 = 50
    } finally {
      prisma.auditLog.count = originalCount;
      prisma.auditLog.findMany = originalFindMany;
    }
  });

  test('Category & Action filtering: category "ticket" queries startsWith "ticket."', async () => {
    const originalCount = prisma.auditLog.count;
    const originalFindMany = prisma.auditLog.findMany;

    let capturedWhere = null;

    try {
      prisma.auditLog.count = async () => 10;
      prisma.auditLog.findMany = async ({ where }) => {
        capturedWhere = where;
        return [];
      };

      const req = {
        user: { role: 'ADMIN' },
        query: { category: 'ticket' },
      };
      const res = mockRes();

      await getAuditLog(req, res, (err) => { if (err) throw err; });

      assert.equal(res.statusCode, 200);
      assert.ok(capturedWhere.AND);
      const categoryFilter = capturedWhere.AND.find((c) => c.action?.startsWith);
      assert.ok(categoryFilter);
      assert.equal(categoryFilter.action.startsWith, 'ticket.');
    } finally {
      prisma.auditLog.count = originalCount;
      prisma.auditLog.findMany = originalFindMany;
    }
  });

  test('Date Range filtering: Extends YYYY-MM-DD end date to 23:59:59.999Z', async () => {
    const originalCount = prisma.auditLog.count;
    const originalFindMany = prisma.auditLog.findMany;

    let capturedWhere = null;

    try {
      prisma.auditLog.count = async () => 5;
      prisma.auditLog.findMany = async ({ where }) => {
        capturedWhere = where;
        return [];
      };

      const req = {
        user: { role: 'ADMIN' },
        query: {
          startDate: '2026-10-01',
          endDate: '2026-10-15',
        },
      };
      const res = mockRes();

      await getAuditLog(req, res, (err) => { if (err) throw err; });

      assert.equal(res.statusCode, 200);
      const dateCondition = capturedWhere.AND.find((c) => c.createdAt);
      assert.ok(dateCondition, 'Must include createdAt condition');
      assert.ok(dateCondition.createdAt.gte instanceof Date);
      assert.ok(dateCondition.createdAt.lte instanceof Date);

      // Verify the end date was extended to the end of the day
      const lteDate = dateCondition.createdAt.lte;
      const startDate = dateCondition.createdAt.gte;
      assert.ok(lteDate.getTime() > startDate.getTime() + 14 * 86400_000);
      assert.equal(lteDate.getUTCHours(), 23);
      assert.equal(lteDate.getUTCMinutes(), 59);
    } finally {
      prisma.auditLog.count = originalCount;
      prisma.auditLog.findMany = originalFindMany;
    }
  });

  test('ActorKind filtering: Supports user, bot, system, ai', async () => {
    const originalCount = prisma.auditLog.count;
    const originalFindMany = prisma.auditLog.findMany;

    let capturedWhere = null;

    try {
      prisma.auditLog.count = async () => 3;
      prisma.auditLog.findMany = async ({ where }) => {
        capturedWhere = where;
        return [];
      };

      const req = {
        user: { role: 'ADMIN' },
        query: { actorKind: 'ai' },
      };
      const res = mockRes();

      await getAuditLog(req, res, (err) => { if (err) throw err; });

      assert.equal(res.statusCode, 200);
      const kindCondition = capturedWhere.AND.find((c) => c.actorKind === 'ai');
      assert.ok(kindCondition, 'Must filter actorKind: ai');
    } finally {
      prisma.auditLog.count = originalCount;
      prisma.auditLog.findMany = originalFindMany;
    }
  });

  test('Keyword search: Searches actorName, actorId, action, and metadata', async () => {
    const originalCount = prisma.auditLog.count;
    const originalFindMany = prisma.auditLog.findMany;

    let capturedWhere = null;

    try {
      prisma.auditLog.count = async () => 8;
      prisma.auditLog.findMany = async ({ where }) => {
        capturedWhere = where;
        return [];
      };

      const req = {
        user: { role: 'ADMIN' },
        query: { q: 'overdue' },
      };
      const res = mockRes();

      await getAuditLog(req, res, (err) => { if (err) throw err; });

      assert.equal(res.statusCode, 200);
      const searchCondition = capturedWhere.AND.find((c) => Array.isArray(c.OR));
      assert.ok(searchCondition, 'Must construct OR search conditions');
      assert.equal(searchCondition.OR.length, 4);
      assert.deepEqual(searchCondition.OR, [
        { actorName: { contains: 'overdue' } },
        { actorId: { contains: 'overdue' } },
        { action: { contains: 'overdue' } },
        { metadata: { contains: 'overdue' } },
      ]);
    } finally {
      prisma.auditLog.count = originalCount;
      prisma.auditLog.findMany = originalFindMany;
    }
  });

  test('getAuditLogById: Retrieves audit log detail with ticket and checks access', async () => {
    const originalFindUnique = prisma.auditLog.findUnique;
    const originalFindFirst = prisma.ticket.findFirst;

    try {
      // 1. Successful lookup
      prisma.auditLog.findUnique = async ({ where }) => {
        if (where.id === 'audit-1') {
          return {
            id: 'audit-1',
            action: 'ticket.close',
            actorId: 'mod-1',
            actorName: 'Mod',
            actorKind: 'user',
            ticketId: 'ticket-1',
            metadata: '{"reason":"Resolved"}',
            createdAt: new Date('2026-10-16T10:00:00.000Z'),
            ticket: { id: 'ticket-1', ticketNum: 42, status: 'closed' },
          };
        }
        return null;
      };

      prisma.ticket.findFirst = async () => ({ id: 'ticket-1' });

      const reqSuccess = {
        user: { role: 'ADMIN' },
        params: { id: 'audit-1' },
      };
      const resSuccess = mockRes();

      await getAuditLogById(reqSuccess, resSuccess, (err) => { if (err) throw err; });

      assert.equal(resSuccess.statusCode, 200);
      assert.equal(resSuccess.body.data.id, 'audit-1');
      assert.deepEqual(resSuccess.body.data.metadata, { reason: 'Resolved' });
      assert.equal(resSuccess.body.data.ticket.ticketNum, 42);

      // 2. Non-existent ID returns 404
      const reqNotFound = {
        user: { role: 'ADMIN' },
        params: { id: 'non-existent' },
      };
      const resNotFound = mockRes();

      await getAuditLogById(reqNotFound, resNotFound, (err) => { if (err) throw err; });
      assert.equal(resNotFound.statusCode, 404);

      // 3. Ticket not accessible returns 404
      prisma.ticket.findFirst = async () => null; // not accessible
      const reqInaccessible = {
        user: { role: 'MOD', allowedOptions: ['other-option'] },
        params: { id: 'audit-1' },
      };
      const resInaccessible = mockRes();

      await getAuditLogById(reqInaccessible, resInaccessible, (err) => { if (err) throw err; });
      assert.equal(resInaccessible.statusCode, 404);
    } finally {
      prisma.auditLog.findUnique = originalFindUnique;
      prisma.ticket.findFirst = originalFindFirst;
    }
  });
});
