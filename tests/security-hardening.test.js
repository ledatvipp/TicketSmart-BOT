// Kiểm thử các lớp phòng thủ thuần (không cần DB): CSP, Host guard, allowlist IP của bot,
// bot privilege guard, posture, metrics và phân tích User-Agent.
import test from 'node:test';
import assert from 'node:assert/strict';

const { buildContentSecurityPolicy, createHostGuard, isHostCheckEnabled, createOriginGuard, securityHeaders } = await import('../src/api/middleware/security.js');
const { parseAllowedIps, botIpAllowed, isValidBotRequest } = await import('../src/api/middleware/botAuth.js');
const { createBotPrivilegeGuard } = await import('../src/api/middleware/botPrivilege.js');
const { evaluateSecurityPosture } = await import('../src/lib/securityPosture.js');
const { cpuPercentBetween, recordBotHeartbeat, getBotStatus, BOT_STALE_MS, resetSystemMetricsForTests } = await import('../src/lib/systemMetrics.js');
const { describeUserAgent, normalizeIp, requestAddresses } = await import('../src/lib/clientInfo.js');
const { sanitizeMetadata } = await import('../src/lib/securityEvents.js');

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (key, value) => { res.headers[key.toLowerCase()] = value; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  res.type = () => res;
  res.send = (payload) => { res.body = payload; return res; };
  return res;
}

function fakeReq({ headers = {}, ip = '203.0.113.9', remote = ip, path = '/api/x', method = 'GET', secure = false } = {}) {
  return { headers, ip, socket: { remoteAddress: remote }, path, method, secure, originalUrl: path };
}

async function withEnv(values, fn) {
  const previous = {};
  for (const key of Object.keys(values)) { previous[key] = process.env[key]; if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key]; }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

test('CSP luôn bật, cho phép Google Fonts và chỉ cho websocket của origin đã cấu hình', () => {
  const csp = buildContentSecurityPolicy({ env: { WEB_ORIGIN: 'https://ticket.example.com, http://localhost:5173' } });
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(?:;|$)/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), 'script không được unsafe-inline');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /fonts\.googleapis\.com/);
  assert.match(csp, /fonts\.gstatic\.com/);
  assert.match(csp, /connect-src 'self' wss:\/\/ticket\.example\.com ws:\/\/localhost:5173/);
  assert.ok(!csp.includes('upgrade-insecure-requests'));
  assert.ok(buildContentSecurityPolicy({ env: {}, upgradeInsecure: true }).includes('upgrade-insecure-requests'));
});

test('security headers luôn có, HSTS chỉ khi kết nối an toàn', async () => {
  await withEnv({ NODE_ENV: 'test' }, () => {
    const plain = fakeRes();
    securityHeaders(fakeReq({ secure: false }), plain, () => {});
    assert.equal(plain.headers['x-content-type-options'], 'nosniff');
    assert.equal(plain.headers['x-frame-options'], 'DENY');
    assert.ok(plain.headers['content-security-policy']);
    assert.equal(plain.headers['strict-transport-security'], undefined, 'không gửi HSTS qua HTTP thuần');

    const secure = fakeRes();
    securityHeaders(fakeReq({ secure: true }), secure, () => {});
    assert.match(secure.headers['strict-transport-security'], /max-age=31536000/);
  });
});

test('Host guard: bật theo WEB_ORIGIN, từ chối Host lạ nhưng cho loopback và bot hợp lệ', async () => {
  const env = { WEB_ORIGIN: 'https://ticket.example.com', PUBLIC_BASE_URL: '', API_URL: '', DISCORD_REDIRECT_URI: '', ALLOWED_HOSTS: 'alt.example.com' };
  assert.equal(isHostCheckEnabled(env), true);
  assert.equal(isHostCheckEnabled({ ...env, HOST_CHECK: 'false' }), false);
  assert.equal(isHostCheckEnabled({}), false, 'không cấu hình thì không bật để tránh làm hỏng cài đặt cũ');

  const reports = [];
  const guard = createHostGuard({ env, report: (event) => reports.push(event) });
  const run = (host, extra = {}) => { const res = fakeRes(); let passed = false; guard(fakeReq({ headers: { host, ...extra } }), res, () => { passed = true; }); return { res, passed }; };

  assert.equal(run('ticket.example.com').passed, true);
  assert.equal(run('ALT.example.com:443').passed, true);
  assert.equal(run('localhost:25555').passed, true);
  const evil = run('evil.example.net');
  assert.equal(evil.passed, false);
  assert.equal(evil.res.statusCode, 421);
  assert.equal(reports.at(-1).type, 'host.blocked');

  await withEnv({ BOT_API_SECRET: 'b'.repeat(40), BOT_API_ALLOWED_IPS: undefined }, () => {
    assert.equal(run('internal-service', { 'x-bot-secret': 'b'.repeat(40) }).passed, true, 'bot có secret hợp lệ không bị chặn theo Host');
    assert.equal(run('internal-service', { 'x-bot-secret': 'wrong' }).passed, false);
  });
});

