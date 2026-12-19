import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

test('queued FAQ reaches the lexical API and replies in selected member channels without model or embedding calls', async () => {
  const channelId = '1509925929722445864';
  const cfg = { aiAdminOnly: true, smartSupportEnabled: true, smartKnowledgeEnabled: true, smartSupportChannelIds: channelId };
  const requests = []; const replies = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost'); requests.push(url);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/config') return res.end(JSON.stringify({ data: cfg }));
    if (url.pathname === '/api/clusters') return res.end(JSON.stringify({ data: [] }));
    if (url.pathname === '/api/knowledge/bot/search') return res.end(JSON.stringify({ data: { results: [{ id: 'approved', visibility: 'PUBLIC', status: 'PUBLISHED', enabled: true, score: 0.9, content: 'Bạn dùng /spawn để về điểm xuất phát.' }] } }));
    res.statusCode = 404; res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const previousApi = process.env.API_URL;
  process.env.API_URL = `http://127.0.0.1:${server.address().port}`;
  const { queueAiSupportMessage, stopAiSupportRuntime } = await import('../src/bot/handlers/ai-support-handler.js');
  const bot = { id: 'bot' };
  let botCanRead = true;
  const channel = { permissionsFor: subject => ({ has: () => subject === bot ? botCanRead : subject?.id === 'player' }) };
  const guild = { id: 'guild', members: { me: bot, fetchMe: async () => bot, fetch: async ({ user }) => ({ id: user }) }, roles: { everyone: { id: 'everyone' }, fetch: async () => {} }, channels: { fetch: async () => channel } };
  const message = { id: 'selected-faq', guild, guildId: guild.id, channel, channelId, author: { id: 'player', bot: false }, content: 'Làm sao dùng lệnh spawn?', client: { user: bot }, reply: async payload => replies.push(payload) };
  try {
    assert.equal(channel.permissionsFor(guild.roles.everyone).has(), false);
    assert.equal(queueAiSupportMessage({ ...message, id: 'outside', channelId: '1412018905399951431' }, cfg), false);
    assert.equal(queueAiSupportMessage({ ...message, id: 'legacy' }, { ...cfg, aiAdminOnly: false }), false);
    botCanRead = false;
    assert.equal(queueAiSupportMessage({ ...message, id: 'revoked' }, cfg), false);
    botCanRead = true;
    assert.equal(queueAiSupportMessage(message, cfg), true);
    const deadline = Date.now() + 2000;
    while (!replies.length && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies.length, 1);
    assert.equal(replies[0].content, 'Bạn dùng /spawn để về điểm xuất phát.');
    assert.equal(requests.every(url => ['/api/config', '/api/clusters', '/api/knowledge/bot/search'].includes(url.pathname)), true);
    const search = requests.find(url => url.pathname === '/api/knowledge/bot/search');
    assert.equal(search.searchParams.get('embeddings'), 'false');
  } finally {
    await stopAiSupportRuntime();
    await new Promise(resolve => server.close(resolve));
    if (previousApi === undefined) delete process.env.API_URL; else process.env.API_URL = previousApi;
  }
});
