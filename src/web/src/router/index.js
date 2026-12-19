import { createRouter, createWebHistory } from 'vue-router';
import { useAuth } from '../stores/auth';

const APP_TITLE = 'Ticket Hub';

const routes = [
  { path: '/login', component: () => import('../views/LoginView.vue'), meta: { public: true, title: 'Đăng nhập' } },
  { path: '/auth-callback', component: () => import('../views/AuthCallbackView.vue'), meta: { public: true, title: 'Đang đăng nhập' } },

  { path: '/', redirect: '/dashboard' },
  { path: '/dashboard', component: () => import('../views/DashboardView.vue'), meta: { title: 'Dashboard' } },
  { path: '/tickets', component: () => import('../views/TicketsView.vue'), meta: { title: 'Tickets' } },
  { path: '/tickets/:id', component: () => import('../views/TicketDetailView.vue'), meta: { title: 'Chi tiết ticket' } },
  { path: '/options', component: () => import('../views/OptionsView.vue'), meta: { title: 'Options' } },
  { path: '/staff', component: () => import('../views/StaffView.vue'), meta: { requiresAdmin: true, title: 'Staff' } },
  { path: '/canned', component: () => import('../views/CannedView.vue'), meta: { title: 'Canned Responses' } },
  { path: '/audit', component: () => import('../views/AuditView.vue'), meta: { title: 'Audit Log' } },
  { path: '/analytics', component: () => import('../views/AnalyticsView.vue'), meta: { title: 'Analytics' } },
  { path: '/faqs', component: () => import('../views/FaqsView.vue'), meta: { title: 'FAQ' } },
  { path: '/meetings', component: () => import('../views/MeetingsView.vue'), meta: { title: 'Cuộc họp' } },
  { path: '/changelogs', component: () => import('../views/ChangelogsView.vue'), meta: { title: 'Nhật ký cập nhật' } },
  { path: '/community', component: () => import('../views/CommunityHubView.vue'), meta: { title: 'Góp ý & Giftcode' } },
  { path: '/levels', component: () => import('../views/LevelChatView.vue'), meta: { permission: 'config.manage', title: 'Level Chat' } },
  { path: '/server-ip', component: () => import('../views/ServerIpView.vue'), meta: { permission: 'config.manage', title: 'Server IP' } },
  { path: '/ai', component: () => import('../views/AiProviderView.vue'), meta: { permission: 'config.manage', title: 'AI & MiniMax' } },
  { path: '/knowledge', component: () => import('../views/KnowledgeView.vue'), meta: { anyPermission: ['knowledge.view', 'smartlearn.view'], title: 'Knowledge & học AI' } },
  { path: '/moderation', component: () => import('../views/ModerationView.vue'), meta: { permission: 'moderation.view', title: 'Kiểm duyệt' } },
  { path: '/autotag', component: () => import('../views/AutoTagView.vue'), meta: { requiresAdmin: true, title: 'Auto-tag' } },
  { path: '/webhooks', component: () => import('../views/WebhooksView.vue'), meta: { requiresAdmin: true, title: 'Webhooks' } },
  { path: '/config', component: () => import('../views/ConfigView.vue'), meta: { requiresAdmin: true, title: 'Cấu hình' } },
  { path: '/announcements', component: () => import('../views/AnnouncementsView.vue'), meta: { requiresAdmin: true, title: 'Thông báo Discord' } },
  { path: '/banner-generator', component: () => import('../views/BannerGeneratorView.vue'), meta: { requiresAdmin: true, title: 'Tạo ảnh ticket' } },

  // Vận hành & bảo mật
  { path: '/notifications', component: () => import('../views/NotificationsView.vue'), meta: { title: 'Hộp thông báo' } },
  { path: '/account', component: () => import('../views/AccountView.vue'), meta: { title: 'Tài khoản' } },
  { path: '/system', component: () => import('../views/SystemStatusView.vue'), meta: { requiresAdmin: true, title: 'Trạng thái hệ thống' } },
  { path: '/security', component: () => import('../views/SecurityCenterView.vue'), meta: { requiresAdmin: true, title: 'Trung tâm bảo mật' } },
  { path: '/backups', component: () => import('../views/BackupsView.vue'), meta: { requiresAdmin: true, title: 'Sao lưu & Khôi phục' } },

  { path: '/:pathMatch(.*)*', component: () => import('../views/NotFoundView.vue'), meta: { title: 'Không tìm thấy trang' } },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
  // Chuyển trang: về đầu trang; quay lại (back/forward) thì khôi phục vị trí cuộn cũ.
  scrollBehavior: (_to, _from, saved) => saved || { top: 0 },
});

router.beforeEach((to) => {
  const auth = useAuth();
  if (to.meta.public) return true;
  if (!auth.token) return { path: '/login', query: { redirect: to.fullPath } };

  if (to.meta.requiresAdmin && !auth.isAdmin) {
    return { path: '/dashboard' };
  }
  if (to.meta.permission && !auth.can(to.meta.permission)) return { path: '/dashboard' };
  if (to.meta.anyPermission && !to.meta.anyPermission.some(permission => auth.can(permission))) return { path: '/dashboard' };
  return true;
});

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · ${APP_TITLE}` : APP_TITLE;
});

export default router;
