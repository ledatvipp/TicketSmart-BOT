import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resilientDiscordRequest,
  DiscordCircuitOpenError,
  getCircuitBreakerStatus,
  resetCircuitBreaker,
  parseRetryAfter,
  getOrCreateCircuitBreaker,
} from '../src/lib/discord.js';
import { BotGuard } from '../src/bot/security/botGuard.js';
import { getOpenTicketLimit, DEFAULT_MAX_OPEN_TICKETS_PER_USER } from '../src/services/ticketLimit.js';

// ==============================================================================
// CHALLENGER 1: SUITE 1 - DISCORD REST RESILIENCE & NETWORK BREAK STRESS
// ==============================================================================

test('Challenger 1 [Resilience]: Transient network drop (ECONNRESET) recovers on subsequent attempt', async () => {
  const cbKey = 'challenger_econnreset_' + Date.now();
  resetCircuitBreaker(cbKey);

  let attempts = 0;
  const result = await resilientDiscordRequest(async ({ attempt }) => {
    attempts++;
    if (attempt === 0) {
      const err = new Error('read ECONNRESET');
      err.code = 'ECONNRESET';
      throw err;
    }
    return { recovered: true, atAttempt: attempt };
  }, {
    circuitBreakerKey: cbKey,
    maxRetries: 2,
    baseDelayMs: 15,
    maxDelayMs: 50,
  });

  assert.equal(attempts, 2, 'Should succeed on attempt 2 after 1 retry');
  assert.equal(result.recovered, true);
  assert.equal(result.atAttempt, 1);

  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'CLOSED');
});

test('Challenger 1 [Resilience]: Persistent network breaks exhaust retries and trip circuit breaker on volume', async () => {
  const cbKey = 'challenger_persistent_netbreak_' + Date.now();
  resetCircuitBreaker(cbKey);

  // Send 5 consecutive failing operations with ECONNRESET
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      async () => {
        await resilientDiscordRequest(async () => {
          const err = new Error('connect ETIMEDOUT');
          err.code = 'ETIMEDOUT';
          throw err;
        }, {
          circuitBreakerKey: cbKey,
          maxRetries: 1,
          baseDelayMs: 10,
          maxDelayMs: 20,
        });
      },
      (err) => err.code === 'ETIMEDOUT'
    );
  }

  // Circuit breaker must now be OPEN
  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'OPEN', 'Circuit breaker must trip to OPEN after 5 failed network operations');
  assert.equal(status.failureRate, 1.0);
  assert.ok(status.openUntil > Date.now());

  // Immediate subsequent request must fail fast without executing operation
  let opCalled = false;
  await assert.rejects(
    async () => {
      await resilientDiscordRequest(async () => {
        opCalled = true;
        return { shouldNotRun: true };
      }, { circuitBreakerKey: cbKey });
    },
    (err) => {
      assert.equal(err.name, 'DiscordCircuitOpenError');
      assert.equal(err.code, 'CIRCUIT_OPEN');
      return true;
    }
  );
  assert.equal(opCalled, false, 'Operation must not be invoked when circuit is OPEN');
});

test('Challenger 1 [Resilience]: Request timeout aborts execution via AbortSignal', async () => {
  const cbKey = 'challenger_timeout_' + Date.now();
  resetCircuitBreaker(cbKey);

  let abortedCount = 0;
  await assert.rejects(
    async () => {
      await resilientDiscordRequest(async ({ signal }) => {
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            abortedCount++;
            reject(new Error('Operation aborted by signal'));
          });
        });
      }, {
        circuitBreakerKey: cbKey,
        timeoutMs: 40,
        maxRetries: 1,
        baseDelayMs: 10,
      });
    },
    (err) => {
      assert.match(err.message, /aborted/i);
      return true;
    }
  );

  assert.equal(abortedCount, 2, 'Should have triggered abort on both initial attempt and retry');
});

// ==============================================================================
// CHALLENGER 1: SUITE 2 - 429 RETRY-AFTER PARSING VARIATIONS & BOUNDARY STRESS
// ==============================================================================

