<script setup>
import { ref, onMounted } from 'vue';
import { WebhooksAPI } from '../api/endpoints';
import { useToast } from '../stores/toast';
import StButton from '../components/StButton.vue';
import Modal from '../components/Modal.vue';
import Switch from '../components/Switch.vue';

const items = ref([]);
const editing = ref(null);
const toast = useToast();

const EVENT_LIST = [
  'ticket.create', 'ticket.claim', 'ticket.close', 'ticket.reopen',
  'ticket.priority', 'ticket.tags', 'ticket.reply', 'ticket.rating',
  'config.update', 'option.create', 'option.update',
];

async function load() { items.value = await WebhooksAPI.list(); }
onMounted(load);

function openCreate() {
  editing.value = { id: null, name: '', url: '', secret: '', events: '*', enabled: true };
}
function openEdit(it) { editing.value = { ...it, eventsArr: (it.events || '').split(',').map(x => x.trim()).filter(Boolean) }; }

async function save() {
  try {
    const payload = { ...editing.value };
    if (editing.value.eventsArr) payload.events = editing.value.eventsArr.join(',');
    delete payload.eventsArr;
    if (editing.value.id) await WebhooksAPI.update(editing.value.id, payload);
    else await WebhooksAPI.create(payload);
    toast.success('Đã lưu');
    editing.value = null;
    await load();
  } catch (e) { toast.error(e.response?.data?.message || 'Lỗi'); }
}

async function remove(it) {
  if (!confirm(`Xóa webhook "${it.name}"?`)) return;
  await WebhooksAPI.remove(it.id);
  await load();
}

function toggleEvent(ev) {
  if (!editing.value.eventsArr) editing.value.eventsArr = [];
  const idx = editing.value.eventsArr.indexOf(ev);
  if (idx >= 0) editing.value.eventsArr.splice(idx, 1);
  else editing.value.eventsArr.push(ev);
}

function copy(text) {
  navigator.clipboard?.writeText(text);
  toast.success('Đã copy');
}
</script>

<template>
  <div class="page-header">
    <div>
      <h1 class="page-title">Webhooks</h1>
      <p class="page-sub">Gửi POST đến URL bên ngoài khi có event (Zapier, n8n, IFTTT...)</p>
    </div>
    <StButton variant="primary" @click="openCreate">+ Thêm webhook</StButton>
  </div>

  <div class="table-wrap">
    <table>
      <thead><tr><th>Tên</th><th>URL</th><th>Events</th><th>Active</th><th></th></tr></thead>
      <tbody>
        <tr v-if="!items.length"><td colspan="5" class="empty">Chưa có webhook</td></tr>
        <tr v-for="it in items" :key="it.id">
          <td><strong>{{ it.name }}</strong></td>
          <td><code style="font-size: 11px;">{{ it.url.slice(0, 40) }}{{ it.url.length > 40 ? '...' : '' }}</code></td>
          <td><span class="muted text-xs">{{ it.events || '*' }}</span></td>
          <td><span :class="['badge', it.enabled ? 'badge-green' : 'badge-gray']">{{ it.enabled ? 'On' : 'Off' }}</span></td>
          <td style="white-space: nowrap;">
            <StButton variant="ghost" size="sm" @click="openEdit(it)">Sửa</StButton>
            <StButton variant="danger" size="sm" @click="remove(it)" style="margin-left: 4px;">Xóa</StButton>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="editing" :model-value="!!editing" size="lg" @close="editing = null">
    <template #title>{{ editing.id ? '✏️ Sửa webhook' : '➕ Thêm webhook' }}</template>
    <div class="form-row"><label>Tên</label><input v-model="editing.name" placeholder="Zapier integration" /></div>
    <div class="form-row"><label>URL</label><input v-model="editing.url" placeholder="https://hooks.zapier.com/..." /></div>
    <div class="form-row">
      <label>Secret (HMAC signing) — leave blank để tự generate</label>
      <div class="flex gap-2">
        <input v-model="editing.secret" style="flex: 1;" />
        <StButton v-if="editing.secret" variant="ghost" size="sm" @click="copy(editing.secret)">Copy</StButton>
      </div>
      <div class="muted text-xs">Header <code>X-Webhook-Signature: sha256=...</code> để verify request.</div>
    </div>

    <div class="form-row">
      <label>Events</label>
      <div class="flex" style="flex-wrap: wrap; gap: 6px;">
        <button
          v-for="ev in EVENT_LIST" :key="ev"
          :class="['btn', 'btn-sm', editing.eventsArr?.includes(ev) ? 'btn-primary' : 'btn-ghost']"
          @click="toggleEvent(ev)"
        >{{ ev }}</button>
      </div>
      <div class="muted text-xs mt-2">Bỏ trống = nhận tất cả events. Có thể nhập <code>*</code> để wildcard.</div>
    </div>

    <Switch v-model="editing.enabled">Bật webhook</Switch>

    <template #actions="{ close }">
      <StButton variant="ghost" @click="close">Hủy</StButton>
      <StButton variant="primary" @click="save">Lưu</StButton>
    </template>
  </Modal>
</template>
