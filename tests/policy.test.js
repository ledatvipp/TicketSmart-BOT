import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requirePermission,
  requirePermissionOrBot,
  requireAnyPermission,
  actorFromRequest,
  STAFF_ROLES,
  KNOWN_PERMISSIONS,
  normalizeRole,
  isKnownPermission,
  hasPermission,
  canViewInternal,
  parseAllowedOptions,
  serializeAllowedOptions,
} from '../src/api/security/policy.js';

function mockReq(user = null, authKind = 'user') {
  return { user, authKind };
}

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(data) {
      res.body = data;
      return res;
    },
  };
  return res;
}

test('STAFF_ROLES contains expected roles hierarchy', () => {
  assert.ok(STAFF_ROLES.includes('VIEWER'));
  assert.ok(STAFF_ROLES.includes('MOD'));
  assert.ok(STAFF_ROLES.includes('SENIOR'));
  assert.ok(STAFF_ROLES.includes('ADMIN'));
  assert.equal(normalizeRole('admin'), 'ADMIN');
  assert.equal(normalizeRole('mod'), 'MOD');
  assert.equal(normalizeRole('UNKNOWN'), 'VIEWER');
});

test('requirePermission allows authorized users and blocks unauthorized/unauthenticated', () => {
  const middleware = requirePermission('ticket.view');

  // 1. Unauthenticated request
  const reqUnauth = mockReq(null);
  const resUnauth = mockRes();
  let nextCalled = false;
  middleware(reqUnauth, resUnauth, () => { nextCalled = true; });
  assert.equal(resUnauth.statusCode, 401);
  assert.equal(nextCalled, false);

  // 2. Unauthorized request (VIEWER lacks ticket.edit)
  const middlewareEdit = requirePermission('ticket.edit');
  const reqDenied = mockReq({ role: 'VIEWER', allowedOptions: '' });
  const resDenied = mockRes();
  nextCalled = false;
  middlewareEdit(reqDenied, resDenied, () => { nextCalled = true; });
  assert.equal(resDenied.statusCode, 403);
  assert.equal(nextCalled, false);

  // 3. Authorized request (ADMIN has wildcard)
  const reqAdmin = mockReq({ role: 'ADMIN', allowedOptions: '' });
  const resAdmin = mockRes();
  nextCalled = false;
  middlewareEdit(reqAdmin, resAdmin, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test('requirePermissionOrBot allows bot authKind without user permissions', () => {
  const middleware = requirePermissionOrBot('admin.backup');

  // Bot authentication succeeds even without user
  const reqBot = mockReq(null, 'bot');
  const resBot = mockRes();
  let nextCalled = false;
  middleware(reqBot, resBot, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  // User authentication falls back to permission check
  const reqUserDenied = mockReq({ role: 'MOD', allowedOptions: '' }, 'user');
  const resUserDenied = mockRes();
  nextCalled = false;
  middleware(reqUserDenied, resUserDenied, () => { nextCalled = true; });
  assert.equal(resUserDenied.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('requireAnyPermission allows access if any permission matches', () => {
  const middleware = requireAnyPermission('ticket.claim', 'ticket.reply');

  // MOD has ticket.reply
  const reqMod = mockReq({ role: 'MOD', allowedOptions: '' });
  const resMod = mockRes();
  let nextCalled = false;
  middleware(reqMod, resMod, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  // VIEWER has neither
  const reqViewer = mockReq({ role: 'VIEWER', allowedOptions: '' });
  const resViewer = mockRes();
  nextCalled = false;
  middleware(reqViewer, resViewer, () => { nextCalled = true; });
  assert.equal(resViewer.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('actorFromRequest extracts normalized actor or falls back cleanly', () => {
  // From user request
  const reqUser = mockReq({ discordId: '123456789012345678', username: 'TestStaff', role: 'MOD' }, 'user');
  const actorUser = actorFromRequest(reqUser);
  assert.equal(actorUser.discordId, '123456789012345678');
  assert.equal(actorUser.username, 'TestStaff');
  assert.equal(actorUser.role, 'MOD');
  assert.equal(actorUser.kind, 'user');

  // From bot request without user
  const reqBot = mockReq(null, 'bot');
  const actorBot = actorFromRequest(reqBot);
  assert.equal(actorBot.kind, 'bot');
  assert.equal(actorBot.role, 'ADMIN');
});

test('canViewInternal correctly evaluates permissions and staff attributes', () => {
  assert.equal(canViewInternal({ role: 'ADMIN' }), true);
  assert.equal(canViewInternal({ role: 'SENIOR' }), true);
  assert.equal(canViewInternal({ role: 'MOD' }), true);
  assert.equal(canViewInternal({ role: 'VIEWER' }), false);
  assert.equal(canViewInternal(null), false);
});

test('parseAllowedOptions and serializeAllowedOptions round-trip correctly', () => {
  const parsed = parseAllowedOptions('support,billing,technical');
  assert.deepEqual(parsed, ['support', 'billing', 'technical']);
  const serialized = serializeAllowedOptions(parsed);
  assert.equal(serialized, 'support,billing,technical');
});
