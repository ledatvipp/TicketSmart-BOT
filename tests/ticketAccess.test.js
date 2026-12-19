import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isDiscordSnowflake,
  canReceiveTicketChannelAccess,
  splitTicketStaffAccess,
} from '../src/bot/security/ticketAccessPolicy.js';

test('isDiscordSnowflake validates 15-22 digit Discord snowflakes', () => {
  assert.equal(isDiscordSnowflake('123456789012345'), true);
  assert.equal(isDiscordSnowflake('1390328557040828569'), true);
  assert.equal(isDiscordSnowflake('123'), false);
  assert.equal(isDiscordSnowflake('not-a-snowflake'), false);
  assert.equal(isDiscordSnowflake(null), false);
});

test('canReceiveTicketChannelAccess allows staff with allOptions or specific allowedOptions', () => {
  const globalStaff = { discordId: '1390328557040828569', allOptions: true };
  assert.equal(canReceiveTicketChannelAccess(globalStaff, 'opt-any'), true);

  const scopedStaff = { discordId: '1390328557040828569', allOptions: false, allowedOptions: ['opt-1', 'opt-2'] };
  assert.equal(canReceiveTicketChannelAccess(scopedStaff, 'opt-1'), true);
  assert.equal(canReceiveTicketChannelAccess(scopedStaff, 'opt-3'), false);
});

test('splitTicketStaffAccess separates eligible and denied staff', () => {
  const staffRows = [
    { discordId: '1111111111111111', allOptions: true },
    { discordId: '2222222222222222', allOptions: false, allowedOptions: 'opt-bug' },
    { discordId: '3333333333333333', allOptions: false, allowedOptions: 'opt-other' },
  ];
  const { eligible, denied } = splitTicketStaffAccess(staffRows, 'opt-bug');
  assert.equal(eligible.length, 2);
  assert.equal(denied.length, 1);
  assert.equal(denied[0].discordId, '3333333333333333');
});

test('findAdminRole tìm đúng role admin theo config hoặc tên role hoặc quyền', async () => {
  const { findAdminRole } = await import('../src/bot/handlers/ticketManager.js');

  const mockRoles = new Map([
    ['role-member', { id: 'role-member', name: 'Member', permissions: { has: () => false } }],
    ['role-admin', { id: 'role-admin', name: 'ADMIN', permissions: { has: () => true } }],
  ]);
  const mockGuild = {
    id: 'guild-1',
    roles: {
      cache: mockRoles,
    },
  };

  const foundByName = findAdminRole(mockGuild, {});
  assert.equal(foundByName.id, 'role-admin');

  const foundByConfig = findAdminRole(mockGuild, { adminRoleId: 'role-member' });
  assert.equal(foundByConfig.id, 'role-member');
});