test('Challenger 1 [429 Parsing]: Header format variations (string integer, float, Headers instance, case insensitivity)', () => {
  // Float string header
  const h1 = { headers: { 'retry-after': '2.5' } };
  const d1 = parseRetryAfter(h1);
  assert.ok(d1 >= 2500 && d1 <= 2650, `Expected ~2500ms + jitter, got ${d1}`);

  // Uppercase Retry-After
  const h2 = { headers: { 'Retry-After': '1.0' } };
  const d2 = parseRetryAfter(h2);
  assert.ok(d2 >= 1000 && d2 <= 1150, `Expected ~1000ms + jitter, got ${d2}`);

  // Fetch Headers instance with .get()
  const headersObj = new Map([['retry-after', '0.4']]);
  const h3 = { headers: { get: (k) => headersObj.get(k.toLowerCase()) } };
  const d3 = parseRetryAfter(h3);
  assert.ok(d3 >= 400 && d3 <= 550, `Expected ~400ms + jitter, got ${d3}`);

  // Clamp minimum bound (100ms)
  const hFast = { headers: { 'retry-after': '0.005' } };
  const dFast = parseRetryAfter(hFast);
  assert.ok(dFast >= 100 && dFast <= 250, `Expected clamped to >=100ms, got ${dFast}`);

  // Clamp maximum bound (15000ms)
  const hHuge = { headers: { 'retry-after': '99999' } };
  const dHuge = parseRetryAfter(hHuge);
  assert.ok(dHuge <= 15150, `Expected clamped to <=15150ms (15000 + 100 max jitter), got ${dHuge}`);

  // Invalid/corrupted header falls back safely without throwing
  const hCorrupt = { headers: { 'retry-after': 'invalid-not-a-number' } };
  const dCorrupt = parseRetryAfter(hCorrupt, 800);
  assert.ok(dCorrupt >= 800 && dCorrupt <= 950, `Expected fallback 800ms + jitter, got ${dCorrupt}`);
});

test('Challenger 1 [429 Parsing]: Body variations (JSON milliseconds > 1000, raw string body, precedence)', () => {
  // Body with retry_after in milliseconds (e.g. 2500ms -> should convert to 2.5s -> 2500ms)
  const bMs = { data: { retry_after: 2500 } };
  const dMs = parseRetryAfter(bMs);
  assert.ok(dMs >= 2500 && dMs <= 2650, `Expected ms conversion to ~2500ms + jitter, got ${dMs}`);

  // Stringified JSON body
  const bJsonStr = { body: JSON.stringify({ retry_after: 1.8, message: 'You are being rate limited.' }) };
  const dJsonStr = parseRetryAfter(bJsonStr);
  assert.ok(dJsonStr >= 1800 && dJsonStr <= 1950, `Expected ~1800ms + jitter, got ${dJsonStr}`);

  // Malformed non-JSON HTML body (e.g. Cloudflare / Nginx 429 page)
  const bHtml = { body: '<html><head><title>429 Too Many Requests</title></head></html>' };
  const dHtml = parseRetryAfter(bHtml, 1200);
  assert.ok(dHtml >= 1200 && dHtml <= 1350, `Expected fallback 1200ms + jitter, got ${dHtml}`);

  // Header takes precedence over body
  const bConflict = {
    headers: { 'retry-after': '3.0' },
    data: { retry_after: 0.5 },
  };
  const dConflict = parseRetryAfter(bConflict);
  assert.ok(dConflict >= 3000 && dConflict <= 3150, `Header (3.0s) must take precedence, got ${dConflict}`);
});

// ==============================================================================
// CHALLENGER 1: SUITE 3 - CIRCUIT BREAKER TRANSITIONS & CANARY PROBE
// ==============================================================================

