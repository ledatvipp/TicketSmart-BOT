import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

test('reply collector buffers only verified replies and preserves private provenance through ACL changes', async () => {
  const channelId = '123456789012345678';
  const cfg = { smartLearnEnabled: true, conversationLearningConfig: { enabled: true, channelIds: [channelId], idleSeconds: 30 } };
  const payloads = []; const requests = [];
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/config') return res.end(JSON.stringify({ data: cfg }));
    if (req.url === '/api/staff') return res.end(JSON.stringify({ data: [{ discordId: 'staff', role: 'MOD' }] }));
    if (req.url === '/api/smartlearn/candidates/bot') {
      let text = ''; for await (const part of req) text += part;
      payloads.push(JSON.parse(text));
      return res.end(JSON.stringify({ data: { skipped: true, reason: 'test_boundary' } }));
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const previousApi = process.env.API_URL;
  process.env.API_URL = `http://127.0.0.1:${server.address().port}`;
  const { queueAiSupportMessage, stopAiSupportRuntime } = await import('../src/bot/handlers/ai-support-handler.js');
  const { handleSmartButton } = await import('../src/bot/handlers/smartButtonHandler.js');
  const timers = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay !== 30_000) return originalSetTimeout(callback, delay, ...args);
    const timer = { callback, unref() {}, collected: true }; timers.push(timer); return timer;
  };
  globalThis.clearTimeout = timer => { if (!timer?.collected) originalClearTimeout(timer); };
  let everyoneCanRead = false; let helperCanRead = true;
  const records = new Map();
  const channel = { permissionsFor: subject => ({ has: () => subject === 'everyone' ? everyoneCanRead : subject.id === 'staff' ? helperCanRead : true }),
    messages: { fetch: async ({ message }) => records.get(message) || null } };
  const guild = { id: 'guild', roles: { everyone: 'everyone', fetch: async () => {} },
    channels: { fetch: async () => channel }, members: { me: { id: 'bot' }, fetchMe: async () => ({ id: 'bot' }), fetch: async ({ user }) => ({ id: user, user: { bot: false }, permissions: { has: () => false }, roles: { cache: new Map() } }) } };
  const message = (id, authorId, content, reference) => ({ id, author: { id: authorId, bot: false }, content, reference,
    guild, guildId: guild.id, channelId, channel, createdTimestamp: authorId === 'staff' ? 2000 : 1000, client: { user: { id: 'bot' } } });
  const until = async predicate => {
    const deadline = Date.now() + 2000;
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
    assert.equal(predicate(), true);
  };
  try {
    const question = message('q', 'player', 'Làm sao dùng lệnh spawn? password: secret-value');
    records.set('q', question);
    assert.equal(queueAiSupportMessage(question, cfg), true);
    assert.equal(timers.length, 0);
    const reply = message('a', 'staff', 'Bạn dùng /spawn để về điểm xuất phát.', { channelId, messageId: 'q' }); records.set('a', reply);
    queueAiSupportMessage(reply, cfg);
    await until(() => timers.length === 1);
    everyoneCanRead = true;
    timers.pop().callback();
    await until(() => payloads.length === 1);
    const example = payloads[0].sourceExamples[0];
    assert.equal(example.visibility, 'PRIVATE');
    assert.equal(example.requiresPublicationConfirmation, true);
    assert.deepEqual(example.sourceMessageIds, ['q', 'a']);
    assert.doesNotMatch(JSON.stringify(payloads[0]), /secret-value/);
    const revoked = message('a2', 'staff', 'Bạn dùng /spawn để về điểm xuất phát.', { channelId, messageId: 'q' }); records.set('a2', revoked);
    queueAiSupportMessage(revoked, cfg);
    await until(() => timers.length === 1);
    helperCanRead = false;
    const staffReadsBefore = requests.filter(path => path === '/api/staff').length;
    timers.pop().callback();
    await until(() => requests.filter(path => path === '/api/staff').length >= staffReadsBefore + 2);
    await stopAiSupportRuntime();
    assert.equal(payloads.length, 1);
    assert.equal(requests.every(path => ['/api/config', '/api/staff', '/api/smartlearn/candidates/bot'].includes(path)), true);
    const replies = [];
    await handleSmartButton({ customId: 'smart:cluster:skyblock:owner:old', user: { id: 'other' }, reply: async payload => replies.push(payload) });
    assert.match(replies[0].content, /người khác/);
    await handleSmartButton({ customId: 'smart:cluster:skyblock:owner:old', user: { id: 'owner' }, reply: async payload => replies.push(payload) });
    assert.match(replies[1].content, /AI chỉ dành cho quản trị viên/);
  } finally {
    globalThis.setTimeout = originalSetTimeout; globalThis.clearTimeout = originalClearTimeout;
    await stopAiSupportRuntime();
    await new Promise(resolve => server.close(resolve));
    if (previousApi === undefined) delete process.env.API_URL; else process.env.API_URL = previousApi;
  }
});
