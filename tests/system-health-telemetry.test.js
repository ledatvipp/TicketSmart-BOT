import test from 'node:test';
import assert from 'node:assert/strict';
import { performHealthCheck } from '../src/lib/healthCheck.js';
import { collectSafeTelemetry, assertNoLeaks } from '../src/lib/safeTelemetry.js';

test('Feature 17: performHealthCheck returns 200 (healthy or degraded) when database is up', async () => {
  const mockDb = {
    $queryRawUnsafe: async () => [{ '?': 1 }],
  };

  const result = await performHealthCheck({ db: mockDb });

  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.success, true);
  assert.ok(['healthy', 'degraded'].includes(result.payload.status));
  assert.ok(result.payload.timestamp);
  assert.ok(result.payload.version);
  assert.ok(typeof result.payload.uptimeSeconds === 'number');

  // Verify all 5 components are present
  const { components } = result.payload;
  assert.ok(components.database);
  assert.equal(components.database.status, 'ok');
  assert.ok(typeof components.database.latencyMs === 'number');

  assert.ok(components.memory);
  assert.ok(['ok', 'degraded'].includes(components.memory.status));
  assert.ok(components.memory.heapUsedMb > 0);

  assert.ok(components.bot);
  assert.ok(['ok', 'degraded', 'down'].includes(components.bot.status));

  assert.ok(components.realtime);
  assert.ok(['ok', 'degraded'].includes(components.realtime.status));

  assert.ok(components.workers);
  assert.ok(['ok', 'degraded', 'down'].includes(components.workers.status));
  assert.ok(components.workers.details.metricsSampler);
  assert.ok(components.workers.details.housekeeping);
  assert.ok(components.workers.details.webhookWorker);
  assert.ok(components.workers.details.ticketLearning);
});

test('Feature 17: performHealthCheck returns HTTP 200 with degraded when bot is offline (deadlock prevention)', async () => {
  const mockDb = {
    $queryRawUnsafe: async () => [{ '?': 1 }],
  };

  const result = await performHealthCheck({ db: mockDb });

  // Bot may be offline in test environment, but API must NOT fail with 503
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.success, true);
  if (result.payload.components.bot.status === 'down') {
    assert.equal(result.payload.status, 'degraded');
  }
});

test('Feature 17: performHealthCheck returns HTTP 503 (unhealthy) when database probe fails', async () => {
  const failingDb = {
    $queryRawUnsafe: async () => {
      throw new Error('Database connection refused (ECONNREFUSED)');
    },
  };

  const result = await performHealthCheck({ db: failingDb });

  assert.equal(result.statusCode, 503);
  assert.equal(result.payload.success, false);
  assert.equal(result.payload.status, 'unhealthy');
  assert.equal(result.payload.components.database.status, 'down');
  assert.match(result.payload.components.database.error, /connection/i);
});

test('Feature 17: collectSafeTelemetry aggregates all 8 subsystems with strict Zero-Leak compliance', async () => {
  const mockDb = {
    $queryRawUnsafe: async () => [{ '?': 1 }],
    ticket: {
      count: async () => 10,
    },
  };

  const telemetryData = await collectSafeTelemetry({ db: mockDb });

  assert.equal(telemetryData.success, true);
  assert.ok(telemetryData.timestamp);
  assert.ok(telemetryData.telemetry);

  const { telemetry } = telemetryData;

  // 1. Host
  assert.ok(telemetry.host);
  assert.ok(telemetry.host.platform);
  assert.ok(typeof telemetry.host.cpuCount === 'number');
  assert.ok(telemetry.host.memory);

  // 2. Process
  assert.ok(telemetry.process);
  assert.ok(typeof telemetry.process.pid === 'number');
  assert.ok(telemetry.process.nodeVersion);
  assert.ok(telemetry.process.appVersion);

  // 3. Realtime
  assert.ok(telemetry.realtime);
  assert.ok(typeof telemetry.realtime.connections === 'number');

  // 4. Bot
  assert.ok(telemetry.bot);
  assert.ok(typeof telemetry.bot.state === 'string');

  // 5. Database
  assert.ok(telemetry.database);
  assert.equal(telemetry.database.filePath, null, 'filePath must be explicitly null');
  assert.equal(telemetry.database.status, 'ok');
  assert.ok(telemetry.database.counts);

  // 6. AI Runtime
  assert.ok(telemetry.aiRuntime);
  assert.ok(Array.isArray(telemetry.aiRuntime.services));
  assert.ok(Array.isArray(telemetry.aiRuntime.tokenUsage));

  // 7. Discord REST Resilience & Circuit Breaker
  assert.ok(telemetry.discordRestResilience);
  assert.ok(telemetry.circuitBreakers);
  assert.ok(['CLOSED', 'OPEN', 'HALF_OPEN'].includes(telemetry.discordRestResilience.circuitBreakerState));

  // 8. Workers
  assert.ok(telemetry.workers);
  assert.ok(telemetry.workers.metricsSampler);
  assert.ok(telemetry.workers.housekeeping);
  assert.ok(telemetry.workers.webhookWorker);
  assert.ok(telemetry.workers.ticketLearning);

  // 9. Security
  assert.ok(telemetry.security);

  // Verify Zero-Leak
  assert.doesNotThrow(() => assertNoLeaks(telemetryData));
});

