import { defineStore } from 'pinia';
import { NotificationsAPI } from '../api/endpoints';
import { on } from '../socket';

const POLL_INTERVAL_MS = 60_000;
const PANEL_SIZE = 20;

let unbind = null;
let pollTimer = null;

export const useNotifications = defineStore('notifications', {
  state: () => ({
    items: [],
    unread: 0,
    loading: false,
    loaded: false,
  }),

  actions: {
    async load() {
      this.loading = true;
      try {
        const data = await NotificationsAPI.list({ limit: PANEL_SIZE });
        this.items = data.items;
        this.unread = data.unread;
        this.loaded = true;
      } finally {
        this.loading = false;
      }
    },

    async refreshUnread() {
      try { this.unread = await NotificationsAPI.unreadCount(); } catch { /* giữ số cũ, lần poll sau thử lại */ }
    },

    /** Gọi một lần sau khi đăng nhập: nghe realtime và poll dự phòng khi socket rớt. */
    start() {
      if (unbind) return;
      void this.load().catch(() => {});
      unbind = on('notification:new', (notification) => {
        if (this.items.some((item) => item.id === notification.id)) return;
        this.items.unshift(notification);
        if (this.items.length > PANEL_SIZE) this.items.pop();
        this.unread += 1;
      });
      pollTimer = setInterval(() => {
        if (document.visibilityState === 'visible') void this.refreshUnread();
      }, POLL_INTERVAL_MS);
    },

    stop() {
      unbind?.();
      unbind = null;
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      this.$reset();
    },

    async markRead(ids) {
      const targets = this.items.filter((item) => ids.includes(item.id) && !item.read);
      if (!targets.length) return;
      for (const item of targets) item.read = true;
      this.unread = Math.max(0, this.unread - targets.length);
      try {
        const result = await NotificationsAPI.markRead(targets.map((item) => item.id));
        this.unread = result.unread;
      } catch {
        for (const item of targets) item.read = false;
        await this.refreshUnread();
      }
    },

    async markAllRead() {
      const previous = this.items.map((item) => item.read);
      for (const item of this.items) item.read = true;
      this.unread = 0;
      try {
        const result = await NotificationsAPI.markAllRead();
        this.unread = result.unread;
      } catch {
        this.items.forEach((item, index) => { item.read = previous[index]; });
        await this.refreshUnread();
      }
    },

    async dismiss(id) {
      const index = this.items.findIndex((item) => item.id === id);
      const removed = index >= 0 ? this.items.splice(index, 1)[0] : null;
      if (removed && !removed.read) this.unread = Math.max(0, this.unread - 1);
      try {
        const result = await NotificationsAPI.dismiss(id);
        this.unread = result.unread;
      } catch {
        if (removed) this.items.splice(index, 0, removed);
        await this.refreshUnread();
      }
    },
  },
});
