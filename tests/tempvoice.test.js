import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_TEMPVOICE_CATEGORY_ID,
  DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID,
  PERM_BITS,
  TEMPVOICE_ACTIONS,
  TEMPVOICE_PRIVACY_OPTIONS,
  TEMPVOICE_REGIONS,
  computePrivacyPatch,
  createStateStore,
  detectBaseMemberRoleIds,
  formatRoomName,
  normalizeGuildVoiceConfig,
  parseRoomLimit,
} from '../src/bot/services/tempVoiceCore.js';

const GUILD_ID = '1390328557040828569';
const ROLE_MUTED = '1390328557040828570';
const ROLE_HELPER = '1394968172003725395';
const ROLE_VERIFIED = '1543196526946291783';
const ROLE_MOD = '1581972253514670130';

test('Defaults match target guild channel 1390342105720684614 and category 1390342102163918960', () => {
  assert.equal(DEFAULT_TEMPVOICE_INTERFACE_CHANNEL_ID, '1390342105720684614');
  assert.equal(DEFAULT_TEMPVOICE_CATEGORY_ID, '1390342102163918960');
});

test('TEMPVOICE_ACTIONS has exact 15 actions in 5x3 TempVoice layout', () => {
  assert.equal(TEMPVOICE_ACTIONS.length, 15);
  assert.deepEqual(
    TEMPVOICE_ACTIONS.map((a) => a.key),
    [
      'name', 'limit', 'privacy', 'waiting', 'chat',
      'trust', 'untrust', 'invite', 'kick', 'region',
      'block', 'unblock', 'claim', 'transfer', 'delete',
    ],
  );
  assert.equal(TEMPVOICE_ACTIONS.filter((a) => a.row === 1).length, 5);
  assert.equal(TEMPVOICE_ACTIONS.filter((a) => a.row === 2).length, 5);
  assert.equal(TEMPVOICE_ACTIONS.filter((a) => a.row === 3).length, 5);
  assert.equal(TEMPVOICE_PRIVACY_OPTIONS.length, 6);
  assert.ok(TEMPVOICE_REGIONS.length >= 8);
});

test('formatRoomName replaces {user}, strips control chars, and clamps to 100 chars', () => {
  assert.equal(formatRoomName('🔊 {user}', 'ZoneCluck'), '🔊 ZoneCluck');
  assert.equal(formatRoomName('Phòng của {USER}', '  Alice\n\tBob  '), 'Phòng của Alice Bob');
  assert.equal(formatRoomName('{user}', 'A'.repeat(150)).length, 60);
  assert.equal(formatRoomName('🔊 {user}', '').length > 0, true);
});

test('parseRoomLimit validates integers 0..99', () => {
  assert.deepEqual(parseRoomLimit('0'), { ok: true, value: 0, error: null });
  assert.deepEqual(parseRoomLimit('12'), { ok: true, value: 12, error: null });
  assert.deepEqual(parseRoomLimit(99), { ok: true, value: 99, error: null });
  assert.equal(parseRoomLimit('-1').ok, false);
  assert.equal(parseRoomLimit('100').ok, false);
  assert.equal(parseRoomLimit('abc').ok, false);
  assert.equal(parseRoomLimit('').ok, false);
});

test('detectBaseMemberRoleIds detects Xác thực only and excludes @everyone, Helper, Mod, Muted', () => {
  const overwrites = [
    { id: GUILD_ID, type: 0, allow: 0n, deny: PERM_BITS.ViewChannel },
    { id: ROLE_MUTED, type: 0, allow: 0n, deny: PERM_BITS.SendMessages | PERM_BITS.Speak },
    { id: ROLE_VERIFIED, type: 0, allow: PERM_BITS.ViewChannel | PERM_BITS.Connect | PERM_BITS.Speak, deny: 0n },
    { id: ROLE_HELPER, type: 0, allow: PERM_BITS.ViewChannel | PERM_BITS.Connect, deny: 0n },
    { id: ROLE_MOD, type: 0, allow: PERM_BITS.ViewChannel | PERM_BITS.Connect, deny: 0n },
    { id: '936872532932440065', type: 1, allow: PERM_BITS.ViewChannel, deny: 0n },
  ];

  const rolesById = new Map([
    [GUILD_ID, { id: GUILD_ID, permissions: 0n, managed: false }],
    [ROLE_MUTED, { id: ROLE_MUTED, permissions: 0n, managed: false }],
    [ROLE_VERIFIED, { id: ROLE_VERIFIED, permissions: 0n, managed: false }],
    [ROLE_HELPER, { id: ROLE_HELPER, permissions: 1103806595072n, managed: false }], // includes ModerateMembers
    [ROLE_MOD, { id: ROLE_MOD, permissions: 1638797799363n, managed: false }], // includes MuteMembers/MoveMembers/ModerateMembers
  ]);

  const detected = detectBaseMemberRoleIds(overwrites, rolesById, GUILD_ID);
  assert.deepEqual(detected, [ROLE_VERIFIED]);
});

