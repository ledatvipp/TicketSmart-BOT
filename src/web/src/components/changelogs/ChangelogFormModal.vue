<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { ChangelogsAPI } from '../../api/endpoints';
import { useToast } from '../../stores/toast';
import { errorMessage } from '../../composables/useAsync';
import { CATEGORIES, STATUSES, csvToTags, tagsToCsv } from '../../utils/changelogMeta';
import Modal from '../Modal.vue';
import StButton from '../StButton.vue';
import Tabs from '../Tabs.vue';
import SafeMarkdown from '../SafeMarkdown.vue';

// Modal tạo/sửa changelog. `changelog` = null → tạo mới.
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  changelog: { type: Object, default: null },
});
const emit = defineEmits(['update:modelValue', 'saved', 'refined']);

const MAX_CONTENT = 50_000;
const EDITOR_TABS = [
  { value: 'edit', label: 'Soạn thảo', icon: 'edit_note' },
  { value: 'preview', label: 'Xem trước', icon: 'visibility' },
];

const toast = useToast();
const tab = ref('edit');
const saving = ref(false);
const refining = ref(false);
const submitted = ref(false);
const isEdit = computed(() => !!props.changelog?.id);

const CLUSTER_PRESETS = ['Skyblock', 'Survival', 'OneBlock', 'BoxPvP', 'Lobby', 'Toàn Server'];

const emptyForm = () => ({
  cluster: '', version: '', title: '', category: 'GENERAL', status: 'DRAFT', tagsText: '', content: '', rawNotes: '',
});
const form = reactive(emptyForm());

function fillForm() {
  Object.assign(form, emptyForm());
  tab.value = 'edit';
  submitted.value = false;
  const c = props.changelog;
  if (!c) return;
  const parsedTags = csvToTags(tagsToCsv(c.tags));
  const clusterTag = parsedTags.find((t) => /^cụm\s*:/i.test(t));
  const otherTags = parsedTags.filter((t) => !/^cụm\s*:/i.test(t));
  Object.assign(form, {
    cluster: clusterTag ? clusterTag.replace(/^cụm\s*:\s*/i, '').trim() : '',
    version: c.version || '',
    title: c.title || '',
    category: c.category || 'GENERAL',
    status: c.status || 'DRAFT',
    tagsText: otherTags.join(', '),
    content: c.content || '',
    rawNotes: c.rawNotes || '',
  });
}
watch(() => [props.modelValue, props.changelog], ([open]) => { if (open) fillForm(); }, { immediate: true });

const tags = computed(() => {
  const base = csvToTags(form.tagsText);
  if (form.cluster.trim()) {
    return [`Cụm: ${form.cluster.trim()}`, ...base.filter((t) => !/^cụm\s*:/i.test(t))];
  }
  return base;
});
const errors = computed(() => {
  const e = {};
  if (!form.version.trim()) e.version = 'Vui lòng nhập phiên bản';
  if (!form.title.trim()) e.title = 'Vui lòng nhập tiêu đề';
  if (!form.content.trim()) e.content = 'Nội dung không được để trống';
  else if (form.content.length > MAX_CONTENT) e.content = `Tối đa ${MAX_CONTENT.toLocaleString('vi-VN')} ký tự`;
  if (form.rawNotes.length > MAX_CONTENT) e.rawNotes = `Tối đa ${MAX_CONTENT.toLocaleString('vi-VN')} ký tự`;
  return e;
});

async function save() {
  submitted.value = true;
  if (Object.keys(errors.value).length) {
    tab.value = 'edit';
    return;
  }
  saving.value = true;
  try {
    const clusterName = form.cluster.trim();
    const cleanTitle = form.title.trim();
    const finalTitle =
      clusterName && !cleanTitle.toLowerCase().includes(clusterName.toLowerCase())
        ? `[${clusterName}] ${cleanTitle}`
        : cleanTitle;
    const payload = {
      version: form.version.trim(),
      title: finalTitle,
      category: form.category,
      status: form.status,
      content: form.content,
      rawNotes: form.rawNotes,
      tags: tags.value,
    };
    const saved = isEdit.value
      ? await ChangelogsAPI.update(props.changelog.id, payload)
      : await ChangelogsAPI.create(payload);
    toast.success(isEdit.value ? 'Đã cập nhật changelog' : 'Đã tạo changelog');
    emit('update:modelValue', false);
    emit('saved', saved);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể lưu changelog'));
  } finally {
    saving.value = false;
  }
}

async function refineWithAi() {
  const source = form.rawNotes.trim() || form.content.trim();
  if (!source) {
    toast.error('Hãy nhập ghi chú thô hoặc nội dung trước khi nhờ AI');
    return;
  }
  if (!confirm('AI sẽ viết lại và thay thế nội dung hiện tại (lưu ngay vào hệ thống). Tiếp tục?')) return;
  refining.value = true;
  try {
    const updated = await ChangelogsAPI.aiRefine(props.changelog.id, { rawNotes: source });
    form.content = updated.content || form.content;
    toast.success(updated.aiSummary ? `Đã làm đẹp nội dung: ${updated.aiSummary}` : 'Đã làm đẹp nội dung bằng AI');
    emit('refined', updated);
    tab.value = 'preview';
  } catch (err) {
    toast.error(errorMessage(err, 'AI không thể xử lý lúc này'));
  } finally {
    refining.value = false;
  }
}
</script>

