<script setup>
import { computed, ref } from 'vue';
import { useAuth } from '../stores/auth';
import { useNotifications } from '../stores/notifications';

defineProps({
  open: { type: Boolean, default: false },
});
const emit = defineEmits(['close']);

const auth = useAuth();
const notifications = useNotifications();
const search = ref('');

// Tab switcher: All vs Mine (filter quick view)
const tab = ref('all');

// Sections của sidebar — section.label sẽ render thành header
const sections = computed(() => {
  const main = [
    { to: '/dashboard', label: 'Dashboard',  icon: 'dashboard' },
    { to: '/tickets',   label: 'Tickets',    icon: 'confirmation_number' },
    { to: '/analytics', label: 'Analytics',  icon: 'analytics' },
    { to: '/notifications', label: 'Hộp thông báo', icon: 'notifications', badge: notifications.unread },
  ];
  const manage = [
    { to: '/options',   label: 'Options',    icon: 'view_module' },
    { to: '/faqs',      label: 'FAQ',        icon: 'help_outline' },
    { to: '/canned',    label: 'Canned Responses', icon: 'chat' },
    { to: '/meetings',  label: 'Cuộc họp',   icon: 'groups' },
    { to: '/changelogs', label: 'Nhật ký cập nhật', icon: 'new_releases' },
    { to: '/community', label: 'Giveaway & Cộng đồng', icon: 'celebration' },
  ];
  if (auth.can('config.manage')) manage.push({ to: '/levels', label: 'Level Chat', icon: 'military_tech' });
  if (auth.can('config.manage')) manage.push({ to: '/server-ip', label: 'Server IP', icon: 'dns' });
  if (auth.can('knowledge.view') || auth.can('smartlearn.view')) manage.push({ to: '/knowledge', label: 'Knowledge & học AI', icon: 'school' });
  if (auth.can('moderation.view')) manage.push({ to: '/moderation', label: 'Kiểm duyệt', icon: 'shield' });
  if (auth.can('config.manage')) manage.push({ to: '/ai', label: 'AI & MiniMax', icon: 'smart_toy' });
  if (auth.isAdmin) {
    manage.push({ to: '/staff', label: 'Staff', icon: 'badge' });
  }
  const audit = [
    { to: '/audit',     label: 'Audit Log',  icon: 'history' },
  ];
  const admin = auth.isAdmin ? [
    { to: '/announcements', label: 'Thông báo', icon: 'campaign' },
    { to: '/banner-generator', label: 'Tạo ảnh ticket', icon: 'image' },
    { to: '/system', label: 'Trạng thái hệ thống', icon: 'monitor_heart' },
    { to: '/security', label: 'Trung tâm bảo mật', icon: 'admin_panel_settings' },
    { to: '/backups', label: 'Sao lưu & Khôi phục', icon: 'backup' },
    { to: '/config',   label: 'Cấu hình',       icon: 'settings' },
  ] : [];

  const groups = [
    { label: 'Tổng quan',   items: main },
    { label: 'Quản lý',     items: manage },
    { label: 'Báo cáo',     items: audit },
  ];
  if (admin.length) groups.push({ label: 'Quản trị', items: admin });
  return groups;
});

// Filter các item theo search
const filteredSections = computed(() => {
  if (!search.value.trim()) return sections.value;
  const q = search.value.toLowerCase();
  return sections.value
    .map((g) => ({ ...g, items: g.items.filter((i) => i.label.toLowerCase().includes(q)) }))
    .filter((g) => g.items.length > 0);
});

function logout() {
  if (confirm('Đăng xuất?')) auth.logout();
}

const userInitial = computed(() => (auth.user?.username || '?')[0].toUpperCase());
</script>

<template>
  <div class="sidebar-backdrop" :class="{ show: open }" @click="emit('close')"></div>
  <aside class="sidebar" :class="{ open }">
    <div class="sidebar-top">
      <div class="sidebar-brand-card">
        <span class="material-symbols-outlined">support_agent</span>
        <div>
          <strong>Support Desk</strong>
          <small>Command Center · v7.3</small>
        </div>
      </div>

      <div class="sb-search">
        <span class="material-symbols-outlined" aria-hidden="true">filter_list</span>
        <input
          v-model="search"
          type="search"
          placeholder="Lọc nhanh menu…"
          aria-label="Lọc danh mục điều hướng"
        />
      </div>
    </div>

    <!-- Sectioned nav list -->
    <div class="sidebar-list">
      <div v-for="grp in filteredSections" :key="grp.label" style="margin-bottom: 14px;">
        <h3 class="sb-section-header">{{ grp.label }}</h3>
        <div style="display: flex; flex-direction: column; gap: 2px;">
          <RouterLink
            v-for="l in grp.items"
            :key="l.to"
            :to="l.to"
            class="nav-link"
            active-class="active"
            @click="emit('close')"
          >
            <span class="material-symbols-outlined">{{ l.icon }}</span>
            <span class="flex-1">{{ l.label }}</span>
            <span v-if="l.badge" class="nav-badge">{{ l.badge > 99 ? '99+' : l.badge }}</span>
          </RouterLink>
        </div>
      </div>
    </div>

    <!-- Footer -->
    <div class="sidebar-footer">
      <RouterLink to="/account" class="flex gap-3 sidebar-user" title="Tài khoản & phiên đăng nhập" style="align-items: center; margin-bottom: 10px;">
        <img v-if="auth.user?.avatar" :src="auth.user.avatar" alt="" style="width: 34px; height: 34px; border-radius: 50%; border: 1px solid var(--outline-variant);" />
        <div v-else style="width: 34px; height: 34px; border-radius: 50%; background: var(--primary-container); display: grid; place-items: center; font-weight: 600; color: var(--on-primary); border: 1px solid var(--outline-variant);">{{ userInitial }}</div>
        <div class="flex-1" style="overflow: hidden;">
          <div style="font-weight: 600; font-size: 13px; color: var(--on-surface); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ auth.user?.username }}</div>
          <div class="muted2 text-xs">{{ auth.user?.role }}</div>
        </div>
        <span class="material-symbols-outlined symbol-sm muted2" aria-hidden="true">chevron_right</span>
      </RouterLink>

      <button class="btn btn-ghost btn-sm" style="width: 100%;" @click="logout">
        <span class="material-symbols-outlined symbol-sm">logout</span>
        Đăng xuất
      </button>
    </div>
  </aside>
</template>
