import test from 'node:test';
import assert from 'node:assert/strict';
import { planChatLevelSetup, resolveSetupRoles, savedChatLevelPolicy } from '../src/services/chatLevelSetup.js';

const guildId = '300000000000000001';
const verifiedRoleId = '300000000000000002';
const channelId = '300000000000000003';
const botRoleId = '300000000000000004';
function input() {
  return { guildId, verifiedRoleId, channelId,
    roles: [ { id: guildId, name: '@everyone', permissions: '3072', position: 0 },
      { id: verifiedRoleId, name: 'Xác thực', permissions: '0', position: 10 },
      { id: botRoleId, name: 'Bot', permissions: '8', position: 40 } ],
    channels: [{ id: channelId, type: 0, permission_overwrites: [] }],
    botMember: { user: { id: '300000000000000005' }, roles: [botRoleId] },
    baseConfig: { levelRoles: [], requiredVerifiedRoleIds: [], allowedChannelIds: [], rewardSpins: 1,
      rewardMilestones: [], xpPerMessage: 20, cooldownSeconds: 60 }, existing: false };
}

test('fresh setup creates only permission-zero milestone roles and leaves financial rewards off', () => {
  const source = input();
  const plan = planChatLevelSetup(source);
  assert.deepEqual(plan.tierRoles.map((row) => row.minLevel), [1, 5, 15, 30, 50, 75]);
  assert.ok(plan.tierRoles.every((row) => row.action === 'create' && row.permissions === '0'));
  assert.equal(plan.config.rewardSpins, 0);
  assert.deepEqual(plan.config.rewardMilestones, []);
  assert.equal(plan.config.xpPerMessage, 20);
  assert.equal(plan.config.cooldownSeconds, 60);
  assert.equal(source.baseConfig.rewardSpins, 1);
  const resolved = resolveSetupRoles(plan, plan.tierRoles.map((row, index) => ({ name: row.name, id: `30000000000000001${index}` })));
  assert.equal(resolved.levelRoles.length, 6);
  assert.ok(resolved.levelRoles.every((row) => row.roleId));
});

test('existing unprivileged roles are reused while privileged or ambiguous matches reject setup', () => {
  const source = input();
  source.roles.push({ id: '300000000000000010', name: 'Bạc', permissions: '0', position: 3 });
  assert.equal(planChatLevelSetup(source).tierRoles.find((row) => row.minLevel === 5).action, 'reuse');
  source.roles.at(-1).permissions = '8';
  assert.throws(() => planChatLevelSetup(source), /privileged/);
  source.roles.at(-1).permissions = '0';
  source.roles.push({ id: '300000000000000011', name: 'Level • Bạc', permissions: '0', position: 2 });
  assert.throws(() => planChatLevelSetup(source), /Ambiguous/);
});

test('setup refuses channels unavailable to verified members and preserves existing policy', () => {
  const source = input();
  source.channels[0].permission_overwrites = [{ type: 0, id: guildId, allow: '0', deny: '1024' }];
  assert.throws(() => planChatLevelSetup(source), /Verified members/);
  source.channels[0].permission_overwrites.push({ type: 0, id: verifiedRoleId, allow: '1024', deny: '0' });
  source.existing = true;
  source.baseConfig.rewardSpins = 7;
  source.baseConfig.allowedChannelIds = ['300000000000000099'];
  const plan = planChatLevelSetup(source);
  assert.equal(plan.config.rewardSpins, 7);
  assert.deepEqual(plan.config.allowedChannelIds, ['300000000000000099']);
});

test('a guild config row without a saved chat policy does not enable financial defaults', () => {
  for (const raw of [null, undefined, '', 'null']) {
    const policy = savedChatLevelPolicy(raw);
    const source = input();
    source.existing = policy.saved;
    assert.equal(planChatLevelSetup(source).config.rewardSpins, 0);
  }
  assert.equal(savedChatLevelPolicy('{"rewardSpins":7}').saved, true);
});

test('permission-zero matching roles with private channel grants cannot become XP rewards', () => {
  const source = input();
  const roleId = '300000000000000010';
  source.roles.push({ id: roleId, name: 'Bạc', permissions: '0', position: 3 });
  source.channels.push({ id: '300000000000000020', type: 0, permission_overwrites: [
    { type: 0, id: guildId, allow: '0', deny: '1024' }, { type: 0, id: roleId, allow: '1024', deny: '0' },
  ] });
  assert.throws(() => planChatLevelSetup(source), /privileged/);
  source.baseConfig.levelRoles = [{ minLevel: 5, roleId }];
  assert.throws(() => planChatLevelSetup(source), /channel access/);
});