test('Challenger 1 [Circuit Breaker]: State transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED on successful probe', async () => {
  const cbKey = 'challenger_state_cycle_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  // 1. Initial state is CLOSED
  assert.equal(getCircuitBreakerStatus(cbKey).state, 'CLOSED');

  // 2. 4 failures do not trip (requires minimum 5 requests)
  for (let i = 0; i < 4; i++) {
    await assert.rejects(
      () => resilientDiscordRequest(async () => {
        const err = new Error('500 Server Error');
        err.status = 500;
        throw err;
      }, { circuitBreakerKey: cbKey, maxRetries: 0 }),
      (err) => err.status === 500
    );
  }
  assert.equal(getCircuitBreakerStatus(cbKey).state, 'CLOSED', 'Must remain CLOSED with 4 requests');

  // 3. 5th failure trips the breaker to OPEN
  await assert.rejects(
    () => resilientDiscordRequest(async () => {
      const err = new Error('500 Server Error');
      err.status = 500;
      throw err;
    }, { circuitBreakerKey: cbKey, maxRetries: 0 }),
    (err) => err.status === 500
  );
  assert.equal(getCircuitBreakerStatus(cbKey).state, 'OPEN', 'Must trip to OPEN on 5th failure');

  // 4. Simulate cooldown expiration -> HALF_OPEN
  cb.openUntil = Date.now() - 100;
  const statusHalf = getCircuitBreakerStatus(cbKey);
  assert.equal(statusHalf.state, 'HALF_OPEN', 'Status should reflect HALF_OPEN once cooldown expires');

  // 5. Successful canary probe restores to CLOSED
  const probeRes = await resilientDiscordRequest(async () => {
    return { canary: 'healthy' };
  }, { circuitBreakerKey: cbKey });
  assert.deepEqual(probeRes, { canary: 'healthy' });

  const statusClosed = getCircuitBreakerStatus(cbKey);
  assert.equal(statusClosed.state, 'CLOSED', 'Successful probe must reset circuit breaker to CLOSED');
  assert.equal(statusClosed.failures, 0);
});

test('Challenger 1 [Circuit Breaker]: Probe failure in HALF_OPEN trips circuit back to OPEN with fresh cooldown', async () => {
  const cbKey = 'challenger_probe_reopen_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  // Force into HALF_OPEN
  cb.state = 'OPEN';
  cb.openUntil = Date.now() - 50;

  // Failing probe
  await assert.rejects(
    () => resilientDiscordRequest(async () => {
      const err = new Error('503 Service Unavailable');
      err.status = 503;
      throw err;
    }, { circuitBreakerKey: cbKey, maxRetries: 0 }),
    (err) => err.status === 503
  );

  // Must transition back to OPEN with openUntil in the future
  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'OPEN', 'Failed probe must re-open circuit breaker');
  assert.ok(status.openUntil > Date.now());
});

test('Challenger 1 [Canary Probe]: Concurrent probe protection rejects secondary requests during canary execution', async () => {
  const cbKey = 'challenger_canary_mutex_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  cb.state = 'OPEN';
  cb.openUntil = Date.now() - 50; // Ready for probe

  let resolveCanary;
  const canaryPromise = resilientDiscordRequest(async () => {
    await new Promise((res) => { resolveCanary = res; });
    return { canary: 'done' };
  }, { circuitBreakerKey: cbKey });

  // Concurrently attempt 3 other requests while canary is in-flight
  const rejectedPromises = [1, 2, 3].map(() =>
    assert.rejects(
      () => resilientDiscordRequest(async () => ({ other: 'req' }), { circuitBreakerKey: cbKey }),
      (err) => {
        assert.equal(err.name, 'DiscordCircuitOpenError');
        return true;
      }
    )
  );

  await Promise.all(rejectedPromises);

  // Release canary
  resolveCanary();
  const canaryResult = await canaryPromise;
  assert.equal(canaryResult.canary, 'done');

  // Breaker is now CLOSED and normal calls proceed
  assert.equal(getCircuitBreakerStatus(cbKey).state, 'CLOSED');
});

// ==============================================================================
// CHALLENGER 1: SUITE 4 - 4XX FAIL-FAST & CANARY CLIENT ERROR RECOVERY
// ==============================================================================

test('Challenger 1 [Fail-Fast]: Client errors (400, 401, 403, 404) fail immediately without retries or tripping breaker', async () => {
  const cbKey = 'challenger_client_failfast_' + Date.now();
  resetCircuitBreaker(cbKey);

  for (const statusCode of [400, 401, 403, 404]) {
    let callCount = 0;
    await assert.rejects(
      () => resilientDiscordRequest(async () => {
        callCount++;
        const err = new Error(`Discord Client Error ${statusCode}`);
        err.status = statusCode;
        throw err;
      }, { circuitBreakerKey: cbKey, maxRetries: 3 }),
      (err) => err.status === statusCode
    );
    assert.equal(callCount, 1, `Status ${statusCode} must fail-fast on attempt 0 without retries`);
  }

  // Client errors should not count as breaker failures
  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.failures, 0);
  assert.equal(status.state, 'CLOSED');
});

