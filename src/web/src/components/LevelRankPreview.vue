<script setup>
import { computed, ref } from 'vue';

const props = defineProps({ config: { type: Object, default: null } });
const previewMode = ref('levelup');
const accent = computed(() => /^#[\da-f]{6}$/i.test(props.config?.accentColor || '') ? props.config.accentColor : '#5865F2');
</script>

<template>
  <section class="preview-panel" aria-labelledby="level-preview-heading">
    <div class="preview-heading">
      <span class="material-symbols-outlined" aria-hidden="true">visibility</span>
      <h2 id="level-preview-heading">Xem trước thẻ cấp độ</h2>
      <span class="preview-label">MINH HỌA</span>
    </div>

    <div class="preview-switch" role="group" aria-label="Kiểu thẻ xem trước">
      <button type="button" :aria-pressed="previewMode === 'levelup'" @click="previewMode = 'levelup'">Level Up</button>
      <button type="button" :aria-pressed="previewMode === 'rank'" @click="previewMode = 'rank'">Rank / Level</button>
    </div>

    <div :class="['rank-preview', { 'is-level-up': previewMode === 'levelup' }]" :style="{ '--rank-accent': accent }">
      <svg class="rank-scenery" viewBox="0 0 400 300" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path fill="#183c30" d="M140 300V228h26v-28h28v-24h26v24h24v-48h28v-24h26v28h24v-48h28v-26h28v42h22v176Z" />
        <path fill="#244b39" d="M236 300v-80h22v-26h22v-38h18v-32h18v32h18v38h20v26h20v80ZM350 300V172h16v-24h16v24h18v128Z" />
        <path fill="#102b24" d="M264 300v-57h-25v-18h14v-20h15v-22h13v-20h14v20h13v22h15v20h14v18h-26v57Z" />
        <g fill="#f2d36d" :opacity="previewMode === 'levelup' ? .68 : .24"><path d="M294 26h3v3h-3zM356 55h3v3h-3zM239 46h2v2h-2zM324 92h2v2h-2zM188 22h2v2h-2z" /></g>
      </svg>

      <div class="rank-brand"><span class="rank-brand-dot" aria-hidden="true"></span>IS7MC <span class="rank-brand-tag">LEVEL CHAT</span></div>

      <template v-if="previewMode === 'rank'">
        <div class="rank-kicker">PLAYER STATS</div>
        <div class="rank-player">
          <div class="rank-avatar" aria-hidden="true"><span>N</span></div>
          <div class="rank-name"><small>THÀNH VIÊN MINH HỌA</small><strong>Người chơi</strong><span>Mỗi cuộc trò chuyện, thêm một bước tiến.</span></div>
          <div class="rank-level">
            <svg class="rank-diamond" viewBox="0 0 32 28" aria-hidden="true" focusable="false"><path fill="#0a5351" d="M8 0h16v4h4v4h4v8h-8v6h-4v6h-8v-6H8v-6H0V8h4V4h4Z" /><path fill="#24c4b8" d="M8 4h16v4h4v4h-4v4h-4v6h-8v-6H8v-4H4V8h4Z" /><path fill="#67ebd9" d="M8 4h12v4h4v4H12v4H8v-4H4V8h4Z" /><path fill="#b9fff0" d="M12 4h8v4h-8zM8 8h4v4H8z" /></svg>
            <small>LEVEL</small><strong>12</strong>
          </div>
        </div>
        <div class="rank-details">
          <div class="rank-stat"><span>Tổng tích lũy</span><strong>3.095 <small>XP</small></strong></div>
          <div class="rank-stat"><span>Còn để lên cấp</span><strong>155 <small>XP</small></strong></div>
          <div class="rank-stat"><span>Xếp hạng</span><strong>#24</strong></div>
        </div>
      </template>

      <template v-else>
        <div class="levelup-kicker">LEVEL UP!</div>
        <div class="levelup-player">
          <div class="rank-avatar" aria-hidden="true"><span>N</span></div>
          <div class="rank-name"><small>CỘT MỐC MỚI</small><strong>Người chơi</strong><span>Vừa mở khóa một cấp độ mới.</span></div>
          <div class="reward-chest" aria-hidden="true"><span>🎁</span><small>+1 SPIN</small></div>
        </div>
        <div class="level-transition" aria-label="Level 11 lên level 12">
          <div><small>LEVEL CŨ</small><strong>11</strong></div>
          <span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span>
          <div class="new-level"><small>NEW LEVEL</small><strong>12</strong></div>
        </div>
        <div class="rank-details levelup-stats">
          <div class="rank-stat"><span>XP vừa nhận</span><strong>+20 <small>XP</small></strong></div>
          <div class="rank-stat"><span>Cột mốc</span><strong>NEW LEVEL</strong></div>
          <div class="rank-stat"><span>Phần thưởng</span><strong>+1 <small>SPIN</small></strong></div>
        </div>
      </template>

      <div class="rank-progress-title"><span>Tiến độ cấp 13</span><span>245 / 400 XP · 61%</span></div>
      <div class="rank-progress" aria-hidden="true"><span></span></div>
      <div class="rank-footer">Thẻ mẫu · Discord dùng số liệu thật của thành viên</div>
    </div>

    <p class="preview-note">Chuyển giữa card thường và card Level Up. Card Level Up thực tế còn hiển thị XP vừa nhận, số cấp tăng và reward Minecraft nếu có.</p>
    <div v-if="config?.imageEnabled === false" class="preview-disabled"><span class="material-symbols-outlined" aria-hidden="true">image_not_supported</span>Ảnh đang tắt. Bot dùng embed văn bản.</div>
    <div class="preview-commands"><code>/level me</code><code>/rank</code><code>/leaderboard</code></div>
  </section>
</template>

<style scoped>
@font-face { font-family: 'Press Start 2P'; src: url('/fonts/press-start-2p.ttf') format('truetype'); font-style: normal; font-weight: 400; font-display: swap; }
.preview-panel { min-width: 0; padding: 22px; border: 1px solid var(--v7-panel-border); border-radius: 20px; background: var(--v7-card); }
.preview-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.preview-heading > .material-symbols-outlined { color: var(--primary); font-size: 21px; }
.preview-heading h2 { font-size: 14px; margin: 0; }
.preview-label { margin-left: auto; padding: 4px 7px; border-radius: 6px; background: var(--surface-container-high); color: var(--on-surface-variant); font-size: 9px; font-weight: 800; letter-spacing: .07em; }
.preview-switch { display: flex; gap: 4px; padding: 4px; margin: 0 0 14px; border: 1px solid var(--outline-variant); border-radius: 10px; background: var(--surface-container); }
.preview-switch button { flex: 1; min-height: 34px; border: 0; border-radius: 7px; background: transparent; color: var(--on-surface-variant); font-size: 10px; font-weight: 750; cursor: pointer; }
.preview-switch button[aria-pressed="true"] { background: var(--surface-container-high); color: var(--on-surface); box-shadow: var(--shadow-sm); }
.rank-preview { --rank-text: #eef5e7; --rank-muted: #b7c9b5; position: relative; isolation: isolate; overflow: hidden; padding: 20px; border: 4px solid #091514; border-top-color: #526c5e; border-left-color: #526c5e; border-radius: 2px; background: repeating-conic-gradient(#ffffff03 0% 25%, transparent 0% 50%) 0 / 32px 32px, radial-gradient(ellipse at 88% 38%, #23726570, transparent 58%), linear-gradient(120deg, #0d191d, #102622 55%, #214031); color: var(--rank-text); box-shadow: 0 0 0 2px #070e10, inset 3px 0 color-mix(in srgb, var(--rank-accent), transparent 45%), 0 12px 24px #07141024; }
.rank-preview.is-level-up { background: repeating-conic-gradient(#ffffff03 0% 25%, transparent 0% 50%) 0 / 32px 32px, radial-gradient(ellipse at 82% 34%, #d9b84a42, transparent 52%), radial-gradient(ellipse at 66% 90%, #4bbd7b26, transparent 58%), linear-gradient(120deg, #0b171a, #10271f 54%, #39351d); border-top-color: #777052; border-left-color: #777052; }
.rank-preview::before { content: ''; position: absolute; inset: 5px; border: 1px solid #7baa8540; border-right-color: #05110e80; border-bottom-color: #05110e80; pointer-events: none; }
.rank-scenery { position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; pointer-events: none; }
.rank-brand { display: flex; align-items: center; gap: 6px; color: var(--rank-muted); font-size: 10px; font-weight: 700; letter-spacing: .06em; }
.rank-brand-dot { width: 6px; height: 6px; background: var(--rank-accent); }
.rank-brand-tag { margin-left: auto; font-size: 7px; }
.rank-brand-tag, .rank-kicker, .levelup-kicker, .rank-level small, .rank-level strong, .rank-stat strong, .level-transition strong, .reward-chest small { font-family: 'Press Start 2P', monospace; font-weight: 400; }
.rank-kicker, .levelup-kicker { margin: 22px 0 15px; font-size: 12px; line-height: 1.6; text-shadow: 2px 2px #050d0b; }
.rank-kicker { color: #a5d9b0; }
.levelup-kicker { color: #ffe27c; font-size: 15px; }
.rank-player, .levelup-player { display: flex; align-items: center; gap: 12px; }
.rank-avatar { flex: 0 0 58px; height: 58px; display: grid; place-items: center; border: 4px solid #152925; border-top-color: #a5b59a; border-left-color: #8b9b83; background: linear-gradient(135deg, #293e53 50%, #17332c 50%); box-shadow: inset 2px 2px #07171480, 0 0 0 1px #526b56, 0 0 0 3px #071210, 0 4px var(--rank-accent); }
.is-level-up .rank-avatar { border-top-color: #decf7d; border-left-color: #c5ad5c; box-shadow: inset 2px 2px #07171480, 0 0 0 1px #7f7244, 0 0 0 3px #071210, 0 4px #d9ba52; }
.rank-avatar span { font-size: 30px; font-weight: 800; text-shadow: 2px 2px #071210; }
.rank-name { flex: 1; min-width: 0; }
.rank-name small { display: block; color: var(--rank-muted); font-size: 8px; line-height: 1.5; }
.rank-name strong { display: block; font-size: 21px; line-height: 1.35; margin: 4px 0; overflow-wrap: anywhere; text-shadow: 1px 2px #071210; }
.rank-name > span { display: block; color: var(--rank-muted); font-size: 10px; line-height: 1.5; }
.rank-level { position: relative; flex: 0 0 62px; display: grid; justify-items: center; gap: 8px; padding: 10px 4px; border: 1px solid #90ae6a; outline: 2px solid #0b1714; background: radial-gradient(ellipse at 50% 0, #184839, #0a1816 72%); }
.rank-diamond { width: 25px; height: 22px; }
.rank-level small { font-size: 7px; color: #c7d9b5; }
.rank-level strong { font-size: 24px; line-height: 1.25; color: #d4f78c; text-shadow: 2px 2px #000; }
.reward-chest { flex: 0 0 76px; min-height: 62px; display: grid; place-items: center; gap: 3px; padding: 7px; border: 1px solid #8b7336; outline: 2px solid #09120e; background: linear-gradient(#352d18, #17170f); }
.reward-chest span { font-size: 26px; }
.reward-chest small { font-size: 6px; color: #ffe58c; }
.level-transition { display: grid; grid-template-columns: 1fr 36px 1.35fr; align-items: stretch; gap: 8px; margin: 18px 0; }
.level-transition > div { display: grid; place-items: center; min-height: 76px; padding: 9px; border: 1px solid #425746; background: linear-gradient(#152a23, #091514); }
.level-transition > div.new-level { border-color: #c1a94c; background: radial-gradient(ellipse at 50% 0, #4e4825, #142218 72%); box-shadow: inset 0 0 0 2px #ffe88712; }
.level-transition small { font-size: 8px; color: var(--rank-muted); }
.level-transition strong { font-size: 25px; color: #c6d2bc; text-shadow: 2px 2px #000; }
.level-transition .new-level strong { font-size: 31px; color: #ffe887; }
.level-transition > .material-symbols-outlined { align-self: center; color: #efd269; font-size: 28px; text-shadow: 2px 2px #05100c; }
.rank-details { display: flex; align-items: stretch; gap: 8px; margin: 20px 0; }
.levelup-stats { margin-top: 0; }
.rank-stat { flex: 1; min-width: 0; padding: 9px; border: 1px solid #354d3d; border-top-color: #526a4e; background: linear-gradient(135deg, #16291ee8, #091715f5); }
.is-level-up .rank-stat { border-color: #55513b; }
.rank-stat > span { display: block; color: var(--rank-muted); font-size: 9px; line-height: 1.4; }
.rank-stat strong { display: block; margin-top: 7px; font-size: 9px; line-height: 1.6; color: #eef5e7; }
.is-level-up .rank-stat strong { color: #ffe58a; }
.rank-stat strong small { font-family: var(--font-body, sans-serif); font-size: 10px; }
.rank-progress-title { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; font-weight: 600; color: #c6dab7; font-variant-numeric: tabular-nums; }
.rank-progress { position: relative; height: 14px; margin-top: 8px; padding: 2px; border: 1px solid #697f52; background: #243424; box-shadow: inset 0 0 0 2px #080f0b, 1px 2px #050b08; }
.rank-progress::after { content: ''; position: absolute; inset: 2px; background: repeating-linear-gradient(90deg, transparent 0, transparent calc(5% - 2px), #101a0d calc(5% - 2px), #101a0d 5%); pointer-events: none; }
.rank-progress > span { display: block; height: 100%; width: 61.25%; background: linear-gradient(110deg, transparent 30%, #e5ffb33b 47%, transparent 64%), linear-gradient(#d9ff8f, #9ce454 35%, #4d9d31); box-shadow: inset 0 1px #efffcba6, inset 0 -1px #356522; }
.rank-footer { margin-top: 14px; font-size: 10px; line-height: 1.5; color: var(--rank-muted); }
.preview-note { color: var(--on-surface-variant); font-size: 12px; line-height: 1.65; margin: 16px 0; }
.preview-disabled { display: flex; align-items: center; gap: 8px; color: var(--warning); font-size: 12px; margin: 14px 0; }
.preview-disabled .material-symbols-outlined { font-size: 18px; }
.preview-commands { display: flex; flex-wrap: wrap; gap: 7px; }
.preview-commands code { padding: 5px 7px; border: 1px solid var(--outline-variant); border-radius: 7px; font-size: 10px; background: var(--surface-container); color: var(--on-surface-variant); }
@media(max-width: 520px) {
  .preview-panel { padding: 16px; }
  .preview-heading { flex-wrap: wrap; }
  .preview-label { font-size: 8px; }
  .rank-preview { padding: 16px 12px; }
  .rank-player, .levelup-player { gap: 10px; }
  .rank-avatar { flex-basis: 44px; height: 44px; }
  .rank-avatar span { font-size: 25px; }
  .rank-name strong { font-size: 18px; }
  .rank-name > span { display: none; }
  .rank-level { flex-basis: 52px; }
  .rank-level strong { font-size: 21px; }
  .reward-chest { flex-basis: 58px; min-height: 50px; }
  .reward-chest span { font-size: 21px; }
  .level-transition { grid-template-columns: 1fr 28px 1.2fr; }
  .level-transition strong { font-size: 20px; }
  .level-transition .new-level strong { font-size: 25px; }
  .rank-stat { padding: 8px 6px; }
  .rank-stat > span { font-size: 8px; }
  .rank-stat strong { font-size: 7px; }
}
</style>
