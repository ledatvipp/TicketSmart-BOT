<script setup>
import { ref, onMounted, computed } from 'vue';
import { ConfigAPI, OptionsAPI } from '../api/endpoints';
import { useToast } from '../stores/toast';
import StButton from '../components/StButton.vue';
import Tabs from '../components/Tabs.vue';
import Switch from '../components/Switch.vue';
import DiscordEmbedPreview from '../components/DiscordEmbedPreview.vue';
import ImageGalleryModal from '../components/ImageGalleryModal.vue';

const cfg = ref(null);
const options = ref([]);
const tab = ref('setup');
const toast = useToast();
const saving = ref(false);
const publishingSetup = ref(false);

const TABS = [
  { value: 'setup',  label: 'Setup Embed',  icon: 'settings' },
  { value: 'ticket', label: 'Ticket Embed', icon: 'confirmation_number' },
  { value: 'dm',     label: 'DM & Behavior', icon: 'mail' },
  { value: 'ids',    label: 'Discord IDs',  icon: 'fingerprint' },
];

const hasGeneratedBanner = ref(false);
const isDraggingImage = ref(false);
const isDraggingThumbnail = ref(false);
const isDraggingAuthorIcon = ref(false);
const isDraggingFooterIcon = ref(false);
const isDraggingTitle = ref(false);
const isDraggingDesc = ref(false);
const isDraggingFooter = ref(false);

const showGallery = ref(false);
const galleryTargetKey = ref('');

function openGalleryFor(key) {
  galleryTargetKey.value = key;
  showGallery.value = true;
}

function handleGallerySelect(url) {
  if (galleryTargetKey.value) {
    cfg.value[galleryTargetKey.value] = url;
    toast.success('Đã áp dụng ảnh từ thư viện!');
  }
}

const fileInputImageRef = ref(null);
const fileInputThumbnailRef = ref(null);
const fileInputAuthorIconRef = ref(null);
const fileInputFooterIconRef = ref(null);

onMounted(async () => {
  const [c, o] = await Promise.all([ConfigAPI.get(), OptionsAPI.list()]);
  cfg.value = c;
  options.value = o;
  hasGeneratedBanner.value = !!localStorage.getItem('last_generated_banner');
});

function useGeneratedBannerFor(key) {
  const data = localStorage.getItem('last_generated_banner');
  if (data) {
    cfg.value[key] = data;
    toast.success('Đã áp dụng ảnh vừa tạo!');
  } else {
    toast.error('Không tìm thấy ảnh vừa tạo');
  }
}

function handleFileSelect(e, key) {
  const file = e.target.files?.[0];
  if (file) {
    processFile(file, key);
  }
}

function processFile(file, key) {
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    toast.error('Vui lòng chọn tệp hình ảnh (.png, .jpg, .gif, .webp)');
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    toast.error('Ảnh phải nhỏ hơn 8MB');
    return;
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    cfg.value[key] = e.target.result;
    toast.success('Đã tải ảnh lên!');
  };
  reader.readAsDataURL(file);
}

function removeFile(key) {
  cfg.value[key] = '';
  if (key === 'embedImage' && fileInputImageRef.value) {
    fileInputImageRef.value.value = '';
  } else if (key === 'embedThumbnail' && fileInputThumbnailRef.value) {
    fileInputThumbnailRef.value.value = '';
  } else if (key === 'embedAuthorIcon' && fileInputAuthorIconRef.value) {
    fileInputAuthorIconRef.value.value = '';
  } else if (key === 'embedFooterIcon' && fileInputFooterIconRef.value) {
    fileInputFooterIconRef.value.value = '';
  }
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    cfg.value = await ConfigAPI.update(cfg.value);
    toast.success('Đã lưu cấu hình');
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi lưu');
  } finally {
    saving.value = false;
  }
}

async function publishSetup() {
  if (publishingSetup.value) return;
  publishingSetup.value = true;
  try {
    const res = await ConfigAPI.publishSetup(cfg.value);
    toast.success(`Đã cập nhật setup embed (${res.deleted || 0} bản cũ đã xóa)`);
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi cập nhật setup embed');
  } finally {
    publishingSetup.value = false;
  }
}