test('Origin guard báo sự kiện khi origin lạ gửi request ghi', () => {
  const reports = [];
  const guard = createOriginGuard(['https://ok.example.com'], { report: (event) => reports.push(event) });
  const attempt = (method, origin) => { const res = fakeRes(); let passed = false; guard(fakeReq({ method, headers: origin ? { origin } : {} }), res, () => { passed = true; }); return { res, passed }; };
  assert.equal(attempt('POST', 'https://ok.example.com').passed, true);
  assert.equal(attempt('POST').passed, true, 'bot/server không gửi Origin');
  assert.equal(attempt('GET', 'https://evil.example').passed, true, 'GET không thay đổi trạng thái');
  const blocked = attempt('DELETE', 'https://evil.example');
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 403);
  assert.equal(reports.length, 1);
});

test('BOT_API_ALLOWED_IPS: parse IP/CIDR/localhost và báo mục sai', () => {
  const parsed = parseAllowedIps('127.0.0.1, ::1, 10.0.0.0/8, localhost, 300.1.1.1, 10.0.0.0/99, abc');
  assert.equal(parsed.configured, true);
  assert.deepEqual(parsed.invalid, ['300.1.1.1', '10.0.0.0/99', 'abc']);
  assert.equal(parseAllowedIps('').configured, false);
  assert.equal(parseAllowedIps('   ').configured, false);
});

test('bot allowlist: IP ngoài danh sách và X-Forwarded-For giả mạo đều bị từ chối', async () => {
  const secret = 's'.repeat(48);
  await withEnv({ BOT_API_SECRET: secret, BOT_API_ALLOWED_IPS: '127.0.0.1,::1' }, () => {
    const local = fakeReq({ headers: { 'x-bot-secret': secret }, ip: '127.0.0.1', remote: '127.0.0.1' });
    assert.equal(botIpAllowed(local), true);
    assert.equal(isValidBotRequest(local), true);
    assert.equal(isValidBotRequest(fakeReq({ headers: { 'x-bot-secret': secret }, ip: '::ffff:127.0.0.1', remote: '::ffff:127.0.0.1' })), true, 'IPv4-mapped IPv6 được chuẩn hoá');

    const remote = fakeReq({ headers: { 'x-bot-secret': secret }, ip: '198.51.100.20', remote: '198.51.100.20' });
    assert.equal(isValidBotRequest(remote), false, 'secret đúng nhưng IP lạ');

    // Kẻ tấn công ngoài nhét 127.0.0.1 vào X-Forwarded-For để giả làm bot nội bộ.
    const spoof = fakeReq({ headers: { 'x-bot-secret': secret, 'x-forwarded-for': '127.0.0.1' }, ip: '198.51.100.20', remote: '198.51.100.20' });
    assert.equal(isValidBotRequest(spoof), false);

    // Proxy cục bộ chuyển tiếp request của kẻ lạ: socket là loopback nhưng chuỗi forwarded chứa IP ngoài.
    const proxied = fakeReq({ headers: { 'x-bot-secret': secret, 'x-forwarded-for': '198.51.100.20' }, ip: '198.51.100.20', remote: '127.0.0.1' });
    assert.equal(isValidBotRequest(proxied), false);
  });
  await withEnv({ BOT_API_SECRET: secret, BOT_API_ALLOWED_IPS: undefined }, () => {
    assert.equal(isValidBotRequest(fakeReq({ headers: { 'x-bot-secret': secret } })), true, 'không cấu hình allowlist = hành vi cũ');
    assert.equal(isValidBotRequest(fakeReq({ headers: { 'x-bot-secret': 'nope' } })), false);
  });
});

test('bot privilege guard: người dùng web đi qua, bot cần người ra lệnh có Administrator', () => {
  const reports = [];
  const guard = createBotPrivilegeGuard({ report: (event) => reports.push(event) });
  const run = (req) => { const res = fakeRes(); let passed = false; guard(req, res, () => { passed = true; }); return { res, passed }; };

  assert.equal(run({ authKind: 'user', user: { discordId: '1' }, headers: {}, socket: {} }).passed, true);
  assert.equal(run({ authKind: 'bot', user: { discordId: 'bot' }, headers: {}, socket: {} }).passed, false);
  assert.equal(run({ authKind: 'bot', user: { discordId: '123456789012345678', claimedAdmin: false }, headers: {}, socket: {} }).res.statusCode, 403);
  assert.equal(run({ authKind: 'bot', user: { discordId: 'bot', claimedAdmin: true }, headers: {}, socket: {} }).passed, false, 'claim không có người thật không hợp lệ');
  assert.equal(run({ authKind: 'bot', user: { discordId: '123456789012345678', claimedAdmin: true }, headers: {}, socket: {} }).passed, true);
  assert.equal(reports.filter((event) => event.type === 'bot_auth.privilege_denied').length, 3);
});

