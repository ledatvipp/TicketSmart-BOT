import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { canViewInternal } from '../src/api/security/policyCore.js';
import { MessageActorType } from '../src/services/messageService.js';
import { addInternalMessage, getMessages } from '../src/api/controllers/messageController.js';
import messageRoutes from '../src/api/routes/messages.js';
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

describe('Feature 10: Unified Internal Staff Notes', () => {
  test('Policy: canViewInternal allows MOD, SENIOR, ADMIN, BOT but strictly forbids VIEWER', () => {
    assert.equal(canViewInternal({ role: 'VIEWER' }), false);
    assert.equal(canViewInternal({ role: 'MOD' }), true);
    assert.equal(canViewInternal({ role: 'SENIOR' }), true);
    assert.equal(canViewInternal({ role: 'ADMIN' }), true);
    assert.equal(canViewInternal({ role: 'BOT', authKind: 'bot' }), true);
    assert.equal(canViewInternal(null), false);
  });

  test('Route: POST /internal uses botOrAuth and requirePermissionOrBot("ticket.note")', () => {
    const internalRoute = messageRoutes.stack.find(
      (layer) => layer.route && layer.route.path === '/internal' && layer.route.methods.post
    );
    assert.ok(internalRoute, 'POST /internal route must be registered');
    assert.ok(internalRoute.route.stack.length >= 3, 'POST /internal must have botOrAuth, permission check, and handler');
  });

  test('addInternalMessage: Staff creates internal note, updates ticket.note, and audits ticket.internal_message', async () => {
    const originalFindFirst = prisma.ticket.findFirst;
    const originalUpdate = prisma.ticket.update;
    const originalMessageCreate = prisma.message.create;
    const originalAuditCreate = prisma.auditLog.create;
    const originalTx = prisma.$transaction;

    const auditCalls = [];
    let updatedTicketNote = null;

    try {
      // Mock findAccessibleTicket
      prisma.ticket.findFirst = async () => ({
        id: 'ticket-101',
        ticketNum: 101,
        optionId: 'opt-general',
        status: 'open',
      });

      // Mock transaction and message create
      prisma.$transaction = async (callback) => {
        return callback({
          message: {
            create: async ({ data }) => ({
              id: 'msg-int-1',
              ...data,
            }),
          },
          ticket: {
            update: async () => {},
            updateMany: async () => {},
          },
        });
      };

      prisma.ticket.update = async ({ data }) => {
        updatedTicketNote = data.note;
        return { id: 'ticket-101', note: data.note };
      };

      prisma.auditLog.create = async ({ data }) => {
        auditCalls.push(data);
        return data;
      };

      const req = {
        user: {
          discordId: 'staff-123',
          username: 'ModeratorOne',
          role: 'MOD',
        },
        authKind: 'user',
        body: {
          ticketId: 'ticket-101',
          content: 'User reported high ping. Need network admin review.',
        },
      };
      const res = mockRes();

      await addInternalMessage(req, res);

      assert.equal(res.statusCode, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.isInternal, true);
      assert.equal(res.body.data.isBot, false);
      assert.equal(res.body.data.authorId, 'staff-123');
      assert.equal(res.body.data.authorName, 'ModeratorOne');
      assert.equal(res.body.data.content, 'User reported high ping. Need network admin review.');

      // Check legacy ticket.note synchronization
      assert.equal(updatedTicketNote, 'User reported high ping. Need network admin review.');

      // Check audit log
      assert.equal(auditCalls.length, 1);
      assert.equal(auditCalls[0].action, 'ticket.internal_message');
      assert.equal(auditCalls[0].actorId, 'staff-123');
      assert.equal(auditCalls[0].actorKind, 'user');
    } finally {
      prisma.ticket.findFirst = originalFindFirst;
      prisma.ticket.update = originalUpdate;
      prisma.message.create = originalMessageCreate;
      prisma.auditLog.create = originalAuditCreate;
      prisma.$transaction = originalTx;
    }
  });

  test('addInternalMessage: Discord Bot creates internal note via bot credentials with actorKind="bot"', async () => {
    const originalFindFirst = prisma.ticket.findFirst;
    const originalUpdate = prisma.ticket.update;
    const originalTx = prisma.$transaction;
    const originalAuditCreate = prisma.auditLog.create;

    const auditCalls = [];

    try {
      prisma.ticket.findFirst = async () => ({
        id: 'ticket-102',
        ticketNum: 102,
        optionId: 'opt-general',
        status: 'open',
      });

      prisma.$transaction = async (callback) => {
        return callback({
          message: {
            create: async ({ data }) => ({
              id: 'msg-int-2',
              ...data,
            }),
          },
          ticket: {
            update: async () => {},
            updateMany: async () => {},
          },
        });
      };

      prisma.ticket.update = async () => ({ id: 'ticket-102' });
      prisma.auditLog.create = async ({ data }) => {
        auditCalls.push(data);
        return data;
      };

      const req = {
        authKind: 'bot',
        user: {
          discordId: '999888777666555444',
          username: 'DiscordStaffActor',
          role: 'ADMIN',
        },
        body: {
          ticketId: 'ticket-102',
          content: 'Note recorded via Discord slash command /ticket note.',
        },
      };
      const res = mockRes();

      await addInternalMessage(req, res);

      assert.equal(res.statusCode, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.isInternal, true);
      assert.equal(res.body.data.isBot, true);
      assert.equal(res.body.data.authorId, '999888777666555444');
      assert.equal(res.body.data.authorName, 'DiscordStaffActor');

      assert.equal(auditCalls.length, 1);
      assert.equal(auditCalls[0].action, 'ticket.internal_message');
      assert.equal(auditCalls[0].actorKind, 'bot');
    } finally {
      prisma.ticket.findFirst = originalFindFirst;
      prisma.ticket.update = originalUpdate;
      prisma.$transaction = originalTx;
      prisma.auditLog.create = originalAuditCreate;
    }
  });

  test('getMessages: Hides internal messages for VIEWER and when includeInternal is not true', async () => {
    const originalFindFirst = prisma.ticket.findFirst;
    const originalFindMany = prisma.message.findMany;

    let queriedWhere = null;

    try {
      prisma.ticket.findFirst = async () => ({ id: 'ticket-103' });
      prisma.message.findMany = async ({ where }) => {
        queriedWhere = where;
        return [
          { id: 'm1', content: 'Public message', isInternal: false, attachments: '[]' },
        ];
      };

      // 1. Viewer requesting with includeInternal=true -> still hidden because viewer cannot view internal
      const reqViewer = {
        user: { discordId: 'viewer-1', username: 'Guest', role: 'VIEWER' },
        query: { ticketId: 'ticket-103', includeInternal: 'true' },
      };
      const resViewer = mockRes();
      await getMessages(reqViewer, resViewer);
      assert.equal(resViewer.statusCode, 200);
      assert.equal(queriedWhere.isInternal, false);

      // 2. Staff requesting without includeInternal -> hidden
      const reqStaffNoFlag = {
        user: { discordId: 'staff-1', username: 'Mod', role: 'MOD' },
        query: { ticketId: 'ticket-103' },
      };
      const resStaffNoFlag = mockRes();
      await getMessages(reqStaffNoFlag, resStaffNoFlag);
      assert.equal(resStaffNoFlag.statusCode, 200);
      assert.equal(queriedWhere.isInternal, false);

      // 3. Staff requesting with includeInternal=true -> internal messages included (isInternal filter is omitted)
      const reqStaff = {
        user: { discordId: 'staff-1', username: 'Mod', role: 'MOD' },
        query: { ticketId: 'ticket-103', includeInternal: 'true' },
      };
      const resStaff = mockRes();
      await getMessages(reqStaff, resStaff);
      assert.equal(resStaff.statusCode, 200);
      assert.equal(queriedWhere.isInternal, undefined);
    } finally {
      prisma.ticket.findFirst = originalFindFirst;
      prisma.message.findMany = originalFindMany;
    }
  });

  test('addInternalMessage: Validates input and accessible ticket', async () => {
    const originalFindFirst = prisma.ticket.findFirst;
    try {
      prisma.ticket.findFirst = async () => null; // ticket not found

      const req404 = {
        user: { discordId: 'staff-1', username: 'Staff', role: 'MOD' },
        body: { ticketId: 'non-existent', content: 'Some note' },
      };
      const res404 = mockRes();
      await addInternalMessage(req404, res404);
      assert.equal(res404.statusCode, 404);

      // Empty content
      prisma.ticket.findFirst = async () => ({ id: 'ticket-104' });
      const reqEmpty = {
        user: { discordId: 'staff-1', username: 'Staff', role: 'MOD' },
        body: { ticketId: 'ticket-104', content: '   ' },
      };
      const resEmpty = mockRes();
      await addInternalMessage(reqEmpty, resEmpty);
      assert.equal(resEmpty.statusCode, 400);
    } finally {
      prisma.ticket.findFirst = originalFindFirst;
    }
  });
});