test('Challenger 1 [Canary Probe]: Probe returning 400 Client Error marks circuit CLOSED (service is reachable)', async () => {
  const cbKey = 'challenger_probe_4xx_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  cb.state = 'OPEN';
  cb.openUntil = Date.now() - 50;

  // Probe fails with 400 Bad Request (e.g. invalid payload, but Discord API is reachable)
  await assert.rejects(
    () => resilientDiscordRequest(async () => {
      const err = new Error('Bad Request');
      err.status = 400;
      throw err;
    }, { circuitBreakerKey: cbKey }),
    (err) => err.status === 400
  );

  // Circuit should have recovered to CLOSED because Discord responded
  assert.equal(getCircuitBreakerStatus(cbKey).state, 'CLOSED');
});

// ==============================================================================
// CHALLENGER 1: SUITE 5 - ANTI-RAID 20-BOT BURST SPIKE SIMULATION
// ==============================================================================

test('Challenger 1 [Anti-Raid]: Simulated 20-bot concurrent raid triggers lockdown and blocks subsequent attempts', () => {
  const raidGuildId = 'guild_raid_attack_' + Date.now();
  BotGuard.resetGuildSpike(raidGuildId);

  // Simulate 20 bot accounts attempting to create tickets in the exact same moment
  const results = [];
  for (let botIndex = 1; botIndex <= 20; botIndex++) {
    const res = BotGuard.checkGuildTicketVelocity(raidGuildId, {
      maxTicketsPerWindow: 10,
      windowMs: 60_000,
      spikeBurstThreshold: 4,
      spikeWindowMs: 10_000,
      lockdownDurationMs: 60_000,
    });
    results.push({ botIndex, ...res });
  }

  // First 4 bots reach the threshold
  const allowed = results.filter((r) => r.allowed);
  const blocked = results.filter((r) => !r.allowed);

  assert.equal(allowed.length, 4, 'Exactly 4 tickets should be permitted before lockdown takes effect');
  assert.equal(blocked.length, 16, 'Remaining 16 bot attempts must be blocked by Anti-Raid lockdown');

  // Verify all blocked requests are flagged as isRaidLocked
  for (const b of blocked) {
    assert.equal(b.isRaidLocked, true);
    assert.ok(b.retryAfterSeconds > 0);
    assert.match(b.reason, /Anti-Raid/);
  }

  // Guild is confirmed in lockdown
  assert.equal(BotGuard.isGuildInRaidLockdown(raidGuildId), true);
  const raidStatus = BotGuard.getGuildRaidStatus(raidGuildId);
  assert.equal(raidStatus.inLockdown, true);
  assert.equal(raidStatus.spikeCount, 4);

  // Another guild is completely unaffected (isolation)
  const safeGuildId = 'guild_safe_' + Date.now();
  const safeRes = BotGuard.checkGuildTicketVelocity(safeGuildId);
  assert.equal(safeRes.allowed, true, 'Unrelated guild must not be locked down');

  // Admin resets spike -> guild is unlocked
  BotGuard.resetGuildSpike(raidGuildId);
  assert.equal(BotGuard.isGuildInRaidLockdown(raidGuildId), false);
  const afterReset = BotGuard.checkGuildTicketVelocity(raidGuildId);
  assert.equal(afterReset.allowed, true);
});

// ==============================================================================
// CHALLENGER 1: SUITE 6 - BUTTON CONCURRENCY, IN-FLIGHT MUTEX & DEBOUNCE
// ==============================================================================

test('Challenger 1 [Button Concurrency]: Rapid double-click race condition is blocked by in-flight mutex', () => {
  const interaction = {
    user: { id: 'attacker_user_1' },
    customId: 'ticket_claim_btn',
  };

  // Click 1 acquires lock
  const lock1 = BotGuard.acquireButtonLock(interaction);
  assert.equal(lock1.acquired, true);

  // Click 2 while Click 1 in-flight is rejected immediately
  const lock2 = BotGuard.acquireButtonLock(interaction);
  assert.equal(lock2.acquired, false);
  assert.equal(lock2.reason, 'IN_FLIGHT');

  // Different user clicking same button at same time succeeds (independent mutex)
  const diffUserInteraction = {
    user: { id: 'legit_user_2' },
    customId: 'ticket_claim_btn',
  };
  const diffLock = BotGuard.acquireButtonLock(diffUserInteraction);
  assert.equal(diffLock.acquired, true);
  diffLock.release();

  // Same user clicking different button at same time succeeds
  const diffButtonInteraction = {
    user: { id: 'attacker_user_1' },
    customId: 'ticket_close_btn',
  };
  const diffBtnLock = BotGuard.acquireButtonLock(diffButtonInteraction);
  assert.equal(diffBtnLock.acquired, true);
  diffBtnLock.release();

  // Release lock 1
  lock1.release();
});