function setNoColor(key) {
  cfg.value[key] = 'none';
}

function setupMode() {
  return cfg.value.embedColor === 'none' ? 'container' : 'embed';
}

function setSetupMode(mode) {
  if (mode === 'container') cfg.value.embedColor = 'none';
  else if (cfg.value.embedColor === 'none') cfg.value.embedColor = '#5865F2';
}

// Preview vars
const nowTime = computed(() => new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }));

const previewVars = computed(() => ({
  ticketNum: '0042',
  user: '@Bạn',
  optionName: options.value[0]?.name || 'Hỗ trợ chung',
  channel: '#ticket-0042',
}));

// Setup embed fields cho preview (giả lập)
const setupFields = computed(() => {
  if (!cfg.value || !options.value.length) return [];
  return [];  // setup embed không có fields
});

// Setup embed select options
const setupSelectOptions = computed(() =>
  options.value.filter((o) => o.isActive).map((o) => ({
    label: `${o.emoji || '🗺️'} ${o.name}`,
    description: o.description || '',
  }))
);

// Ticket embed fields cho preview
const ticketFields = computed(() => {
  if (!cfg.value) return [];
  const f = [];
  if (cfg.value.ticketShowType)    f.push({ name: '📋 Loại Ticket', value: '🐛 Bug & Fix', inline: true });
  if (cfg.value.ticketShowCreator) f.push({ name: '👤 Người Tạo',   value: '@Bạn (you)',    inline: true });
  if (cfg.value.ticketShowTime)    f.push({ name: '📅 Thời Gian',    value: new Date().toLocaleString('vi-VN'), inline: true });
  if (cfg.value.ticketShowGuide)   f.push({ name: '📌 Hướng Dẫn',    value: cfg.value.ticketGuidance || '', inline: false });
  return f;
});
</script>