test('computePrivacyPatch handles all 6 modes and keeps @everyone gated behind baseMemberRoleIds', () => {
  const baseRoom = {
    guildId: GUILD_ID,
    baseMemberRoleIds: [ROLE_VERIFIED],
    locked: false,
    hidden: false,
    chatClosed: false,
  };

  const lock = computePrivacyPatch(baseRoom, 'lock');
  assert.equal(lock.nextRoomFlags.locked, true);
  assert.deepEqual(lock.roleUpdates.find((u) => u.isEveryone)?.perms, { Connect: false });
  assert.deepEqual(lock.roleUpdates.find((u) => u.targetId === ROLE_VERIFIED)?.perms, { Connect: false });

  const unlock = computePrivacyPatch({ ...baseRoom, locked: true }, 'unlock');
  assert.equal(unlock.nextRoomFlags.locked, false);
  // @everyone must NOT be granted Connect=true when Xác thực exists
  assert.equal(unlock.roleUpdates.find((u) => u.isEveryone), undefined);
  assert.deepEqual(unlock.roleUpdates.find((u) => u.targetId === ROLE_VERIFIED)?.perms, { Connect: true });

  const inv = computePrivacyPatch(baseRoom, 'invisible');
  assert.equal(inv.nextRoomFlags.hidden, true);
  assert.deepEqual(inv.roleUpdates.find((u) => u.targetId === ROLE_VERIFIED)?.perms, { ViewChannel: false });

  const vis = computePrivacyPatch({ ...baseRoom, hidden: true }, 'visible');
  assert.equal(vis.nextRoomFlags.hidden, false);
  assert.equal(vis.roleUpdates.find((u) => u.isEveryone), undefined);
  assert.deepEqual(vis.roleUpdates.find((u) => u.targetId === ROLE_VERIFIED)?.perms, { ViewChannel: true });

  const closeChat = computePrivacyPatch(baseRoom, 'close_chat');
  assert.equal(closeChat.nextRoomFlags.chatClosed, true);
  assert.deepEqual(closeChat.roleUpdates.find((u) => u.isEveryone)?.perms, { SendMessages: false });
  assert.deepEqual(closeChat.roleUpdates.find((u) => u.targetId === ROLE_VERIFIED)?.perms, { SendMessages: false });

  const openChat = computePrivacyPatch({ ...baseRoom, chatClosed: true }, 'open_chat');
  assert.equal(openChat.nextRoomFlags.chatClosed, false);
  assert.deepEqual(openChat.roleUpdates.find((u) => u.isEveryone)?.perms, { SendMessages: null });
  assert.deepEqual(openChat.roleUpdates.find((u) => u.targetId === ROLE_VERIFIED)?.perms, { SendMessages: true });

  assert.throws(() => computePrivacyPatch(baseRoom, 'invalid_mode'));
});

test('createStateStore performs atomic save/load round-trip cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tempvoice-test-'));
  try {
    const file = join(dir, 'state.json');
    const store = createStateStore(file);

    const initial = await store.load();
    assert.deepEqual(initial, { version: 1, guilds: {} });

    const cfg = normalizeGuildVoiceConfig({
      creatorChannelId: '111111111111111111',
      interfaceMessageId: '222222222222222222',
      rooms: {
        '333333333333333333': {
          ownerId: '444444444444444444',
          locked: true,
          baseMemberRoleIds: [ROLE_VERIFIED],
        },
      },
    }, GUILD_ID);

    await store.save({ version: 1, guilds: { [GUILD_ID]: cfg } });
    const reloaded = await store.load();
    assert.equal(reloaded.guilds[GUILD_ID].creatorChannelId, '111111111111111111');
    assert.equal(reloaded.guilds[GUILD_ID].rooms['333333333333333333'].ownerId, '444444444444444444');
    assert.equal(reloaded.guilds[GUILD_ID].rooms['333333333333333333'].locked, true);
    assert.deepEqual(reloaded.guilds[GUILD_ID].rooms['333333333333333333'].baseMemberRoleIds, [ROLE_VERIFIED]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
