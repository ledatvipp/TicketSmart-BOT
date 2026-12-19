// Kiểm thử frontend vận hành: hàm định dạng, store thông báo (optimistic update + rollback) và khai báo route.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createServer } from '../src/web/node_modules/vite/dist/node/index.js';
import { createPinia, setActivePinia } from '../src/web/node_modules/pinia/dist/pinia.mjs';

let server;
let format;
let meta;
let useNotifications;
let client;
const values = new Map();
const originalGlobals = { sessionStorage: globalThis.sessionStorage, window: globalThis.window, location: globalThis.location, document: globalThis.document };

before(async () => {
  globalThis.sessionStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
  globalThis.location = { protocol: 'http:', host: '127.0.0.1:1', hostname: '127.0.0.1', port: '1' };
  globalThis.window = { location: { href: '' } };
  globalThis.document = { visibilityState: 'visible' };
  server = await createServer({ root: resolve('src/web'), configFile: false, server: { middlewareMode: true, watch: null }, appType: 'custom' });
  format = await server.ssrLoadModule('/src/utils/format.js');
  meta = await server.ssrLoadModule('/src/utils/notificationMeta.js');
  ({ useNotifications } = await server.ssrLoadModule('/src/stores/notifications.js'));
  ({ default: client } = await server.ssrLoadModule('/src/api/client.js'));
});

after(async () => {
  await server?.close();
  for (const [key, value] of Object.entries(originalGlobals)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
});

beforeEach(() => { setActivePinia(createPinia()); });

test('format: byte, thời lượng, số liệu và ngưỡng sử dụng', () => {
  assert.equal(format.formatBytes(0), '0 B');
  assert.equal(format.formatBytes(1536), '1.5 KB');
  assert.equal(format.formatBytes(5 * 1024 ** 3), '5.0 GB');
  assert.equal(format.formatBytes(-1), '—');
  assert.equal(format.formatBytes('abc'), '—');

  assert.equal(format.formatDuration(0), '0 giây');
  assert.equal(format.formatDuration(59), '59 giây');
  assert.equal(format.formatDuration(93_784), '1 ngày 2 giờ');
  assert.equal(format.formatDuration(3_700), '1 giờ 1 phút');
  assert.equal(format.formatDuration(NaN), '—');

  assert.equal(format.usageLevel(50), 'ok');
  assert.equal(format.usageLevel(70), 'warn');
  assert.equal(format.usageLevel(95), 'danger');
  assert.equal(format.usageLevel(undefined), 'ok');
  assert.equal(format.formatNumber(undefined), '—');
  assert.equal(format.formatNumber('abc'), '—');
});

test('format: thời gian tương đối và giá trị không hợp lệ', () => {
  const now = Date.UTC(2026, 0, 15, 12, 0, 0);
  assert.equal(format.formatRelative('không phải ngày', now), '—');
  assert.equal(format.formatRelative(now - 2_000, now), 'vừa xong');
  assert.match(format.formatRelative(now - 5 * 60_000, now), /5/);
  assert.match(format.formatRelative(now + 3 * 3_600_000, now), /3/);
  assert.notEqual(format.formatRelative(now - 30 * 86_400_000, now), '—', 'cũ hơn 7 ngày hiện ngày tuyệt đối');
  assert.notEqual(format.formatDateTime(now), '—');
  assert.equal(format.formatDateTime('x'), '—');
});

test('notificationMeta: loại/danh mục lạ có giá trị mặc định an toàn', () => {
  assert.equal(meta.typeMeta('error').tone, 'danger');
  assert.equal(meta.typeMeta('???').icon, 'info');
  assert.equal(meta.categoryMeta('security').label, 'Bảo mật');
  assert.equal(meta.categoryMeta('moi-la').label, 'moi-la');
  assert.equal(meta.categoryMeta(undefined).icon, 'notifications');
});

function stubApi(handlers) {
  client.defaults.adapter = async (config) => {
    const key = `${config.method.toUpperCase()} ${config.url}`;
    const handler = handlers[key];
    if (!handler) throw Object.assign(new Error(`unexpected ${key}`), { config });
    const result = await handler(config);
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, data: result } };
  };
}

const sample = (id, read = false) => ({ id, type: 'info', category: 'system', title: `T${id}`, message: 'm', read, createdAt: new Date().toISOString() });

test('store thông báo: markRead cập nhật ngay, đồng bộ số chưa đọc từ server', async () => {
  stubApi({
    'POST /api/notifications/read': async (config) => ({ marked: JSON.parse(config.data).ids.length, unread: 1 }),
  });
  const store = useNotifications();
  store.items = [sample('a'), sample('b'), sample('c', true)];
  store.unread = 2;
  const pending = store.markRead(['a']);
  assert.equal(store.items[0].read, true, 'optimistic: đọc ngay lập tức');
  assert.equal(store.unread, 1);
  await pending;
  assert.equal(store.unread, 1);
  await store.markRead(['c']); // đã đọc rồi => không gọi API (adapter sẽ ném lỗi nếu gọi)
});

test('store thông báo: lỗi mạng thì hoàn tác thay đổi', async () => {
  stubApi({
    'POST /api/notifications/read': async () => { throw Object.assign(new Error('network'), { response: { status: 500 } }); },
    'GET /api/notifications/unread-count': async () => ({ unread: 2 }),
  });
  const store = useNotifications();
  store.items = [sample('a'), sample('b')];
  store.unread = 2;
  await store.markRead(['a']);
  assert.equal(store.items[0].read, false, 'hoàn tác khi API lỗi');
  assert.equal(store.unread, 2);
});

test('store thông báo: dismiss bỏ khỏi danh sách và khôi phục khi lỗi', async () => {
  stubApi({
    'DELETE /api/notifications/a': async () => ({ unread: 1 }),
    'DELETE /api/notifications/b': async () => { throw Object.assign(new Error('boom'), { response: { status: 500 } }); },
    'GET /api/notifications/unread-count': async () => ({ unread: 1 }),
  });
  const store = useNotifications();
  store.items = [sample('a'), sample('b')];
  store.unread = 2;
  await store.dismiss('a');
  assert.deepEqual(store.items.map((item) => item.id), ['b']);
  assert.equal(store.unread, 1);
  await store.dismiss('b');
  assert.deepEqual(store.items.map((item) => item.id), ['b'], 'lỗi => đưa lại vào danh sách');
});

test('store thông báo: markAllRead hoàn tác khi lỗi', async () => {
  stubApi({
    'POST /api/notifications/read-all': async () => { throw Object.assign(new Error('boom'), { response: { status: 500 } }); },
    'GET /api/notifications/unread-count': async () => ({ unread: 2 }),
  });
  const store = useNotifications();
  store.items = [sample('a'), sample('b', true)];
  store.unread = 2;
  await store.markAllRead();
  assert.deepEqual(store.items.map((item) => item.read), [false, true]);
  assert.equal(store.unread, 2);
});
