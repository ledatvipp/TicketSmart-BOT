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

test('Feature 15: parseRetryAfter correctly parses headers, body and enforces safety bounds', () => {
  // 1. Parse header in seconds
  const mockRespHeader = {
    headers: {
      get: (h) => (h.toLowerCase() === 'retry-after' ? '1.5' : null),
    },
  };
  const delay1 = parseRetryAfter(mockRespHeader);
  assert.ok(delay1 >= 1500 && delay1 <= 1650, `Delay should be ~1500ms + jitter, got ${delay1}`);

  // 2. Parse body retry_after in seconds
  const mockRespBody = {
    data: { retry_after: 0.25 },
  };
  const delay2 = parseRetryAfter(mockRespBody);
  assert.ok(delay2 >= 250 && delay2 <= 400, `Delay should be ~250ms + jitter, got ${delay2}`);

  // 3. Bound min delay (cannot be less than 100ms)
  const mockFast = { data: { retry_after: 0.01 } };
  const delayFast = parseRetryAfter(mockFast);
  assert.ok(delayFast >= 100, `Delay should be bounded to at least 100ms, got ${delayFast}`);

  // 4. Bound max delay (cannot exceed 15000ms + jitter)
  const mockHuge = { data: { retry_after: 999 } };
  const delayHuge = parseRetryAfter(mockHuge);
  assert.ok(delayHuge <= 15150, `Delay should be bounded to 15000ms + jitter, got ${delayHuge}`);
});

test('Feature 15: Normal execution succeeds on first attempt without retry delay', async () => {
  const cbKey = 'test_normal_' + Date.now();
  resetCircuitBreaker(cbKey);

  let calls = 0;
  const result = await resilientDiscordRequest(async () => {
    calls++;
    return { ok: true, id: 'msg_123' };
  }, { circuitBreakerKey: cbKey });

  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: true, id: 'msg_123' });

  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'CLOSED');
  assert.equal(status.failureRate, 0);
});

test('Feature 15: Bounded retries on 5xx server errors with exponential backoff', async () => {
  const cbKey = 'test_retry_5xx_' + Date.now();
  resetCircuitBreaker(cbKey);

  let calls = 0;
  const result = await resilientDiscordRequest(async ({ attempt }) => {
    calls++;
    if (attempt < 2) {
      const err = new Error('Discord 502 Bad Gateway');
      err.status = 502;
      throw err;
    }
    return { success: true, attempt };
  }, {
    circuitBreakerKey: cbKey,
    maxRetries: 3,
    baseDelayMs: 20, // Fast delay for unit tests
    maxDelayMs: 100,
  });

  assert.equal(calls, 3);
  assert.equal(result.success, true);
  assert.equal(result.attempt, 2);
});

test('Feature 15: Client 4xx errors (400, 401, 403) fail-fast immediately without retry', async () => {
  const cbKey = 'test_failfast_4xx_' + Date.now();
  resetCircuitBreaker(cbKey);

  let calls = 0;
  await assert.rejects(
    async () => {
      await resilientDiscordRequest(async () => {
        calls++;
        const err = new Error('Discord 401 Unauthorized');
        err.status = 401;
        throw err;
      }, {
        circuitBreakerKey: cbKey,
        maxRetries: 3,
        baseDelayMs: 20,
      });
    },
    (err) => {
      assert.equal(err.status, 401);
      return true;
    }
  );

  // Must have failed on the very first attempt without looping
  assert.equal(calls, 1);

  // Client errors should NOT count as circuit breaker failures
  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.failures, 0);
});

test('Feature 15: 404 Not Found returns null when ignoreNotFound is true', async () => {
  const cbKey = 'test_ignore_404_' + Date.now();
  resetCircuitBreaker(cbKey);

  let calls = 0;
  const result = await resilientDiscordRequest(async () => {
    calls++;
    const err = new Error('Discord 404 Unknown Message');
    err.status = 404;
    throw err;
  }, {
    circuitBreakerKey: cbKey,
    ignoreNotFound: true,
  });

  assert.equal(calls, 1);
  assert.equal(result, null);
});

test('Feature 15: 429 Too Many Requests retries according to Retry-After', async () => {
  const cbKey = 'test_429_retry_' + Date.now();
  resetCircuitBreaker(cbKey);

  let calls = 0;
  const result = await resilientDiscordRequest(async () => {
    calls++;
    if (calls === 1) {
      const err = new Error('Discord 429 Rate Limit');
      err.status = 429;
      err.headers = {
        get: (h) => (h.toLowerCase() === 'retry-after' ? '0.05' : null), // 50ms (will clamp to 100ms)
      };
      throw err;
    }
    return { ok: true, rateLimitedPreviously: true };
  }, {
    circuitBreakerKey: cbKey,
    maxRetries: 2,
  });

  assert.equal(calls, 2);
  assert.equal(result.rateLimitedPreviously, true);
});