<template>
  <div v-if="!cfg" class="empty">Đang tải cấu hình...</div>

  <template v-else>
    <div class="page-header">
      <div>
        <h1 class="page-title">Cấu hình</h1>
        <p class="page-sub">Mọi thứ bạn cấu hình sẽ hiện lên Discord live ở cột phải</p>
      </div>
      <div class="flex gap-2">
        <StButton variant="ghost" @click="$router.go(-1)"> Quay lại</StButton>
        <StButton variant="primary" :disabled="saving" @click="save">
          <span class="material-symbols-outlined symbol-sm" style="vertical-align: middle; margin-right: 4px;">{{ saving ? 'progress_activity' : 'save' }}</span>
          {{ saving ? 'Đang lưu...' : 'Lưu cấu hình' }}
        </StButton>
      </div>
    </div>

    <Tabs v-model="tab" :tabs="TABS" />

    <div style="display: grid; grid-template-columns: 1fr 560px; gap: 24px; align-items: start;">
      <!-- ─── EDITOR ─── -->
      <div class="card">
        <!-- TAB: Setup -->
        <template v-if="tab === 'setup'">
          <div class="config-section-head">
            <div>
              <h3>Embed setup</h3>
              <p>Message public để user chọn loại hỗ trợ và tạo ticket.</p>
            </div>
            <StButton variant="primary" :disabled="publishingSetup || !cfg.embedChannelId" @click="publishSetup">
              <span class="material-symbols-outlined symbol-sm">cloud_upload</span>
              {{ publishingSetup ? 'Đang cập nhật...' : 'Cập nhật lên Discord' }}
            </StButton>
          </div>

          <div 
            class="form-row drag-drop-textarea" 
            :class="{ 'drag-over': isDraggingTitle }"
            @dragover.prevent="isDraggingTitle = true"
            @dragleave.prevent="isDraggingTitle = false"
            @drop.prevent="isDraggingTitle = false; processFile($event.dataTransfer?.files?.[0], 'embedAuthorIcon')"
          >
            <label>Title</label>
            <textarea v-model="cfg.embedTitle" placeholder="Tiêu đề embed..."></textarea>
          </div>
          <div 
            class="form-row drag-drop-textarea" 
            :class="{ 'drag-over': isDraggingDesc }"
            @dragover.prevent="isDraggingDesc = true"
            @dragleave.prevent="isDraggingDesc = false"
            @drop.prevent="isDraggingDesc = false; processFile($event.dataTransfer?.files?.[0], 'embedImage')"
          >
            <label>Description</label>
            <textarea v-model="cfg.embedDesc" style="min-height: 140px;" placeholder="Mô tả chi tiết..."></textarea>
          </div>
          <div class="grid-2">
            <div 
              class="form-row drag-drop-textarea" 
              :class="{ 'drag-over': isDraggingFooter }"
              @dragover.prevent="isDraggingFooter = true"
              @dragleave.prevent="isDraggingFooter = false"
              @drop.prevent="isDraggingFooter = false; processFile($event.dataTransfer?.files?.[0], 'embedFooterIcon')"
            >
              <label>Footer</label>
              <textarea v-model="cfg.embedFooter" placeholder="Chân trang embed..."></textarea>
            </div>
            <div class="form-row">
              <label>Color</label>
              <div class="color-control">
                <input v-if="cfg.embedColor !== 'none'" v-model="cfg.embedColor" type="color" />
                <span v-else class="no-color-preview">Container không màu</span>
                <button type="button" @click="setNoColor('embedColor')">Không màu</button>
                <button v-if="cfg.embedColor === 'none'" type="button" @click="cfg.embedColor = '#5865F2'">Dùng màu</button>
              </div>
            </div>
          </div>
          <div class="grid-2">
            <!-- Thumbnail (góc phải) -->
            <div class="form-row">
              <label>Thumbnail (góc phải)</label>
              <div 
                class="upload-dropzone" 
                :class="{ active: isDraggingThumbnail, 'has-file': cfg.embedThumbnail && cfg.embedThumbnail.startsWith('data:') }"
                @dragover.prevent="isDraggingThumbnail = true"
                @dragleave.prevent="isDraggingThumbnail = false"
                @drop.prevent="isDraggingThumbnail = false; processFile($event.dataTransfer?.files?.[0], 'embedThumbnail')"
                @click="fileInputThumbnailRef.click()"
              >
                <input 
                  type="file" 
                  ref="fileInputThumbnailRef" 
                  style="display: none;" 
                  accept="image/*" 
                  @change="handleFileSelect($event, 'embedThumbnail')"
                />
                
                <div v-if="cfg.embedThumbnail && cfg.embedThumbnail.startsWith('data:')" class="uploaded-preview-container" @click.stop>
                  <img :src="cfg.embedThumbnail" class="uploaded-thumb" />
                  <div class="uploaded-actions">
                    <span class="file-info-text">Ảnh đã chọn (Local)</span>
                    <button type="button" class="btn-remove-file" @click="removeFile('embedThumbnail')">
                      <span class="material-symbols-outlined symbol-sm">delete</span> Gỡ bỏ
                    </button>
                  </div>
                </div>
                
                <div v-else class="dropzone-prompt">
                  <span class="material-symbols-outlined upload-icon">cloud_upload</span>
                  <p class="prompt-text">Kéo thả ảnh hoặc click để chọn</p>
                </div>
              </div>
              <div class="image-alternatives">
                <input 
                  v-if="!cfg.embedThumbnail || !cfg.embedThumbnail.startsWith('data:')" 
                  v-model="cfg.embedThumbnail" 
                  placeholder="Hoặc dán URL: https://..." 
                  class="url-input"
                />
                <div class="flex gap-2" style="margin-top: 4px; width: 100%;">
                  <button 
                    v-if="hasGeneratedBanner" 
                    type="button" 
                    class="btn-use-generated" 
                    @click="useGeneratedBannerFor('embedThumbnail')"
                  >
                    <span class="material-symbols-outlined symbol-sm">auto_awesome</span>
                    Ảnh vừa tạo
                  </button>
                  <button 
                    type="button" 
                    class="btn-use-generated" 
                    style="background: var(--surface-container-high);"
                    @click="openGalleryFor('embedThumbnail')"
                  >
                    <span class="material-symbols-outlined symbol-sm">collections</span>
                    Chọn từ thư viện
                  </button>
                </div>
              </div>
            </div>

            <!-- Image (lớn ở dưới) -->
            <div class="form-row">
              <label>Hình ảnh (lớn ở dưới)</label>
              <div 
                class="upload-dropzone" 
                :class="{ active: isDraggingImage, 'has-file': cfg.embedImage && cfg.embedImage.startsWith('data:') }"
                @dragover.prevent="isDraggingImage = true"
                @dragleave.prevent="isDraggingImage = false"
                @drop.prevent="isDraggingImage = false; processFile($event.dataTransfer?.files?.[0], 'embedImage')"
                @click="fileInputImageRef.click()"
              >
                <input 
                  type="file" 
                  ref="fileInputImageRef" 
                  style="display: none;" 
                  accept="image/*" 
                  @change="handleFileSelect($event, 'embedImage')"
                />
                
                <div v-if="cfg.embedImage && cfg.embedImage.startsWith('data:')" class="uploaded-preview-container" @click.stop>
                  <img :src="cfg.embedImage" class="uploaded-thumb" />
                  <div class="uploaded-actions">
                    <span class="file-info-text">Ảnh đã chọn (Local)</span>
                    <button type="button" class="btn-remove-file" @click="removeFile('embedImage')">
                      <span class="material-symbols-outlined symbol-sm">delete</span> Gỡ bỏ
                    </button>
                  </div>
                </div>
                
                <div v-else class="dropzone-prompt">
                  <span class="material-symbols-outlined upload-icon">cloud_upload</span>
                  <p class="prompt-text">Kéo thả ảnh hoặc click để chọn</p>
                </div>
              </div>
              <div class="image-alternatives">
                <input 
                  v-if="!cfg.embedImage || !cfg.embedImage.startsWith('data:')" 
                  v-model="cfg.embedImage" 
                  placeholder="Hoặc dán URL: https://..." 
                  class="url-input"
                />
                <div class="flex gap-2" style="margin-top: 4px; width: 100%;">
                  <button 
                    v-if="hasGeneratedBanner" 
                    type="button" 
                    class="btn-use-generated" 
                    @click="useGeneratedBannerFor('embedImage')"
                  >
                    <span class="material-symbols-outlined symbol-sm">auto_awesome</span>
                    Ảnh vừa tạo
                  </button>
                  <button 
                    type="button" 
                    class="btn-use-generated" 
                    style="background: var(--surface-container-high);"
                    @click="openGalleryFor('embedImage')"
                  >
                    <span class="material-symbols-outlined symbol-sm">collections</span>
                    Chọn từ thư viện
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="grid-2" style="margin-top: 16px;">
            <!-- Author Icon -->
            <div class="form-row">
              <label>Ảnh ở Title / Author (Tròn nhỏ)</label>
              <div 
                class="upload-dropzone" 
                :class="{ active: isDraggingAuthorIcon, 'has-file': cfg.embedAuthorIcon && cfg.embedAuthorIcon.startsWith('data:') }"
                @dragover.prevent="isDraggingAuthorIcon = true"
                @dragleave.prevent="isDraggingAuthorIcon = false"
                @drop.prevent="isDraggingAuthorIcon = false; processFile($event.dataTransfer?.files?.[0], 'embedAuthorIcon')"
                @click="fileInputAuthorIconRef.click()"
              >
                <input 
                  type="file" 
                  ref="fileInputAuthorIconRef" 
                  style="display: none;" 
                  accept="image/*" 
                  @change="handleFileSelect($event, 'embedAuthorIcon')"
                />
                
                <div v-if="cfg.embedAuthorIcon && cfg.embedAuthorIcon.startsWith('data:')" class="uploaded-preview-container" @click.stop>
                  <img :src="cfg.embedAuthorIcon" class="uploaded-thumb" style="border-radius: 50%; width: 50px; height: 50px; object-fit: cover;" />
                  <div class="uploaded-actions">
                    <span class="file-info-text">Ảnh đã chọn (Local)</span>
                    <button type="button" class="btn-remove-file" @click="removeFile('embedAuthorIcon')">
                      <span class="material-symbols-outlined symbol-sm">delete</span> Gỡ bỏ
                    </button>
                  </div>
                </div>
                
                <div v-else class="dropzone-prompt">
                  <span class="material-symbols-outlined upload-icon">cloud_upload</span>
                  <p class="prompt-text">Kéo thả ảnh hoặc click để chọn</p>
                </div>
              </div>
              <div class="image-alternatives">
                <input 
                  v-if="!cfg.embedAuthorIcon || !cfg.embedAuthorIcon.startsWith('data:')" 
                  v-model="cfg.embedAuthorIcon" 
                  placeholder="Hoặc dán URL: https://..." 
                  class="url-input"
                />
              </div>
            </div>

            <!-- Footer Icon -->
            <div class="form-row">
              <label>Ảnh ở Footer (Tròn nhỏ)</label>
              <div 
                class="upload-dropzone" 
                :class="{ active: isDraggingFooterIcon, 'has-file': cfg.embedFooterIcon && cfg.embedFooterIcon.startsWith('data:') }"
                @dragover.prevent="isDraggingFooterIcon = true"
                @dragleave.prevent="isDraggingFooterIcon = false"
                @drop.prevent="isDraggingFooterIcon = false; processFile($event.dataTransfer?.files?.[0], 'embedFooterIcon')"
                @click="fileInputFooterIconRef.click()"
              >
                <input 
                  type="file" 
                  ref="fileInputFooterIconRef" 
                  style="display: none;" 
                  accept="image/*" 
                  @change="handleFileSelect($event, 'embedFooterIcon')"
                />
                
                <div v-if="cfg.embedFooterIcon && cfg.embedFooterIcon.startsWith('data:')" class="uploaded-preview-container" @click.stop>
                  <img :src="cfg.embedFooterIcon" class="uploaded-thumb" style="border-radius: 50%; width: 50px; height: 50px; object-fit: cover;" />
                  <div class="uploaded-actions">
                    <span class="file-info-text">Ảnh đã chọn (Local)</span>
                    <button type="button" class="btn-remove-file" @click="removeFile('embedFooterIcon')">
                      <span class="material-symbols-outlined symbol-sm">delete</span> Gỡ bỏ
                    </button>
                  </div>
                </div>
                
                <div v-else class="dropzone-prompt">
                  <span class="material-symbols-outlined upload-icon">cloud_upload</span>
                  <p class="prompt-text">Kéo thả ảnh hoặc click để chọn</p>
                </div>
              </div>
              <div class="image-alternatives">
                <input 
                  v-if="!cfg.embedFooterIcon || !cfg.embedFooterIcon.startsWith('data:')" 
                  v-model="cfg.embedFooterIcon" 
                  placeholder="Hoặc dán URL: https://..." 
                  class="url-input"
                />
              </div>
            </div>
          </div>
          <div class="form-row"><label>Select placeholder</label><input v-model="cfg.selectPlaceholder" /></div>
        </template>

        <!-- TAB: Ticket -->
        <template v-if="tab === 'ticket'">
          <h3 style="margin: 0 0 16px;">Embed ticket — hiện khi user tạo ticket mới</h3>
          <p class="muted text-sm" style="margin: -8px 0 16px;">
            Biến: <code style="background: var(--bg-2); padding: 2px 6px; border-radius: 4px;">{ticketNum}</code>
            <code style="background: var(--bg-2); padding: 2px 6px; border-radius: 4px; margin: 0 4px;">{user}</code>
            <code style="background: var(--bg-2); padding: 2px 6px; border-radius: 4px;">{optionName}</code>
          </p>

          <div class="grid-2">
            <div class="form-row"><label>Title</label><input v-model="cfg.ticketTitle" /></div>
            <div class="form-row">
              <label>Color</label>
              <div class="color-control">
                <input v-if="cfg.ticketColor !== 'none'" v-model="cfg.ticketColor" type="color" />
                <span v-else class="no-color-preview">Không màu</span>
                <button type="button" @click="setNoColor('ticketColor')">Không màu</button>
                <button v-if="cfg.ticketColor === 'none'" type="button" @click="cfg.ticketColor = '#5865F2'">Dùng màu</button>
              </div>
            </div>
          </div>
          <div class="form-row"><label>Description</label><textarea v-model="cfg.ticketDesc"></textarea></div>
          <div class="form-row"><label>Guidance (hiển thị trong field "Hướng Dẫn")</label><textarea v-model="cfg.ticketGuidance"></textarea></div>
          <div class="form-row"><label>Footer</label><input v-model="cfg.ticketFooter" /></div>

          <div style="margin-top: 16px; display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px;">
            <Switch v-model="cfg.ticketShowType">Hiện field "Loại Ticket"</Switch>
            <Switch v-model="cfg.ticketShowCreator">Hiện field "Người Tạo"</Switch>
            <Switch v-model="cfg.ticketShowTime">Hiện field "Thời Gian"</Switch>
            <Switch v-model="cfg.ticketShowGuide">Hiện field "Hướng Dẫn"</Switch>
          </div>
        </template>

        <!-- TAB: DM & Behavior -->
        <template v-if="tab === 'dm'">
          <h3 style="margin: 0 0 16px;">DM & hành vi bot</h3>

          <div style="display: grid; gap: 14px;">
            <Switch v-model="cfg.dmOnTicketCreate">
              <div>
                <div style="font-weight: 600;">Gửi DM cho user khi tạo ticket</div>
                <div class="muted text-xs">User sẽ nhận tin nhắn riêng có link đến channel ticket</div>
              </div>
            </Switch>

            <Switch v-model="cfg.deleteSetupMessages">
              <div>
                <div style="font-weight: 600;">Auto-xóa tin nhắn trong setup channel</div>
                <div class="muted text-xs">Channel có embed setup sẽ chỉ giữ tin của bot</div>
              </div>
            </Switch>
          </div>

          <div class="form-row" style="margin-top: 24px;">
            <label>Nội dung DM</label>
            <textarea v-model="cfg.dmMessage" style="min-height: 100px;"></textarea>
            <div class="muted text-xs">Biến: {ticketNum}, {channel}</div>
          </div>

          <h3 style="margin: 28px 0 16px;">Auto Cleanup kênh ticket đã đóng</h3>
          <div class="form-row">
            <label for="closed-retention">Giữ kênh sau khi đóng (giờ)</label>
            <input id="closed-retention" v-model.number="cfg.closedTicketRetentionHours" type="number" min="0" max="720" step="1" />
            <div class="muted text-xs">
              0 = tắt (kênh bị xóa sau 5 giây như cũ). Đặt N &gt; 0: kênh được lưu trữ (người tạo không gửi thêm được) N giờ rồi tự động xóa. Tối đa 720 giờ (30 ngày).
            </div>
          </div>
        </template>

        <!-- TAB: IDs -->
        <template v-if="tab === 'ids'">
          <h3 style="margin: 0 0 16px;">Discord IDs</h3>
          <p class="muted text-sm" style="margin: -8px 0 20px;">
            Bật Developer Mode trong Discord → click chuột phải vào channel/role → Copy ID
          </p>

          <div class="form-row">
            <label>Embed channel ID</label>
            <input v-model="cfg.embedChannelId" placeholder="Channel có embed setup ticket" />
            <div class="muted text-xs">Sau khi đổi channel hoặc chỉnh setup embed, bấm “Cập nhật lên Discord” ở tab Setup Embed để xóa bản cũ và gửi bản mới.</div>
          </div>
          <div class="form-row">
            <label>Log channel ID</label>
            <input v-model="cfg.logChannelId" placeholder="Channel nhận log khi ticket đóng" />
          </div>
          <div class="form-row">
            <label>Staff role ID</label>
            <input v-model="cfg.staffRoleId" placeholder="Role có quyền claim/close ticket" />
          </div>
        </template>
      </div>

      <!-- ─── LIVE PREVIEW ─── -->
      <div style="position: sticky; top: 24px;">
        <div class="card card-glass">
          <div class="flex" style="align-items: center; justify-content: space-between; margin-bottom: 14px;">
            <h3 style="margin: 0; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; color: var(--on-surface-variant);">
              <span class="material-symbols-outlined symbol-sm">visibility</span>
              Live Preview
            </h3>
            <span class="badge badge-brand">{{ TABS.find(t => t.value === tab)?.label }}</span>
          </div>
          <!-- Setup embed preview -->
          <div v-if="tab === 'setup' && cfg.embedColor === 'none'" class="discord-frame">
            <div class="discord-msg">
              <div class="discord-avatar">B</div>
              <div style="flex: 1; min-width: 0;">
                <div class="discord-author">
                  <span class="discord-name">Ticket Bot</span>
                  <span class="discord-bot-tag">BOT</span>
                  <span class="discord-time">{{ nowTime }}</span>
                </div>
                <div class="container-preview" style="border-left-color: transparent;">
                  <img v-if="cfg.embedAuthorIcon" :src="cfg.embedAuthorIcon" alt="" style="margin-bottom: 8px; border-radius: 4px; max-height: 80px; object-fit: contain;" />
                  <img v-if="cfg.embedImage" :src="cfg.embedImage" alt="" />
                  <div v-if="cfg.embedImage" class="container-divider"></div>
                  
                  <div v-if="cfg.embedThumbnail" class="container-section-preview">
                    <div class="text-content">
                      <h2 v-if="cfg.embedTitle">{{ cfg.embedTitle }}</h2>
                      <p v-if="cfg.embedDesc">{{ cfg.embedDesc }}</p>
                    </div>
                    <img :src="cfg.embedThumbnail" class="container-thumbnail-preview" />
                  </div>
                  <template v-else>
                    <h2 v-if="cfg.embedTitle">{{ cfg.embedTitle }}</h2>
                    <p v-if="cfg.embedDesc">{{ cfg.embedDesc }}</p>
                  </template>

                  <img v-if="cfg.embedFooterIcon" :src="cfg.embedFooterIcon" alt="" style="margin-top: 8px; border-radius: 4px; max-height: 60px; object-fit: contain;" />
                  <div v-if="cfg.embedFooter" class="container-divider"></div>
                  <small v-if="cfg.embedFooter">{{ cfg.embedFooter }}</small>
                </div>
                <div v-if="cfg.selectPlaceholder" class="discord-select" style="margin-top: 8px;">
                  <span style="color: #80848e; flex: 1;">{{ cfg.selectPlaceholder }}</span>
                  <span style="color: #80848e;">▾</span>
                </div>
              </div>
            </div>
          </div>

          <DiscordEmbedPreview
            v-if="tab === 'setup' && cfg.embedColor !== 'none'"
            :title="cfg.embedTitle"
            :description="cfg.embedDesc"
            :color="cfg.embedColor"
            :footer="cfg.embedFooter"
            :thumbnail="cfg.embedThumbnail"
            :image="cfg.embedImage"
            :author-icon="cfg.embedAuthorIcon"
            :footer-icon="cfg.embedFooterIcon"
            :select-placeholder="cfg.selectPlaceholder"
            :select-options="setupSelectOptions"
          />
          <!-- Ticket embed preview -->
          <DiscordEmbedPreview
            v-if="tab === 'ticket'"
            :title="cfg.ticketTitle"
            :description="cfg.ticketDesc"
            :color="cfg.ticketColor"
            :footer="cfg.ticketFooter"
            :fields="ticketFields"
            :vars="previewVars"
            content="@Bạn"
            :buttons="[
              { label: 'Claim', style: 'success' },
              { label: 'Đóng', style: 'danger' },
              { label: 'Buộc Đóng', style: 'secondary' },
            ]"
          />

          <!-- DM preview -->
          <div v-if="tab === 'dm'" class="discord-frame">
            <div class="discord-msg">
              <div class="discord-avatar">B</div>
              <div style="flex: 1;">
                <div class="discord-author">
                  <span class="discord-name">Ticket Bot</span>
                  <span class="discord-bot-tag">BOT</span>
                </div>
                <div v-if="cfg.dmOnTicketCreate" style="white-space: pre-wrap; color: #dbdee1;">
                  {{ (cfg.dmMessage || '').replace('{ticketNum}', '0042').replace('{channel}', '#ticket-0042') }}
                </div>
                <div v-else class="muted text-xs">DM đang tắt</div>
              </div>
            </div>
          </div>

          <!-- IDs tab — không preview, chỉ chú thích -->
          <div v-if="tab === 'ids'" class="empty">
            ID không có preview — lưu xong test trên Discord
          </div>
        </div>
      </div>
    </div>
    <ImageGalleryModal v-model="showGallery" @select="handleGallerySelect" />
  </template>
