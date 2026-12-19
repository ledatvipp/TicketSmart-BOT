<script setup>
import { useRoute } from 'vue-router';
import EmptyState from '../components/EmptyState.vue';

const route = useRoute();
</script>

<template>
  <section class="ops-page">
    <div class="card">
      <EmptyState
        icon="explore_off"
        title="Không tìm thấy trang"
        :description="`Đường dẫn ${route.fullPath} không tồn tại hoặc bạn không có quyền truy cập.`"
      >
        <RouterLink to="/dashboard" class="btn btn-primary">
          <span class="material-symbols-outlined symbol-sm">home</span> Về Dashboard
        </RouterLink>
      </EmptyState>
    </div>
  </section>
</template>