<template>
  <Modal :model-value="modelValue" size="xl" :close-on-backdrop="false" @update:model-value="emit('update:modelValue', $event)">
    <template #title>{{ isEdit ? 'Sửa changelog' : 'Tạo changelog (Theo Cụm / Hệ thống)' }}</template>

    <div class="cf-body">
      <div class="form-row">
        <label for="cl-cluster">Tên Cụm máy chủ (Skyblock, Survival, Toàn Server...)</label>
        <div class="flex gap-2" style="flex-wrap: wrap; align-items: center;">
          <input id="cl-cluster" v-model="form.cluster" maxlength="50" placeholder="VD: Skyblock, Survival, Toàn Server..." style="flex: 1; min-width: 180px;" />
          <button
            v-for="preset in CLUSTER_PRESETS"
            :key="preset"
            type="button"
            class="chip"
            :class="{ active: form.cluster.toLowerCase() === preset.toLowerCase() }"
            @click="form.cluster = preset"
          >
            🌐 {{ preset }}
          </button>
        </div>
      </div>

      <div class="grid-2">
        <div class="form-row">
          <label for="cl-version">Phiên bản *</label>
          <input id="cl-version" v-model="form.version" maxlength="50" placeholder="VD: 1.4.0" :aria-invalid="submitted && !!errors.version" />
          <small v-if="submitted && errors.version" class="field-error">{{ errors.version }}</small>
        </div>
        <div class="form-row">
          <label for="cl-title">Tiêu đề *</label>
          <input id="cl-title" v-model="form.title" maxlength="255" placeholder="VD: Thêm hệ thống cuộc họp" :aria-invalid="submitted && !!errors.title" />
          <small v-if="submitted && errors.title" class="field-error">{{ errors.title }}</small>
        </div>
      </div>

      <div class="grid-3">
        <div class="form-row">
          <label for="cl-category">Danh mục</label>
          <select id="cl-category" v-model="form.category">
            <option v-for="(meta, key) in CATEGORIES" :key="key" :value="key">{{ meta.label }}</option>
          </select>
        </div>
        <div class="form-row">
          <label for="cl-status">Trạng thái</label>
          <select id="cl-status" v-model="form.status">
            <option v-for="(meta, key) in STATUSES" :key="key" :value="key">{{ meta.label }}</option>
          </select>
        </div>
        <div class="form-row">
          <label for="cl-tags">Tags phụ (cách nhau bằng dấu phẩy)</label>
          <input id="cl-tags" v-model="form.tagsText" placeholder="bot, dashboard, bảo mật" />
          <small class="muted2">{{ tags.length }} tag (đã gồm Cụm nếu có)</small>
        </div>
      </div>

      <div class="cf-toolbar">
        <Tabs v-model="tab" :tabs="EDITOR_TABS" />
        <div v-if="isEdit" class="cf-ai">
          <StButton size="sm" :disabled="refining" @click="refineWithAi">
            <span class="material-symbols-outlined symbol-sm" aria-hidden="true">auto_awesome</span>
            {{ refining ? 'AI đang xử lý…' : 'Làm đẹp bằng AI' }}
          </StButton>
        </div>
        <small v-else class="muted2">Lưu changelog trước để dùng “Làm đẹp bằng AI”.</small>
      </div>

      <div v-show="tab === 'edit'">
        <div class="form-row">
          <label for="cl-content">Nội dung (Markdown) *</label>
          <textarea id="cl-content" v-model="form.content" class="cf-mono cf-content" placeholder="## Điểm mới&#10;- Thêm …&#10;- Sửa lỗi …" :aria-invalid="submitted && !!errors.content"></textarea>
          <small v-if="submitted && errors.content" class="field-error">{{ errors.content }}</small>
          <small v-else class="muted2">{{ form.content.length.toLocaleString('vi-VN') }} / {{ MAX_CONTENT.toLocaleString('vi-VN') }} ký tự</small>
        </div>
        <div class="form-row">
          <label for="cl-raw">Ghi chú thô (tùy chọn, làm nguyên liệu cho AI)</label>
          <textarea id="cl-raw" v-model="form.rawNotes" class="cf-mono" placeholder="Mỗi dòng một thay đổi…"></textarea>
          <small v-if="submitted && errors.rawNotes" class="field-error">{{ errors.rawNotes }}</small>
        </div>
      </div>

      <div v-show="tab === 'preview'" class="card cf-preview">
        <SafeMarkdown v-if="form.content.trim()" :text="form.content" />
        <p v-else class="muted text-sm">Chưa có nội dung để xem trước.</p>
      </div>
    </div>

    <template #actions="{ close }">
      <StButton variant="ghost" :disabled="saving" @click="close">Hủy</StButton>
      <StButton variant="primary" :disabled="saving || refining" @click="save">{{ saving ? 'Đang lưu…' : isEdit ? 'Lưu thay đổi' : 'Tạo changelog' }}</StButton>
    </template>
  </Modal>
</template>

<style scoped>
.field-error { color: var(--error); font-size: 12px; }
input[aria-invalid="true"], textarea[aria-invalid="true"] { border-color: var(--error); }
.cf-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.cf-mono { font-family: ui-monospace, monospace; }
.cf-content { min-height: 240px; }
.cf-preview { min-height: 240px; padding: 16px 18px; }
@media (max-width: 768px) { .grid-2, .grid-3 { grid-template-columns: 1fr; } }
</style>