</template>

<style scoped>
.config-section-head {
  display: flex;
  justify-content: space-between;
  align-items: start;
  gap: 16px;
  margin-bottom: 16px;
}

.config-section-head h3 {
  margin: 0;
}

.config-section-head p {
  margin: 4px 0 0;
  color: var(--on-surface-variant);
  font-size: 13px;
}

.color-control {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.color-control input[type="color"] {
  width: 48px;
  height: 38px;
  padding: 4px;
}

.color-control button {
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--outline-variant);
  border-radius: 999px;
  background: var(--surface-container-low);
  color: var(--on-surface);
}

.no-color-preview {
  height: 36px;
  display: inline-flex;
  align-items: center;
  padding: 0 12px;
  border: 1px dashed var(--outline);
  border-radius: 999px;
  color: var(--on-surface-variant);
  font-size: 12px;
}

.upload-dropzone {
  border: 2px dashed var(--outline-variant);
  border-radius: 12px;
  padding: 16px;
  text-align: center;
  background: var(--surface-container-low);
  cursor: pointer;
  transition: all 0.2s ease;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100px;
}

.upload-dropzone:hover, .upload-dropzone.active {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary), transparent 95%);
}

.dropzone-prompt {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.upload-icon {
  font-size: 28px;
  color: var(--on-surface-variant);
  margin-bottom: 2px;
}

.prompt-text {
  font-size: 12px;
  font-weight: 500;
  margin: 0;
  color: var(--on-surface);
}

.uploaded-preview-container {
  display: flex;
  align-items: center;
  gap: 16px;
  width: 100%;
}

.uploaded-thumb {
  width: 100px;
  height: 50px;
  object-fit: contain;
  border-radius: 6px;
  background: #020617;
  border: 1px solid var(--outline-variant);
}

.uploaded-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  flex-grow: 1;
}

