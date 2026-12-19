import test from 'node:test';
import assert from 'node:assert/strict';
import { BotGuard } from '../src/bot/security/botGuard.js';
import { getOpenTicketLimit, DEFAULT_MAX_OPEN_TICKETS_PER_USER } from '../src/services/ticketLimit.js';

test('Feature 16: Guild Ticket Velocity allows steady-state requests up to limit and blocks excess', () => {
  const guildId = 'guild_velocity_' + Date.now();
  BotGuard.resetGuildSpike(guildId);

  // 10 tickets within 60s should all be allowed
  for (let i = 1; i <= 10; i++) {
    // Spread timestamps slightly to not trigger burst spike (e.g. 1 per second or custom options)
    const res = BotGuard.checkGuildTicketVelocity(guildId, {
      maxTicketsPerWindow: 10,
      windowMs: 60_000,
      spikeBurstThreshold: 20, // isolate steady-state test from burst test
    });
    assert.equal(res.allowed, true, `Ticket ${i} should be allowed`);
    assert.equal(res.remaining, 10 - i);
  }

  // 11th ticket in 60s must be blocked
  const blocked = BotGuard.checkGuildTicketVelocity(guildId, {
    maxTicketsPerWindow: 10,
    windowMs: 60_000,
    spikeBurstThreshold: 20,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.isRaidLocked, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  assert.match(blocked.reason, /giới hạn/);
});

test('Feature 16: Anti-Raid Burst Spike Detection activates 60s lockdown on 4 tickets in 10s', () => {
  const guildId = 'guild_raid_' + Date.now();
  BotGuard.resetGuildSpike(guildId);

  // Simulate 4 rapid tickets within 10s (allowed, but 4th triggers lockdown)
  for (let i = 1; i <= 4; i++) {
    const res = BotGuard.checkGuildTicketVelocity(guildId, {
      maxTicketsPerWindow: 10,
      spikeBurstThreshold: 4,
      spikeWindowMs: 10_000,
      lockdownDurationMs: 60_000,
    });
    assert.equal(res.allowed, true, `Ticket ${i} should be allowed`);
  }

  // Guild is now in lockdown because 4 tickets occurred within 10s
  assert.equal(BotGuard.isGuildInRaidLockdown(guildId), true);

  const status = BotGuard.getGuildRaidStatus(guildId);
  assert.equal(status.inLockdown, true);
  assert.ok(status.remainingSeconds > 0);

  // 5th ticket from ANY user is blocked during lockdown
  const anotherUserAttempt = BotGuard.checkGuildTicketVelocity(guildId);
  assert.equal(anotherUserAttempt.allowed, false);
  assert.equal(anotherUserAttempt.isRaidLocked, true);
  assert.ok(anotherUserAttempt.retryAfterSeconds >= 59);
  assert.match(anotherUserAttempt.reason, /Anti-Raid/);

  // Admin resets spike
  BotGuard.resetGuildSpike(guildId);
  assert.equal(BotGuard.isGuildInRaidLockdown(guildId), false);

  // New ticket allowed after reset
  const afterReset = BotGuard.checkGuildTicketVelocity(guildId);
  assert.equal(afterReset.allowed, true);
});

test('Feature 16: acquireButtonLock blocks in-flight double click and enforces sliding cooldown', async () => {
  const mockInteraction = {
    user: { id: 'user_btn_1' },
    customId: 'ticket_claim',
  };

  // 1. First click acquires lock
  const lock1 = BotGuard.acquireButtonLock(mockInteraction, { cooldownMs: 100 });
  assert.equal(lock1.acquired, true);
  assert.equal(typeof lock1.release, 'function');

  // 2. Rapid double-click while in-flight -> rejected with IN_FLIGHT
  const lockDouble = BotGuard.acquireButtonLock(mockInteraction);
  assert.equal(lockDouble.acquired, false);
  assert.equal(lockDouble.reason, 'IN_FLIGHT');

  // 3. Different user or different button is NOT blocked
  const diffUserLock = BotGuard.acquireButtonLock({
    user: { id: 'user_btn_2' },
    customId: 'ticket_claim',
  });
  assert.equal(diffUserLock.acquired, true);
  diffUserLock.release();

  // 4. Release lock1
  lock1.release();

  // 5. Immediate click after release -> rejected with COOLDOWN
  const lockCooldown = BotGuard.acquireButtonLock(mockInteraction);
  assert.equal(lockCooldown.acquired, false);
  assert.equal(lockCooldown.reason, 'COOLDOWN');
  assert.ok(lockCooldown.retryAfterSeconds >= 1);

  // 6. Wait for cooldown to expire
  await new Promise((resolve) => setTimeout(resolve, 120));

  // 7. Click after cooldown expires -> acquired again!
  const lockAfterCooldown = BotGuard.acquireButtonLock(mockInteraction);
  assert.equal(lockAfterCooldown.acquired, true);
  lockAfterCooldown.release();
});

test('Feature 16: getOpenTicketLimit respects globalMaxOpenPerUser and optionMax', () => {
  // Fallback to default when no params
  assert.equal(getOpenTicketLimit(), DEFAULT_MAX_OPEN_TICKETS_PER_USER);
  assert.equal(getOpenTicketLimit(0, 0), DEFAULT_MAX_OPEN_TICKETS_PER_USER);

  // Global override when option is 0
  assert.equal(getOpenTicketLimit(0, 5), 5);
  assert.equal(getOpenTicketLimit(0, 1), 1);

  // Option cap is stricter than global
  assert.equal(getOpenTicketLimit(2, 5), 2);

  // Global cap is stricter than option
  assert.equal(getOpenTicketLimit(5, 2), 2);

  // Both equal
  assert.equal(getOpenTicketLimit(3, 3), 3);
});