test('posture: cấu hình tốt đạt điểm cao, cấu hình yếu bị chỉ ra từng điểm', () => {
  const strong = evaluateSecurityPosture({
    NODE_ENV: 'production', WEB_ORIGIN: 'https://ticket.example.com', TRUST_PROXY: '1', COOKIE_SECURE: 'true',
    JWT_SECRET: 'j'.repeat(40), BOT_API_SECRET: 'b'.repeat(40), BOT_API_ALLOWED_IPS: '127.0.0.1', WEBHOOK_ENCRYPTION_KEY: 'k'.repeat(64),
  }, { secureRequest: true });
  assert.equal(strong.counts.fail, 0);
  assert.equal(strong.grade, 'A');
  assert.ok(strong.score >= 90);

  const weak = evaluateSecurityPosture({
    WEB_ORIGIN: '*', JWT_SECRET: 'short', BOT_API_SECRET: 'short', LOCAL_LOGIN_ENABLED: 'true', ALLOW_INSECURE_BOT_API: 'true', BOT_API_ALLOWED_IPS: 'khong-phai-ip',
  });
  const status = Object.fromEntries(weak.checks.map((item) => [item.id, item.status]));
  assert.equal(status.https, 'fail');
  assert.equal(status.web_origin, 'fail');
  assert.equal(status.secrets, 'fail');
  assert.equal(status.legacy, 'fail');
  assert.equal(status.bot_ip, 'fail');
  assert.equal(status.local_login, 'warn');
  assert.equal(weak.grade, 'D');
  assert.ok(!JSON.stringify(weak).includes('short'.repeat(2)), 'không in giá trị secret');
});

test('metrics: tính CPU theo hiệu hai mẫu và heartbeat bot hết hạn thành offline', () => {
  assert.equal(cpuPercentBetween(null, { idle: 10, total: 20 }), 0);
  assert.equal(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 150, total: 300 }), 50);
  assert.equal(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 100, total: 200 }), 0);

  resetSystemMetricsForTests();
  assert.equal(getBotStatus().state, 'unknown');
  const t0 = 1_700_000_000_000;
  recordBotHeartbeat({ guilds: 2, pingMs: 30, users: -5, version: 'v'.repeat(100) }, t0);
  assert.equal(getBotStatus(t0 + 1_000).state, 'online');
  const stale = getBotStatus(t0 + BOT_STALE_MS + 1_000);
  assert.equal(stale.state, 'offline');
  assert.equal(stale.guilds, 2);
  assert.equal(stale.users, null, 'số âm bị loại');
  assert.equal(stale.version.length, 32);
  resetSystemMetricsForTests();
});

test('sanitizeMetadata loại khoá nhạy cảm, giá trị lồng nhau và giới hạn kích thước', () => {
  const clean = JSON.parse(sanitizeMetadata({
    token: 'abc', Password: 'x', apiKey: 'y', authorization: 'Bearer z', ok: 'giá trị\u0000 an toàn', n: 3, flag: true, obj: { deep: 1 }, arr: [1],
  }));
  assert.deepEqual(clean, { ok: 'giá trị  an toàn', n: 3, flag: true });
  assert.equal(sanitizeMetadata('không phải object'), '{}');
  assert.ok(JSON.parse(sanitizeMetadata({ long: 'x'.repeat(5000) })).long.length <= 200);
});

test('clientInfo: chuẩn hoá IP, gom địa chỉ forwarded và mô tả thiết bị', () => {
  assert.equal(normalizeIp('::ffff:10.1.2.3'), '10.1.2.3');
  assert.equal(normalizeIp('  '), null);
  assert.equal(normalizeIp('1.2.3.4\r\nX-Evil: 1'), '1.2.3.4X-Evil: 1'.slice(0, 64), 'ký tự điều khiển bị loại');
  const addresses = requestAddresses(fakeReq({ headers: { 'x-forwarded-for': '9.9.9.9, ::ffff:8.8.8.8' }, ip: '7.7.7.7', remote: '127.0.0.1' }));
  assert.deepEqual(addresses.sort(), ['127.0.0.1', '7.7.7.7', '8.8.8.8', '9.9.9.9'].sort());
  assert.equal(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit Chrome/120 Safari/537'), 'Chrome · Windows');
  assert.equal(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17) Safari/604'), 'Safari · iOS');
  assert.equal(describeUserAgent(''), 'Thiết bị không xác định');
});