.file-info-text {
  font-size: 12px;
  font-weight: 600;
  color: var(--on-surface);
}

.btn-remove-file {
  display: flex;
  align-items: center;
  gap: 4px;
  background: color-mix(in srgb, var(--error), transparent 90%);
  color: var(--error);
  border: 1px solid color-mix(in srgb, var(--error), transparent 75%);
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
  font-weight: 500;
  transition: all 0.15s ease;
}

.btn-remove-file:hover {
  background: var(--error);
  color: #fff;
}

.image-alternatives {
  display: flex;
  gap: 10px;
  margin-top: 10px;
  align-items: center;
  width: 100%;
}

.url-input {
  flex-grow: 1;
}

.btn-use-generated {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 38px;
  padding: 0 14px;
  background: var(--surface-container-high);
  color: var(--on-surface);
  border: 1px solid var(--outline-variant);
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
}

.btn-use-generated:hover {
  background: var(--primary);
  color: #fff;
  border-color: var(--primary);
}
.btn-use-generated span {
  font-size: 16px;
}

.drag-drop-textarea {
  position: relative;
  transition: all 0.2s ease;
  border: 1px solid transparent;
  border-radius: 8px;
}
.drag-drop-textarea.drag-over {
  background: color-mix(in srgb, var(--primary), transparent 95%);
  border-color: var(--primary) !important;
}

.container-section-preview {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.container-section-preview .text-content {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 10px;
}

.container-thumbnail-preview {
  width: 80px;
  height: 80px;
  object-fit: cover;
  border-radius: 6px;
  flex-shrink: 0;
}

@media (max-width: 760px) {
  .config-section-head {
    display: grid;
  }
}
</style>
