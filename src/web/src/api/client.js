// Axios client gia hạn access token qua refresh cookie HttpOnly.
import axios from 'axios';

const client = axios.create({
  baseURL: '/',
  timeout: 15000,
  withCredentials: true,
});

let authRef = null;
let refreshPromise = null;
let authBinding = 0;

export function bindAuth(store) {
  if (authRef !== store) authBinding++;
  authRef = store;
}

client.interceptors.request.use((cfg) => {
  if (cfg._authBinding !== undefined && (cfg._authBinding !== authBinding || cfg._authRevision !== authRef?.sessionRevision || cfg._authActor !== authRef?.user?.discordId)) {
    throw new Error('Phiên đăng nhập đã thay đổi');
  }
  cfg._authBinding = authBinding;
  cfg._authRevision = authRef?.sessionRevision;
  cfg._authActor = authRef?.user?.discordId;
  if (authRef?.token) {
    cfg.headers.Authorization = `Bearer ${authRef.token}`;
  }
  return cfg;
});

client.interceptors.response.use(
  (res) => res,
  async (err) => {
    const original = err.config;
    if (
      err.response?.status === 401 &&
      err.response?.data?.code === 'TOKEN_EXPIRED' &&
      original && !original._retry &&
      !/^\/api\/auth\/(?:refresh|logout|local|discord)(?:[/?#]|$)/.test(original.url || '') &&
      authRef?.token && original._authBinding === authBinding &&
      original._authRevision === authRef.sessionRevision && original._authActor === authRef.user?.discordId
    ) {
      original._retry = true;
      const store = authRef;
      const revision = store.sessionRevision;
      try {
        if (original.headers.Authorization !== `Bearer ${store.token}`) return client(original);
        if (!refreshPromise || refreshPromise.store !== store || refreshPromise.revision !== revision) {
          const pending = { store, revision, promise: null };
          pending.promise = store.refresh().catch(async (error) => {
            if (authRef === store && store.sessionRevision === revision) await store.logout();
            throw error;
          }).finally(() => { if (refreshPromise === pending) refreshPromise = null; });
          refreshPromise = pending;
        }
        await refreshPromise.promise;
        if (authRef !== store || store.sessionRevision !== revision) return Promise.reject(err);
        original.headers.Authorization = `Bearer ${store.token}`;
        return client(original);
      } catch { /* The shared refresh already clears only its own failed session. */ }
    }
    return Promise.reject(err);
  }
);

export default client;
