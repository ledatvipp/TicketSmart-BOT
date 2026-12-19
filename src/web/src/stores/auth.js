import { defineStore } from 'pinia';
import { AuthAPI } from '../api/endpoints';
import { bindAuth } from '../api/client';
import { disconnectSocket, connectSocket } from '../socket';

export const useAuth = defineStore('auth', {
  state: () => ({
    token: sessionStorage.getItem('token') || '',
    user: JSON.parse(sessionStorage.getItem('user') || 'null'),
    sessionRevision: 0,
  }),

  getters: {
    isAuthenticated: (s) => !!s.token && !!s.user,
    isAdmin: (s) => s.user?.role === 'ADMIN',
    can: (s) => (permission) => s.user?.role === 'ADMIN' || s.user?.permissions?.[permission] === true,
  },

  actions: {
    persist() {
      sessionStorage.setItem('token', this.token);
      sessionStorage.removeItem('refreshToken');
      sessionStorage.setItem('user', JSON.stringify(this.user));
    },

    async loginWithCode(code, state) {
      const revision = ++this.sessionRevision;
      const { token, user } = await AuthAPI.loginWithCode(code, state);
      if (revision !== this.sessionRevision) throw new Error('Phiên đăng nhập đã thay đổi');
      this.token = token;
      this.user = user;
      this.persist();
      connectSocket(token);
    },

    async loginLocal(username, password) {
      const revision = ++this.sessionRevision;
      const { token, user } = await AuthAPI.localLogin(username, password);
      if (revision !== this.sessionRevision) throw new Error('Phiên đăng nhập đã thay đổi');
      this.token = token;
      this.user = user;
      this.persist();
      connectSocket(token);
    },

    async fetchMe() {
      const revision = this.sessionRevision;
      const actorId = this.user?.discordId;
      try {
        const user = await AuthAPI.me();
        if (revision !== this.sessionRevision || actorId !== this.user?.discordId) return;
        this.user = user;
        this.persist();
      } catch {
        if (revision === this.sessionRevision && actorId === this.user?.discordId) await this.logout();
      }
    },

    async refresh() {
      const revision = this.sessionRevision;
      const actorId = this.user?.discordId;
      const { token, user } = await AuthAPI.refresh();
      if (revision !== this.sessionRevision || !user || user.discordId !== actorId) {
        throw new Error('Phiên đăng nhập đã thay đổi');
      }
      this.token = token;
      this.user = user;
      this.persist();
      connectSocket(token);
    },

    async logout() {
      const revision = ++this.sessionRevision;
      this.token = '';
      this.user = null;
      sessionStorage.removeItem('token');
      sessionStorage.removeItem('refreshToken');
      sessionStorage.removeItem('user');
      disconnectSocket();
      try { await AuthAPI.logout(); } catch {}
      if (revision === this.sessionRevision) window.location.href = '/login';
    },
  },
});

// Gắn store vào axios client để inject Bearer + xử lý 401
export function initAuthBinding() {
  const store = useAuth();
  bindAuth(store);
}
