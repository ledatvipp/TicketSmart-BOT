import assert from 'node:assert/strict';
import test from 'node:test';
import { Collection, PermissionsBitField } from 'discord.js';
import {
  DEFAULT_VERIFIED_ROLE_ID,
  LIVE_CHAT_CATEGORY_ID,
  MAIN_CHAT_CHANNEL_ID,
  handleChatWatchdog,
  isUnverifiedCooldownChatChannel,
  resetWatchdogState,
} from '../src/bot/handlers/chatWatchdogHandler.js';
import { buildControlWatchdogPresentation } from '../src/bot/ui/control-presentation.js';

const GUILD_ID = '1390328557040828569';

function createChatMessage({
  id,
  channelId = MAIN_CHAT_CHANNEL_ID,
  parentId = '1390328557695143950',
  userId = '900000000000000001',
  content = 'chao moi nguoi nha',
  roles = [],
  deletedLog = [],
  notices = [],
}) {
  const roleCache = new Collection(roles.map((r) => [r, { id: r }]));
  return {
    id,
    channelId,
    content,
    author: { id: userId, username: 'Player', tag: 'Player#0001', bot: false, send: async () => {} },
    member: {
      id: userId,
      moderatable: true,
      permissions: new PermissionsBitField(0n),
      roles: { cache: roleCache },
      timeout: async () => {},
    },
    channel: {
      id: channelId,
      name: channelId === MAIN_CHAT_CHANNEL_ID ? '┃💭┃ᴄʜᴀᴛ' : 'cʜᴀᴛ﹒skyfree',
      type: 0,
      parentId,
      send: async (payload) => {
        notices.push(payload);
        return { delete: async () => {} };
      },
      bulkDelete: async (ids) => {
        deletedLog.push(...ids);
      },
    },
    guild: {
      id: GUILD_ID,
      channels: { cache: new Collection(), fetch: async () => null },
      roles: { everyone: {} },
    },
    attachments: new Collection(),
    stickers: new Collection(),
    delete: async () => {
      deletedLog.push(id);
    },
  };
}

test('identifies main chat and Live Chat channels cleanly for unverified cooldown', () => {
  assert.equal(isUnverifiedCooldownChatChannel({ id: MAIN_CHAT_CHANNEL_ID, type: 0 }), true);
  assert.equal(isUnverifiedCooldownChatChannel({ id: '1577984230083002468', type: 0, parentId: LIVE_CHAT_CATEGORY_ID }), true);
  assert.equal(isUnverifiedCooldownChatChannel({ id: '1578973772067770518', type: 0, parentId: '1390328557539950734' }), false);
});

test('enforces per-channel cooldown only for unlinked users without Xác thực role and avoids false spam strikes', async (t) => {
  resetWatchdogState();
  t.after(() => resetWatchdogState());

  const deletedLog = [];
  const notices = [];
  const cfg = {
    moderationConfig: {
      enabled: true,
      unverifiedChatCooldownEnabled: true,
      unverifiedChatCooldownSeconds: 15,
    },
  };

  // Unlinked user: 1st message allowed
  const m1 = createChatMessage({ id: 'm1', userId: 'u-unlinked', content: 'choi gi vay mn', deletedLog, notices });
  assert.equal(await handleChatWatchdog(m1, cfg, { now: 100_000 }), false);
  assert.deepEqual(deletedLog, []);

  // Unlinked user within 15s (at +4s): deleted + cooldown notice sent
  const m2 = createChatMessage({ id: 'm2', userId: 'u-unlinked', content: 'choi chung khong', deletedLog, notices });
  assert.equal(await handleChatWatchdog(m2, cfg, { now: 104_000 }), true);
  assert.deepEqual(deletedLog, ['m2']);
  assert.equal(notices.length, 1);
  assert.match(String(notices[0]), /11s/);

  // Unlinked user mashes multiple rapid clean messages during same cooldown: deleted quietly without triggering spam notice flooding
  for (let i = 3; i <= 7; i += 1) {
    const mRapid = createChatMessage({ id: `m${i}`, userId: 'u-unlinked', content: 'choi chung khong', deletedLog, notices });
    assert.equal(await handleChatWatchdog(mRapid, cfg, { now: 105_000 + i * 100 }), true);
  }
  assert.equal(deletedLog.includes('m7'), true);

  // Separate Live Chat channel has independent cooldown even right away for same unlinked user
  const liveMsg = createChatMessage({
    id: 'm-live-1',
    channelId: '1577984230083002468',
    parentId: LIVE_CHAT_CATEGORY_ID,
    userId: 'u-unlinked',
    content: 'vao skyfree di mn',
    deletedLog,
    notices,
  });
  assert.equal(await handleChatWatchdog(liveMsg, cfg, { now: 106_000 }), false);

  // Back in main chat after 15s elapsed (>= 115_000): allowed again
  const mAfter = createChatMessage({ id: 'm-after', userId: 'u-unlinked', content: 'het cooldown roi ne', deletedLog, notices });
  assert.equal(await handleChatWatchdog(mAfter, cfg, { now: 115_000 }), false);

  // Linked user (with Xác thực role): zero cooldown back-to-back
  for (let i = 1; i <= 3; i += 1) {
    const vMsg = createChatMessage({
      id: `mv${i}`,
      userId: 'u-verified',
      roles: [DEFAULT_VERIFIED_ROLE_ID],
      content: `tin nhan ${i} da xac thuc`,
      deletedLog,
      notices,
    });
    assert.equal(await handleChatWatchdog(vMsg, cfg, { now: 120_000 + i * 500 }), false);
  }

  // Toxic slur on cooldown still triggers Watchdog violation instead of being masked by cooldown
  const toxicFirst = createChatMessage({ id: 'mt1', userId: 'u-toxic', content: 'hello mn', deletedLog, notices });
  assert.equal(await handleChatWatchdog(toxicFirst, cfg, { now: 130_000 }), false);
  const toxicOnCooldown = createChatMessage({ id: 'mt2', userId: 'u-toxic', content: 'địt mẹ mày', deletedLog, notices });
  assert.equal(await handleChatWatchdog(toxicOnCooldown, cfg, { now: 132_000 }), true);
  assert.equal(deletedLog.includes('mt2'), true);

  // Control presentation keeps <=5 buttons inside watchdogRow
  const pres = buildControlWatchdogPresentation({
    config: { moderationConfig: cfg.moderationConfig },
    aiStatus: { providers: {} },
    runtimeStats: {},
  });
  assert.ok(pres.components.every((row) => row.toJSON().components.length <= 5));
});
