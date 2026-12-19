<script setup>
// Khối skeleton khi đang tải: `lines` dòng, dòng cuối ngắn hơn để giống đoạn văn.
defineProps({
  lines: { type: Number, default: 3 },
  height: { type: Number, default: 14 },
  gap: { type: Number, default: 10 },
});
</script>

<template>
  <div class="skeleton-block" :style="{ gap: `${gap}px` }" role="status" aria-label="Đang tải">
    <div
      v-for="line in lines"
      :key="line"
      class="skeleton"
      :style="{ height: `${height}px`, width: line === lines && lines > 1 ? '60%' : '100%' }"
    ></div>
  </div>
</template>