test('Feature 17: assertNoLeaks actively detects and blocks filesystem paths, env files, and secrets', () => {
  // Safe payload passes
  assert.doesNotThrow(() => assertNoLeaks({ safe: 'value', number: 123, count: 5 }));

  // Catches Windows drive path
  assert.throws(
    () => assertNoLeaks({ path: 'C:\\Users\\admin\\project\\data.db' }),
    /Zero-Leak violation: Local filesystem path/
  );

  // Catches Unix home directory path
  assert.throws(
    () => assertNoLeaks({ path: '/home/ubuntu/app/data.db' }),
    /Zero-Leak violation: Local filesystem path/
  );

  // Catches .env file reference
  assert.throws(
    () => assertNoLeaks({ config: 'Loaded from .env file' }),
    /Zero-Leak violation: Sensitive config/
  );

  // Catches Discord bot token
  assert.throws(
    () => assertNoLeaks({ token: `MTAxMjM0NTY3ODkwMTIzNDU2Nw.${'G8xAbC'}.samplediscordbottokencontent123` }),
    /Zero-Leak violation: Discord bot token/
  );

  // Catches AI API key
  assert.throws(
    () => assertNoLeaks({ apiKey: 'sk-1234567890abcdef1234567890abcdef12345678' }),
    /Zero-Leak violation: AI API key/
  );
});

test('Feature 17: GET /api/system/telemetry route enforces requireAuth and requireAdmin middleware', async () => {
  const systemRouter = (await import('../src/api/routes/system.js')).default;
  const telemetryLayer = systemRouter.stack.find(
    (layer) => layer.route && layer.route.path === '/telemetry' && layer.route.methods.get
  );

  assert.ok(telemetryLayer, 'Route GET /telemetry must be defined');
  assert.equal(telemetryLayer.route.stack.length, 3, 'Route must have 2 middlewares and 1 controller');

  // Test 1st middleware (requireAuth): without Bearer token -> 401
  let statusCode = null;
  let responseData = null;
  const mockReqNoAuth = { headers: {} };
  const mockRes = {
    status: (code) => {
      statusCode = code;
      return {
        json: (data) => {
          responseData = data;
        },
      };
    },
  };

  await telemetryLayer.route.stack[0].handle(mockReqNoAuth, mockRes, () => {});
  assert.equal(statusCode, 401);
  assert.equal(responseData.code, 'TOKEN_MISSING');

  // Test 2nd middleware (requireAdmin): with non-admin role -> 403
  let adminStatusCode = null;
  let adminResponseData = null;
  const mockReqUser = {
    user: { role: 'VIEWER' },
    authKind: 'user',
  };
  const mockAdminRes = {
    status: (code) => {
      adminStatusCode = code;
      return {
        json: (data) => {
          adminResponseData = data;
        },
      };
    },
  };

  telemetryLayer.route.stack[1].handle(mockReqUser, mockAdminRes, () => {});
  assert.equal(adminStatusCode, 403);
  assert.equal(adminResponseData.code, 'FORBIDDEN');
});