test('Feature 15: Circuit Breaker trips OPEN when failure rate > 50% with minimum 5 requests', async () => {
  const cbKey = 'test_circuit_trip_' + Date.now();
  resetCircuitBreaker(cbKey);

  // Send 5 consecutive 500 errors (each with maxRetries: 0 to exhaust quickly)
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      async () => {
        await resilientDiscordRequest(async () => {
          const err = new Error('Discord 500 Internal Error');
          err.status = 500;
          throw err;
        }, {
          circuitBreakerKey: cbKey,
          maxRetries: 0,
        });
      },
      (err) => err.status === 500
    );
  }

  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'OPEN');
  assert.equal(status.failureRate, 1.0);
  assert.ok(status.openUntil > Date.now());

  // 6th request must FAIL FAST with DiscordCircuitOpenError without executing operation
  let operationCalled = false;
  await assert.rejects(
    async () => {
      await resilientDiscordRequest(async () => {
        operationCalled = true;
        return { ok: true };
      }, { circuitBreakerKey: cbKey });
    },
    (err) => {
      assert.equal(err.name, 'DiscordCircuitOpenError');
      assert.equal(err.code, 'CIRCUIT_OPEN');
      return true;
    }
  );

  assert.equal(operationCalled, false, 'Operation must not be called when circuit breaker is OPEN');
});

test('Feature 15: Circuit Breaker transitions to HALF_OPEN after cooldown and recovers to CLOSED on probe success', async () => {
  const cbKey = 'test_circuit_recover_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  // Force into OPEN state with expired openUntil
  cb.state = 'OPEN';
  cb.openUntil = Date.now() - 1000; // Cooldown expired

  // The next request should act as a probe in HALF_OPEN
  let probeExecuted = false;
  const result = await resilientDiscordRequest(async () => {
    probeExecuted = true;
    return { probePassed: true };
  }, { circuitBreakerKey: cbKey });

  assert.equal(probeExecuted, true);
  assert.equal(result.probePassed, true);

  // Circuit Breaker should have recovered to CLOSED!
  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'CLOSED');
  assert.equal(status.failures, 0);
});

test('Feature 15: In HALF_OPEN state, probe failure trips circuit back to OPEN', async () => {
  const cbKey = 'test_probe_fail_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  // Force into HALF_OPEN state
  cb.state = 'OPEN';
  cb.openUntil = Date.now() - 1000;

  await assert.rejects(
    async () => {
      await resilientDiscordRequest(async () => {
        const err = new Error('Probe 503 Service Unavailable');
        err.status = 503;
        throw err;
      }, {
        circuitBreakerKey: cbKey,
        maxRetries: 0,
      });
    },
    (err) => err.status === 503
  );

  // Must transition back to OPEN with a new cooldown
  const status = getCircuitBreakerStatus(cbKey);
  assert.equal(status.state, 'OPEN');
  assert.ok(status.openUntil > Date.now());
});

test('Feature 15: In HALF_OPEN state, only 1 probe is allowed concurrently', async () => {
  const cbKey = 'test_half_open_probe_concurrency_' + Date.now();
  resetCircuitBreaker(cbKey);
  const cb = getOrCreateCircuitBreaker(cbKey);

  cb.state = 'OPEN';
  cb.openUntil = Date.now() - 1000;

  // Start a slow probe request
  let finishSlowProbe;
  const slowProbePromise = resilientDiscordRequest(async () => {
    await new Promise((resolve) => { finishSlowProbe = resolve; });
    return { probe: 'ok' };
  }, { circuitBreakerKey: cbKey });

  // Concurrently attempt a second request while probe is in flight
  await assert.rejects(
    async () => {
      await resilientDiscordRequest(async () => {
        return { probe: 'second' };
      }, { circuitBreakerKey: cbKey });
    },
    (err) => {
      assert.equal(err.name, 'DiscordCircuitOpenError');
      return true;
    }
  );

  finishSlowProbe();
  const slowResult = await slowProbePromise;
  assert.equal(slowResult.probe, 'ok');

  // After successful probe, recovered to CLOSED
  assert.equal(getCircuitBreakerStatus(cbKey).state, 'CLOSED');
});
