<script setup>
import { computed, ref } from 'vue';
const props = defineProps({ modelValue: { type: Array, default: () => [] }, options: { type: Array, default: () => [] }, label: String });
const emit = defineEmits(['update:modelValue']);
const manual = ref('');
const choices = computed(() => [...props.options, ...props.modelValue.filter(id => !props.options.some(row => row.id === id)).map(id => ({ id, name: id }))]);
function add() {
  const ids = manual.value.split(/[\s,]+/).filter(id => /^\d{15,22}$/.test(id));
  emit('update:modelValue', [...new Set([...props.modelValue, ...ids])]); manual.value = '';
}
</script>
<template>
  <label class="scope-picker">{{ label }}
    <select multiple :value="modelValue" @change="emit('update:modelValue', [...$event.target.selectedOptions].map(option => option.value))">
      <option v-for="row in choices" :key="row.id" :value="row.id">{{ row.name }} · {{ row.id }}</option>
    </select>
    <span class="muted text-xs">Giữ Ctrl để chọn nhiều; có thể thêm ID thủ công bên dưới.</span>
  </label>
  <div class="flex gap-2"><input v-model="manual" placeholder="Thêm ID, cách nhau bằng dấu phẩy" /><button class="btn btn-ghost" type="button" @click="add">Thêm ID</button></div>
</template>
<style scoped>
.scope-picker { display: grid; gap: 8px; margin: 12px 0; }
select { min-height: 110px; width: 100%; }
input { flex: 1; min-width: 0; }
</style>