test('Challenger 1 [Button Debounce]: Sliding debounce cooldown rejects rapid clicks post-release until expired', async () => {
  const interaction = {
    user: { id: 'debounce_user_3' },
    customId: 'ticket_open_btn',
  };

  const lock = BotGuard.acquireButtonLock(interaction, { cooldownMs: 150 });
  assert.equal(lock.acquired, true);
  lock.release(); // Releases lock, sets 150ms cooldown

  // Immediate subsequent click -> rejected with COOLDOWN
  const immediateClick = BotGuard.acquireButtonLock(interaction);
  assert.equal(immediateClick.acquired, false);
  assert.equal(immediateClick.reason, 'COOLDOWN');
  assert.ok(immediateClick.retryAfterSeconds >= 1);

  // Wait for cooldown to expire
  await new Promise((res) => setTimeout(res, 180));

  // Click after cooldown -> acquires lock again
  const afterCooldownClick = BotGuard.acquireButtonLock(interaction);
  assert.equal(afterCooldownClick.acquired, true);
  afterCooldownClick.release();
});

test('Challenger 1 [Button Mutex]: Safety timeout auto-cleans stuck in-flight locks to prevent permanent deadlock', async () => {
  const stuckInteraction = {
    user: { id: 'crashed_handler_user' },
    customId: 'stuck_btn',
  };

  // Acquire lock with short safety timeout (80ms)
  const lock = BotGuard.acquireButtonLock(stuckInteraction, { maxInFlightWait: 80 });
  assert.equal(lock.acquired, true);

  // Handler crashes and NEVER calls lock.release()!
  // Immediate attempt fails with IN_FLIGHT
  const failAttempt = BotGuard.acquireButtonLock(stuckInteraction);
  assert.equal(failAttempt.acquired, false);
  assert.equal(failAttempt.reason, 'IN_FLIGHT');

  // Wait 120ms for safety timeout to auto-clean
  await new Promise((res) => setTimeout(res, 120));

  // User should now be able to acquire lock again (no permanent deadlock)
  const recoveredLock = BotGuard.acquireButtonLock(stuckInteraction);
  assert.equal(recoveredLock.acquired, true, 'Safety timeout must unblock stuck user');
  recoveredLock.release();
});

// ==============================================================================
// CHALLENGER 1: SUITE 7 - GETOPENTICKETLIMIT EDGE CASES & PRIORITY MATRIX
// ==============================================================================

test('Challenger 1 [Ticket Limit]: getOpenTicketLimit handles null, negative, NaN and priority constraints', () => {
  // 1. Defaults and Fallbacks
  assert.equal(getOpenTicketLimit(undefined, undefined), DEFAULT_MAX_OPEN_TICKETS_PER_USER);
  assert.equal(getOpenTicketLimit(null, null), DEFAULT_MAX_OPEN_TICKETS_PER_USER);
  assert.equal(getOpenTicketLimit(0, 0), DEFAULT_MAX_OPEN_TICKETS_PER_USER);
  assert.equal(getOpenTicketLimit('', ''), DEFAULT_MAX_OPEN_TICKETS_PER_USER);
  assert.equal(getOpenTicketLimit(NaN, NaN), DEFAULT_MAX_OPEN_TICKETS_PER_USER);

  // 2. Negative numbers should safely fallback to default
  assert.equal(getOpenTicketLimit(-5, -10), DEFAULT_MAX_OPEN_TICKETS_PER_USER);

  // 3. Option cap vs Global cap priority
  // Option is stricter (1 < 5)
  assert.equal(getOpenTicketLimit(1, 5), 1);
  // Global is stricter (2 < 10)
  assert.equal(getOpenTicketLimit(10, 2), 2);
  // Option is 0 (no option limit), global is 7 -> effective limit is 7
  assert.equal(getOpenTicketLimit(0, 7), 7);
  // String coercion works correctly
  assert.equal(getOpenTicketLimit('3', '8'), 3);
  assert.equal(getOpenTicketLimit('8', '3'), 3);

  // 4. Equal limits
  assert.equal(getOpenTicketLimit(4, 4), 4);
});
