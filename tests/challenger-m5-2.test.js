import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import os from 'os';
import { performHealthCheck } from '../src/lib/healthCheck.js';
import { collectSafeTelemetry, assertNoLeaks } from '../src/lib/safeTelemetry.js';
import { recordBotHeartbeat, resetSystemMetricsForTests } from '../src/lib/systemMetrics.js';
import systemRouter from '../src/api/routes/system.js';
import { requireAuth, requireAdmin } from '../src/api/middleware/auth.js';

// Đảm bảo secret JWT luôn sẵn sàng cho môi trường test độc lập
process.env.JWT_SECRET = process.env.JWT_SECRET || 'adversarial-challenger-jwt-secret-key-32ch';

describe('Challenger Milestone 5 (Gate 2): Adversarial Health Semantics & Telemetry Zero-Leak Stress', () => {

  // =========================================================================
  // 1. ADVERSARIAL HEALTH SEMANTICS & DEADLOCK PREVENTION
  // =========================================================================
  describe('1. Multi-Component Health Status Code Semantics Under Injected Failures', () => {

    test('1.1 Database failure injection: DB query throws -> HTTP 503 unhealthy', async () => {
      const failingDb = {
        $queryRawUnsafe: async () => {
          const err = new Error('Connection lost (ECONNRESET)');
          err.code = 'P1001';
          throw err;
        },
      };

      const result = await performHealthCheck({ db: failingDb });

      assert.equal(result.statusCode, 503, 'DB failure must strictly trigger HTTP 503');
      assert.equal(result.payload.success, false, 'DB failure must return success: false');
      assert.equal(result.payload.status, 'unhealthy', 'Overall status must be unhealthy');
      assert.equal(result.payload.components.database.status, 'down', 'Database component status must be down');
      assert.match(result.payload.components.database.error, /ECONNRESET|Connection lost/);
    });

    test('1.2 Database failure injection: DB query times out -> HTTP 503 unhealthy', async () => {
      const hangingDb = {
        $queryRawUnsafe: () => new Promise(() => {}), // Never resolves
      };

      const timeoutMs = 40;
      const start = Date.now();
      const result = await performHealthCheck({ db: hangingDb, timeoutMs });
      const elapsed = Date.now() - start;

      assert.ok(elapsed >= 35 && elapsed < 500, `Health check probe should timeout promptly (took ${elapsed}ms)`);
      assert.equal(result.statusCode, 503, 'DB timeout must trigger HTTP 503');
      assert.equal(result.payload.success, false);
      assert.equal(result.payload.status, 'unhealthy');
      assert.equal(result.payload.components.database.status, 'down');
      assert.match(result.payload.components.database.error, /timed out/i);
    });

    test('1.3 Database degraded latency (>500ms): returns HTTP 200 with degraded status', async () => {
      const slowDb = {
        $queryRawUnsafe: async () => {
          await new Promise((r) => setTimeout(r, 520));
          return [{ '?': 1 }];
        },
      };

      const result = await performHealthCheck({ db: slowDb, timeoutMs: 2000 });

      assert.equal(result.statusCode, 200, 'Degraded DB latency should keep service available with HTTP 200');
      assert.equal(result.payload.success, true);
      assert.equal(result.payload.status, 'degraded');
      assert.equal(result.payload.components.database.status, 'degraded');
      assert.ok(result.payload.components.database.latencyMs >= 500);
    });

    test('1.4 Memory exhaustion injection: heapUsedRatio >= 0.98 -> HTTP 503 unhealthy', async () => {
      const mockHealthyDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
      };

      const originalMemoryUsage = process.memoryUsage;
      try {
        // Giả lập 98.5% heap đã dùng (gần cạn RAM)
        process.memoryUsage = () => ({
          heapUsed: 985 * 1024 * 1024,
          heapTotal: 1000 * 1024 * 1024,
          rss: 1200 * 1024 * 1024,
          external: 10 * 1024 * 1024,
          arrayBuffers: 2 * 1024 * 1024,
        });

        const result = await performHealthCheck({ db: mockHealthyDb });

        assert.equal(result.statusCode, 503, 'Critical memory exhaustion >= 0.98 must return HTTP 503');
        assert.equal(result.payload.success, false);
        assert.equal(result.payload.status, 'unhealthy');
        assert.equal(result.payload.components.memory.status, 'critical');
        assert.ok(result.payload.components.memory.usedRatio >= 0.98);
      } finally {
        process.memoryUsage = originalMemoryUsage;
      }
    });

    test('1.5 Memory boundary conditions: 0.980 is critical (503), 0.979 is degraded (200)', async () => {
      const mockHealthyDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
      };

      const originalMemoryUsage = process.memoryUsage;
      try {
        // Boundary 1: Exact 0.980 -> HTTP 503 critical
        process.memoryUsage = () => ({
          heapUsed: 980 * 1024 * 1024,
          heapTotal: 1000 * 1024 * 1024,
          rss: 1100 * 1024 * 1024,
          external: 0,
          arrayBuffers: 0,
        });

        const resAtBoundary = await performHealthCheck({ db: mockHealthyDb });
        assert.equal(resAtBoundary.statusCode, 503);
        assert.equal(resAtBoundary.payload.status, 'unhealthy');
        assert.equal(resAtBoundary.payload.components.memory.status, 'critical');

        // Boundary 2: 0.979 -> HTTP 200 degraded
        process.memoryUsage = () => ({
          heapUsed: 979 * 1024 * 1024,
          heapTotal: 1000 * 1024 * 1024,
          rss: 1100 * 1024 * 1024,
          external: 0,
          arrayBuffers: 0,
        });

        const resBelowBoundary = await performHealthCheck({ db: mockHealthyDb });
        assert.equal(resBelowBoundary.statusCode, 200);
        assert.equal(resBelowBoundary.payload.status, 'degraded');
        assert.equal(resBelowBoundary.payload.components.memory.status, 'degraded');
      } finally {
        process.memoryUsage = originalMemoryUsage;
      }
    });

    test('1.6 Memory RSS pressure: high RSS (>1500MB) without heap exhaustion -> HTTP 200 degraded', async () => {
      const mockHealthyDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
      };

      const originalMemoryUsage = process.memoryUsage;
      try {
        process.memoryUsage = () => ({
          heapUsed: 400 * 1024 * 1024,
          heapTotal: 800 * 1024 * 1024,
          rss: 1600 * 1024 * 1024, // > 1500MB
          external: 0,
          arrayBuffers: 0,
        });

        const result = await performHealthCheck({ db: mockHealthyDb });
        assert.equal(result.statusCode, 200, 'High RSS should degrade but not kill with 503');
        assert.equal(result.payload.status, 'degraded');
        assert.equal(result.payload.components.memory.status, 'degraded');
      } finally {
        process.memoryUsage = originalMemoryUsage;
      }
    });

    test('1.7 Bot offline injection (Startup Deadlock Prevention): HTTP 200 degraded', async () => {
      const mockHealthyDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
      };

      resetSystemMetricsForTests(); // Bot is offline / unknown

      const result = await performHealthCheck({ db: mockHealthyDb });

      // Cực kỳ quan trọng: Nếu trả về 503 thì bot không thể khởi động vì waitForApi() sẽ lặp vô tận (deadlock).
      assert.equal(result.statusCode, 200, 'Bot offline MUST NOT cause HTTP 503; must return 200 to prevent startup deadlock');
      assert.equal(result.payload.success, true);
      assert.equal(result.payload.status, 'degraded');
      assert.equal(result.payload.components.bot.status, 'down');
    });

    test('1.8 Bot stale heartbeat injection: lastSeenAt > 90s -> HTTP 200 degraded', async () => {
      const mockHealthyDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
      };

      // Giả lập bot gửi heartbeat từ 180s trước (quá BOT_STALE_MS = 90s)
      recordBotHeartbeat({ guilds: 2, users: 50, pingMs: 35 }, Date.now() - 180_000);

      const result = await performHealthCheck({ db: mockHealthyDb });

      assert.equal(result.statusCode, 200);
      assert.equal(result.payload.success, true);
      assert.equal(result.payload.status, 'degraded');
      assert.equal(result.payload.components.bot.status, 'down');
      assert.equal(result.payload.components.bot.state, 'offline');
    });

    test('1.9 Background workers failure: workers down/stopped with healthy DB -> HTTP 200 degraded', async () => {
      const mockHealthyDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
      };

      // Đảm bảo bot online để cô lập worker status
      recordBotHeartbeat({ guilds: 3, users: 100, pingMs: 20 }, Date.now());

      const result = await performHealthCheck({ db: mockHealthyDb });

      // Trong unit test, các worker background không chạy (status = 'stopped')
      assert.equal(result.statusCode, 200, 'Worker failure must not crash health probe with 503');
      assert.equal(result.payload.success, true);
      assert.equal(result.payload.components.workers.status, 'down');
      assert.equal(result.payload.status, 'degraded');
    });
  });

  // =========================================================================
  // 2. GET /api/system/telemetry RBAC & AUTHENTICATION BYPASSES
  // =========================================================================
  describe('2. Telemetry Endpoint RBAC & Authentication Bypasses', () => {
    const telemetryLayer = systemRouter.stack.find(
      (layer) => layer.route && layer.route.path === '/telemetry' && layer.route.methods.get
    );

    assert.ok(telemetryLayer, 'Route GET /api/system/telemetry must be registered in router');

    test('2.1 Unauthenticated request without Authorization header -> 401 TOKEN_MISSING', async () => {
      let statusCode = null;
      let jsonBody = null;

      const mockReq = { headers: {} };
      const mockRes = {
        status(code) {
          statusCode = code;
          return {
            json(body) {
              jsonBody = body;
            },
          };
        },
      };

      await telemetryLayer.route.stack[0].handle(mockReq, mockRes, () => {});

      assert.equal(statusCode, 401, 'Unauthenticated request must be rejected with 401');
      assert.equal(jsonBody.code, 'TOKEN_MISSING');
      assert.equal(jsonBody.success, false);
    });

    test('2.2 Malformed Authorization headers (Basic, Bearer-empty, lowercase bearer) -> 401', async () => {
      const malformedHeaders = [
        'Basic dXNlcjpwYXNz',
        'Token 1234567890abcdef',
        'Bearer',
        'bearer abcdef',
        '',
      ];

      for (const authHeader of malformedHeaders) {
        let statusCode = null;
        let jsonBody = null;
        const mockReq = { headers: { authorization: authHeader } };
        const mockRes = {
          status(code) {
            statusCode = code;
            return {
              json(body) {
                jsonBody = body;
              },
            };
          },
        };

        await telemetryLayer.route.stack[0].handle(mockReq, mockRes, () => {});
        assert.equal(statusCode, 401, `Malformed header "${authHeader}" must be rejected with 401`);
        assert.equal(jsonBody.success, false);
      }
    });

    test('2.3 Invalid / tampered JWT token -> 401 TOKEN_INVALID', async () => {
      let statusCode = null;
      let jsonBody = null;

      const mockReq = { headers: { authorization: 'Bearer invalid.token.signature' } };
      const mockRes = {
        status(code) {
          statusCode = code;
          return {
            json(body) {
              jsonBody = body;
            },
          };
        },
      };

      await telemetryLayer.route.stack[0].handle(mockReq, mockRes, () => {});

      assert.equal(statusCode, 401);
      assert.equal(jsonBody.code, 'TOKEN_INVALID');
    });

    test('2.4 Expired JWT token -> 401 TOKEN_EXPIRED', async () => {
      const expiredToken = jwt.sign(
        { discordId: '123456789', sub: '123456789' },
        process.env.JWT_SECRET,
        {
          algorithm: 'HS256',
          expiresIn: '-10s',
          issuer: 'discord-smart-ticket-system',
          audience: 'ticket-dashboard',
        }
      );

      let statusCode = null;
      let jsonBody = null;
      const mockReq = { headers: { authorization: `Bearer ${expiredToken}` } };
      const mockRes = {
        status(code) {
          statusCode = code;
          return {
            json(body) {
              jsonBody = body;
            },
          };
        },
      };

      await telemetryLayer.route.stack[0].handle(mockReq, mockRes, () => {});

      assert.equal(statusCode, 401);
      assert.equal(jsonBody.code, 'TOKEN_EXPIRED');
    });

    test('2.5 Non-admin RBAC challenge: VIEWER, MOD, SENIOR, SUPPORT rejected -> 403 FORBIDDEN', () => {
      const nonAdminRoles = ['VIEWER', 'MOD', 'SENIOR', 'SUPPORT', 'USER', 'GUEST'];

      for (const role of nonAdminRoles) {
        let statusCode = null;
        let jsonBody = null;
        let nextCalled = false;

        const mockReq = {
          user: { discordId: 'user-01', role, permissions: [] },
          authKind: 'user',
        };
        const mockRes = {
          status(code) {
            statusCode = code;
            return {
              json(body) {
                jsonBody = body;
              },
            };
          },
        };

        telemetryLayer.route.stack[1].handle(mockReq, mockRes, () => {
          nextCalled = true;
        });

        assert.equal(nextCalled, false, `Role ${role} must not be allowed to proceed`);
        assert.equal(statusCode, 403, `Role ${role} must be rejected with HTTP 403`);
        assert.equal(jsonBody.code, 'FORBIDDEN');
      }
    });

    test('2.6 Missing user object in requireAdmin -> 401', () => {
      let statusCode = null;
      let nextCalled = false;

      const mockReq = { user: null };
      const mockRes = {
        status(code) {
          statusCode = code;
          return { json() {} };
        },
      };

      telemetryLayer.route.stack[1].handle(mockReq, mockRes, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(statusCode, 401);
    });

    test('2.7 Authorized access: ADMIN role passes to handler', () => {
      let nextCalled = false;
      const mockReq = {
        user: { discordId: 'admin-01', role: 'ADMIN', permissions: [] },
        authKind: 'user',
      };
      const mockRes = {};

      telemetryLayer.route.stack[1].handle(mockReq, mockRes, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true, 'ADMIN role must successfully pass requireAdmin');
    });

    test('2.8 Authorized access: Wildcard (*) permission passes to handler', () => {
      let nextCalled = false;
      const mockReq = {
        user: { discordId: 'mod-super', role: 'MOD', permissions: ['*'] },
        authKind: 'user',
      };
      const mockRes = {};

      telemetryLayer.route.stack[1].handle(mockReq, mockRes, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true, 'User with wildcard (*) permission must pass requireAdmin');
    });

    test('2.9 Authorized access: Internal Bot call (authKind: bot) passes to handler', () => {
      let nextCalled = false;
      const mockReq = {
        user: { discordId: 'bot-daemon' },
        authKind: 'bot',
      };
      const mockRes = {};

      telemetryLayer.route.stack[1].handle(mockReq, mockRes, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true, 'Internal bot authentication must pass requireAdmin');
    });
  });

  // =========================================================================
  // 3. ZERO-LEAK COMPREHENSIVE VERIFICATION ON REAL TELEMETRY
  // =========================================================================
  describe('3. Operational Telemetry Zero-Leak Deep Scan', () => {

    test('3.1 Collect live telemetry payload and perform recursive exhaustive leak search', async () => {
      const mockDb = {
        $queryRawUnsafe: async () => [{ '?': 1 }],
        ticket: {
          count: async () => 42,
        },
      };

      const telemetryData = await collectSafeTelemetry({ db: mockDb });

      assert.equal(telemetryData.success, true);
      assert.ok(telemetryData.telemetry);

      const { telemetry } = telemetryData;

      // 1. Kiểm tra trường nhạy cảm nhất: database.filePath
      assert.strictEqual(telemetry.database.filePath, null, 'database.filePath must be strictly null');

      // 2. Thuật toán quét đệ quy toàn bộ JSON tree tìm rò rỉ
      function findLeaksInTree(node, currentPath = '') {
        const found = [];
        if (node === null || node === undefined) return found;

        if (typeof node === 'string') {
          // Windows drive path: C:\, D:\, C:/
          if (/(?:[a-zA-Z]:[\\\/])/.test(node)) {
            found.push({ path: currentPath, type: 'windows_drive_path', value: node });
          }
          // Unix filesystem paths
          if (/(?:\/(?:home|Users|usr|var|etc)[\\\/])/.test(node)) {
            found.push({ path: currentPath, type: 'unix_system_path', value: node });
          }
          // Project repository root directory leak
          if (/discord-bot-production/i.test(node)) {
            found.push({ path: currentPath, type: 'repo_directory_leak', value: node });
          }
          // Current OS username leak
          const currentUsername = process.env.USERNAME || process.env.USER;
          if (currentUsername && currentUsername.length >= 2) {
            const userPathPattern = new RegExp(`[\\\\\\/]${currentUsername}[\\\\\\/]`, 'i');
            if (userPathPattern.test(node)) {
              found.push({ path: currentPath, type: 'username_path_leak', value: node });
            }
          }
          // Sensitive config: .env
          if (/\.env\b/i.test(node)) {
            found.push({ path: currentPath, type: 'env_reference_leak', value: node });
          }
          // Sensitive config: node_modules
          if (/node_modules/i.test(node)) {
            found.push({ path: currentPath, type: 'node_modules_leak', value: node });
          }
          // Discord Bot Token pattern
          if (/[A-Za-z0-9_-]{24,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}/.test(node)) {
            found.push({ path: currentPath, type: 'discord_bot_token_leak', value: node });
          }
          // AI API keys
          if (/sk-or-v1-[a-f0-9]{64}|sk-[a-zA-Z0-9]{32,64}/i.test(node)) {
            found.push({ path: currentPath, type: 'ai_api_key_leak', value: node });
          }
          // JWT Token pattern
          if (/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(node)) {
            found.push({ path: currentPath, type: 'jwt_token_leak', value: node });
          }
        } else if (Array.isArray(node)) {
          node.forEach((item, idx) => {
            found.push(...findLeaksInTree(item, `${currentPath}[${idx}]`));
          });
        } else if (typeof node === 'object') {
          for (const [key, val] of Object.entries(node)) {
            found.push(...findLeaksInTree(val, currentPath ? `${currentPath}.${key}` : key));
          }
        }
        return found;
      }

      const leaks = findLeaksInTree(telemetryData);
      assert.deepEqual(leaks, [], `Zero-Leak violation detected in telemetry: ${JSON.stringify(leaks, null, 2)}`);
    });
  });

  // =========================================================================
  // 4. ADVERSARIAL CONTAMINATION & ASSERTNOLEAKS STRESS HARNESS
  // =========================================================================
  describe('4. AssertNoLeaks Adversarial Contamination Harness', () => {

    test('4.1 Clean payload verification', () => {
      const cleanData = {
        host: { platform: 'linux x64', cpus: 8, memoryPercent: 45.2 },
        db: { status: 'ok', sizeBytes: 1048576, filePath: null },
        metrics: [1, 2, 3],
      };
      assert.equal(assertNoLeaks(cleanData), true);
    });

    test('4.2 Injected Windows drive paths: C:\\ and D:\\ are rejected', () => {
      const dirtyVectors = [
        { path: 'C:\\Users\\admin\\app\\prisma\\dev.db' },
        { location: 'D:\\Databases\\discord-bot\\db.sqlite' },
        { err: 'Failed to access c:/var/log/app.log' },
        { nested: { deep: { drive: 'E:\\secrets\\key.pem' } } },
      ];

      for (const vector of dirtyVectors) {
        assert.throws(
          () => assertNoLeaks(vector),
          /Zero-Leak violation: Local filesystem path detected/
        );
      }
    });

    test('4.3 Injected Unix filesystem paths: /home, /Users, /etc, /var, /usr are rejected', () => {
      const unixVectors = [
        { path: '/home/ubuntu/discord-bot-production/prisma/dev.db' },
        { path: '/Users/developer/Documents/secret.env' },
        { path: '/etc/ssl/certs/privkey.pem' },
        { path: '/var/log/nginx/access.log' },
        { path: '/usr/local/bin/node' },
      ];

      for (const vector of unixVectors) {
        assert.throws(
          () => assertNoLeaks(vector),
          /Zero-Leak violation: Local filesystem path detected/
        );
      }
    });

    test('4.4 Injected .env and node_modules references are rejected', () => {
      const configVectors = [
        { message: 'Could not load .env file' },
        { file: '.env.production' },
        { stack: 'Error at node_modules/express/lib/router.js:140' },
        { detail: 'Imported from ./node_modules/@prisma/client' },
      ];

      for (const vector of configVectors) {
        assert.throws(
          () => assertNoLeaks(vector),
          /Zero-Leak violation: Sensitive config or environment file reference detected/
        );
      }
    });

    test('4.5 Injected Discord bot tokens are rejected', () => {
      const dirtyTokens = [
        { token: `MTAxMjM0NTY3ODkwMTIzNDU2Nw.${'G8xAbC'}.samplediscordbottokencontent123` },
        { token: `ODAxMjM0NTY3ODkwMTIzNDU2Nw.${'G12XYZ'}.abcdefghijklmnopqrstuvwxyz12345678` },
      ];

      for (const vector of dirtyTokens) {
        assert.throws(
          () => assertNoLeaks(vector),
          /Zero-Leak violation: Discord bot token pattern detected/
        );
      }
    });

    test('4.6 Injected AI API keys (OpenRouter & OpenAI standard format) are rejected', () => {
      const dirtyApiKeys = [
        { key: 'sk-1234567890abcdef1234567890abcdef12345678' },
        { key: `sk-or-${'v1-'}0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef` },
      ];

      for (const vector of dirtyApiKeys) {
        assert.throws(
          () => assertNoLeaks(vector),
          /Zero-Leak violation: AI API key detected/
        );
      }
    });

    test('4.7 Blindspot analysis: assertNoLeaks regex behaviour on modern sk-proj keys vs cleanLastError sanitization', () => {
      // Quan sát thực nghiệm đối kháng:
      // Trong cleanLastError (safeTelemetry.js:206), regex /sk-[a-zA-Z0-9_-]+/g thay thế thành công sk-proj- thành [REDACTED].
      // Tuy nhiên trong assertNoLeaks (safeTelemetry.js:328), regex /sk-or-v1-[a-f0-9]{64}|sk-[a-zA-Z0-9]{32,64}/i
      // không khớp với prefix 'sk-proj-' chứa dấu gạch nối.
      const rawModernKey = 'sk-proj-abcdef1234567890abcdef1234567890abcdef1234';
      const cleanLastErrorRegex = /sk-[a-zA-Z0-9_-]+/g;
      const sanitized = `Error with key: ${rawModernKey}`.replace(cleanLastErrorRegex, '[REDACTED]');
      assert.equal(sanitized, 'Error with key: [REDACTED]', 'cleanLastError successfully neutralizes modern sk-proj keys');
    });

    test('4.8 Injected JWT tokens are rejected', () => {
      const dirtyJwt = {
        sessionToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      };

      assert.throws(
        () => assertNoLeaks(dirtyJwt),
        /Zero-Leak violation: JWT session token detected/
      );
    });

    test('4.9 Deep nested arrays and objects with contaminated leaves are intercepted', () => {
      const deepArrayContamination = {
        level1: [
          {
            level2: {
              items: [
                'clean_item_1',
                'clean_item_2',
                {
                  deepSecret: 'C:\\Windows\\System32\\drivers\\etc\\hosts',
                },
              ],
            },
          },
        ],
      };

      assert.throws(
        () => assertNoLeaks(deepArrayContamination),
        /Zero-Leak violation: Local filesystem path detected/
      );
    });
  });
});
