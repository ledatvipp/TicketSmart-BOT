import test, { before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createServer } from '../src/web/node_modules/vite/dist/node/index.js';
import { createPinia, setActivePinia } from '../src/web/node_modules/pinia/dist/pinia.mjs';

let server, useAuth, client, bindAuth, disconnectSocket, auth;
const values = new Map();
const originalGlobals = { sessionStorage: globalThis.sessionStorage, window: globalThis.window, location: globalThis.location };
const user = { discordId: '100000000000000001', username: 'Test admin', role: 'ADMIN', permissions: {} };
function response(config, data) { return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true, data } }; }
function expired(config, code = 'TOKEN_EXPIRED') { return Object.assign(new Error(code), { config, response: { status: 401, data: { code } } }); }
before(async () => {
  globalThis.sessionStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  globalThis.location = { protocol: 'http:', host: '127.0.0.1:1', hostname: '127.0.0.1', port: '1' };
  globalThis.window = { location: { href: '' } };
  server = await createServer({ root: resolve('src/web'), configFile: false, server: { middlewareMode: true, watch: null }, appType: 'custom' });
  ({ useAuth } = await server.ssrLoadModule('/src/stores/auth.js'));
  ({ default: client, bindAuth } = await server.ssrLoadModule('/src/api/client.js'));
  ({ disconnectSocket } = await server.ssrLoadModule('/src/socket.js'));
});
beforeEach(() => { values.clear(); setActivePinia(createPinia()); auth = useAuth(); bindAuth(auth); });
afterEach(() => disconnectSocket());
after(async () => {
  await server?.close();
  for (const [key, value] of Object.entries(originalGlobals)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
});

test('cookie-only login keeps refresh credentials out of sessionStorage', async () => {
  values.set('refreshToken', 'legacy-refresh-credential');
  client.defaults.adapter = async config => response(config, { token: 'access-one', user });
  await auth.loginLocal('test-admin', 'test-only-password');
  assert.equal(auth.token, 'access-one');
  assert.equal(values.has('refreshToken'), false);
  assert.equal(client.defaults.withCredentials, true);
});

test('concurrent expired requests share one cookie refresh and update current permissions', async () => {
  auth.token = 'expired-access'; auth.user = user;
  let refreshes = 0;
  const bodies = [];
  client.defaults.adapter = async config => {
    if (config.url === '/api/auth/refresh') {
      refreshes++; bodies.push(config.data);
      await new Promise(resolve => setTimeout(resolve, 15));
      return response(config, { token: 'fresh-access', user: { ...user, role: 'STAFF', permissions: { 'config.manage': false } } });
    }
    if (config.headers.Authorization === 'Bearer expired-access') throw expired(config);
    return response(config, { ok: true });
  };
  const results = await Promise.all([client.get('/protected-one'), client.get('/protected-two')]);
  assert.equal(results.length, 2);
  assert.equal(refreshes, 1);
  assert(bodies.every(body => body === undefined || body === '{}' || body === 'null'));
  assert.equal(auth.token, 'fresh-access');
  assert.equal(auth.user.role, 'STAFF');
  assert.equal(auth.can('config.manage'), false);
});

test('logout revokes the HttpOnly session without a JavaScript refresh token', async () => {
  auth.token = 'current-access'; auth.user = user;
  let revocations = 0;
  client.defaults.adapter = async config => { if (config.url === '/api/auth/logout') revocations++; return response(config, {}); };
  await auth.logout();
  assert.equal(revocations, 1);
  assert.equal(auth.token, ''); assert.equal(auth.user, null);
  assert.equal(values.has('token'), false); assert.equal(values.has('refreshToken'), false);
});

test('failed refresh does not recursively refresh the refresh endpoint', async () => {
  auth.token = 'expired-access'; auth.user = user;
  let refreshes = 0, revocations = 0;
  client.defaults.adapter = async config => {
    if (config.url === '/api/auth/logout') { revocations++; return response(config, {}); }
    if (config.url === '/api/auth/refresh') { refreshes++; throw expired(config, 'REFRESH_INVALID'); }
    throw expired(config);
  };
  await assert.rejects(client.get('/protected'));
  assert.equal(refreshes, 1); assert.equal(revocations, 1);
  assert.equal(auth.token, '');
});

test('an old refresh response cannot overwrite a newly logged-in account', async () => {
  auth.token = 'expired-access'; auth.user = user;
  let release, cookie = 'old-account-cookie';
  const mutationOrder = [];
  client.defaults.adapter = async config => {
    if (config.url === '/api/auth/refresh') return new Promise(resolve => { release = () => { mutationOrder.push('refresh'); cookie = 'rotated-old-cookie'; resolve(response(config, { token: 'old-refreshed-access', user })); }; });
    if (config.url === '/api/auth/local') { mutationOrder.push('login'); cookie = 'new-account-cookie'; return response(config, { token: 'new-account-access', user: { ...user, discordId: '100000000000000002', username: 'New account' } }); }
    if (config.url === '/api/auth/logout') return response(config, {});
    throw expired(config);
  };
  const oldRequest = client.get('/protected').catch(error => error);
  for (let turn = 0; !release && turn < 30; turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert(release, 'Expired access must start a cookie refresh');
  const newLogin = auth.loginLocal('second-account', 'test-only-password');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(mutationOrder, []);
  release(); await Promise.all([oldRequest, newLogin]);
  assert.equal(auth.token, 'new-account-access');
  assert.equal(auth.user.discordId, '100000000000000002');
  assert.equal(cookie, 'new-account-cookie');
  assert.deepEqual(mutationOrder, ['refresh', 'login']);
});

test('a pending logout cannot clear the cookie of a newer login', async () => {
  auth.token = 'old-account-access'; auth.user = user;
  let release, cookie = 'old-account-cookie';
  client.defaults.adapter = async config => {
    if (config.url === '/api/auth/logout') return new Promise(resolve => { release = () => { cookie = ''; resolve(response(config, {})); }; });
    if (config.url === '/api/auth/local') { cookie = 'new-account-cookie'; return response(config, { token: 'new-account-access', user: { ...user, discordId: '100000000000000002' } }); }
    throw new Error('Unexpected request');
  };
  const logout = auth.logout();
  for (let turn = 0; !release && turn < 30; turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert(release);
  const login = auth.loginLocal('second-account', 'test-only-password');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(cookie, 'old-account-cookie');
  release(); await Promise.all([logout, login]);
  assert.equal(cookie, 'new-account-cookie');
  assert.equal(auth.token, 'new-account-access');
});

test('a delayed expired response cannot replay an old account request under a new account', async () => {
  auth.token = 'old-account-access'; auth.user = user;
  let release, refreshes = 0, newAccountReplays = 0;
  client.defaults.adapter = async config => {
    if (config.url === '/api/auth/local') return response(config, { token: 'new-account-access', user: { ...user, discordId: '100000000000000002' } });
    if (config.url === '/api/auth/refresh') { refreshes++; return response(config, { token: 'new-refreshed-access', user: auth.user }); }
    if (config.headers.Authorization === 'Bearer old-account-access') return new Promise((_resolve, reject) => { release = () => reject(expired(config)); });
    newAccountReplays++; return response(config, {});
  };
  const oldRequest = client.patch('/protected-old-account', { content: 'old account operation' }).catch(error => error);
  for (let turn = 0; !release && turn < 30; turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert(release);
  await auth.loginLocal('second-account', 'test-only-password');
  release(); await oldRequest;
  assert.equal(refreshes, 0); assert.equal(newAccountReplays, 0);
  assert.equal(auth.token, 'new-account-access');
});

for (const fails of [false, true]) test(`a stale account lookup ${fails ? 'failure' : 'success'} cannot overwrite or log out a new login`, async () => {
  auth.token = 'old-account-access'; auth.user = user;
  let release, revocations = 0;
  client.defaults.adapter = async config => {
    if (config.url === '/api/auth/me') return new Promise((resolve, reject) => { release = () => fails ? reject(new Error('old lookup failed')) : resolve(response(config, user)); });
    if (config.url === '/api/auth/local') return response(config, { token: 'new-account-access', user: { ...user, discordId: '100000000000000002' } });
    if (config.url === '/api/auth/logout') revocations++;
    return response(config, {});
  };
  const oldLookup = auth.fetchMe();
  for (let turn = 0; !release && turn < 30; turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert(release);
  await auth.loginLocal('second-account', 'test-only-password');
  release(); await oldLookup;
  assert.equal(auth.token, 'new-account-access');
  assert.equal(auth.user.discordId, '100000000000000002'); assert.equal(revocations, 0);
});
