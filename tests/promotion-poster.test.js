import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { composePromotionPoster, generatePromotionPoster } from '../src/intelligence/promotionPoster.js';

const logo = await readFile(new URL('../src/bot/assets/seasonal-icons/logo.png', import.meta.url));
const winter = await readFile(new URL('../src/bot/assets/seasonal-icons/giang-sinh.png', import.meta.url));

function useTestProviders(t, reply) {
  const values = { GUILD_ID: '', MINIMAX_API_KEY: 'test'.repeat(7), OPENROUTER_API_KEY: 'sk-or-' + 'test'.repeat(7) };
  for (const [name, value] of Object.entries(values)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (original === undefined) delete process.env[name]; else process.env[name] = original;
    });
  }
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body);
    calls.push({ url, body });
    return new Response(JSON.stringify(reply(body, calls.length)), { status: 200 });
  });
  return calls;
}

test('MiniMax tạo ảnh đầu tiên với chủ đề riêng cho mỗi tháng', async (t) => {
  const calls = useTestProviders(t, () => ({ base_resp: { status_code: 0 }, data: { image_base64: [winter.toString('base64')] } }));
  const first = await generatePromotionPoster(1, logo);
  await generatePromotionPoster(3, logo);
  await generatePromotionPoster(6, logo);
  await generatePromotionPoster(10, logo);
  const last = await generatePromotionPoster(12, logo);
  assert.deepEqual([last.readUInt32BE(16), last.readUInt32BE(20)], [1200, 800]);
  assert.deepEqual(calls.map(call => call.body.model), Array(5).fill('image-01'));
  assert.ok(calls.every(call => call.url === 'https://api.minimax.io/v1/image_generation' && call.body.response_format === 'base64'));
  assert.deepEqual(calls.map(call => call.body.prompt.match(/Scene: (winter|spring|summer|mid-autumn)/)?.[1]),
    ['winter', 'spring', 'summer', 'mid-autumn', 'winter']);
  assert.match(calls[4].body.prompt, /frozen alpine lake.*snow-laden spruce/);
  assert.match(calls[4].body.prompt, /pufferfish/);
  assert.notEqual(calls[4].body.prompt, calls[0].body.prompt);
  assert.ok(!first.equals(last));
  assert.ok(last.equals(await composePromotionPoster(12, logo, winter)));
});

test('MiniMax trả dữ liệu lỗi thì dùng đúng model ảnh GPT trên OpenRouter', async (t) => {
  const calls = useTestProviders(t, (_body, n) => n === 1
    ? { data: { image_base64: [Buffer.from('bad image').toString('base64')] } }
    : { data: [{ b64_json: winter.toString('base64') }] });
  const poster = await generatePromotionPoster(11, logo);
  assert.deepEqual(calls.map(call => call.url), ['https://api.minimax.io/v1/image_generation', 'https://openrouter.ai/api/v1/images']);
  assert.match(calls[1].body.model, /^openai\/gpt-image-/);
  assert.equal(poster.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('Từ chối tháng và logo lỗi trước khi gọi dịch vụ, báo lỗi nếu cả hai provider thất bại', async (t) => {
  const calls = useTestProviders(t, () => ({ error: { message: 'internal provider diagnostics' } }));
  for (const month of [0, 13, 1.5]) await assert.rejects(generatePromotionPoster(month, logo), /Tháng/);
  await assert.rejects(generatePromotionPoster(3, Buffer.alloc(0)), /Logo/);
  assert.equal(calls.length, 0);
  await assert.rejects(generatePromotionPoster(3, logo), error => /minimax:.*openrouter:/.test(error.message)
    && !error.message.includes('internal provider diagnostics'));
  assert.equal(calls.length, 2);
});
