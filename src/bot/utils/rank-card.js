import { Worker } from 'node:worker_threads';
import { RANK_TIERS, getRankTier } from '../../services/chatLevelTiers.js';

const MAX_AVATAR_BYTES = 512 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const numberFormat = new Intl.NumberFormat('vi-VN');

function text(value, limit = 32) {
  return [...String(value ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')].slice(0, limit).join('');
}

function fittedName(value, width, preferred, minimum = 20) {
  let label = text(value, 48);
  const original = label;
  const units = (input) => [...input].reduce((sum, char) =>
    sum + (/[MW@#%]/.test(char) ? 0.95 : /[\u2e80-\uffef]/.test(char) ? 1 : 0.62), 0);
  const size = Math.max(minimum, Math.min(preferred, Math.floor(width / Math.max(1, units(label)))));
  while (label.length && units(label + '…') * size > width) label = [...label].slice(0, -1).join('');
  if (label !== original) label += '…';
  return { label: escapeCardText(label), size };
}

function tierEmblem(x, y, color, scale = 1) {
  return `<g transform="translate(${x} ${y}) scale(${scale})" shape-rendering="crispEdges">
    <path d="M8 0H40V6H48V30H42V38H36V44H30V50H18V44H12V38H6V30H0V6H8Z" fill="#061614" stroke="${color}" stroke-width="2"/>
    <path d="M8 6H40V28H34V36H28V42H20V36H14V28H8Z" fill="${color}" opacity=".35"/>
    <path d="M18 9H30V15H36V25H30V31H18V25H12V15H18Z" fill="${color}"/>
    <path d="M18 9H28V15H20V21H12V15H18Z" fill="#fff9df" opacity=".85"/>
    <path d="M30 15H36V25H30V31H24V23H30Z" fill="#061614" opacity=".3"/>
    <path d="M14 38H34V41H14Z" fill="${color}" opacity=".7"/>
  </g>`;
}

export function escapeCardText(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

function positiveNumber(value, fallback = 0) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

export function cardProgress(profile = {}) {
  const level = positiveNumber(profile.level);
  const needed = Math.max(1, positiveNumber(profile.experienceForNextLevel, 100 + 25 * level));
  const experience = Math.min(needed, positiveNumber(profile.experience));
  return { level, needed, experience, total: positiveNumber(profile.totalExperience), ratio: experience / needed };
}

export function cardAccent(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#5865F2';
}

export function validateAvatarUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'cdn.discordapp.com' || url.port || url.username || url.password || url.hash) return null;
    if (!/^\/(?:avatars\/\d{15,22}\/[a-f0-9_]+|embed\/avatars\/\d+)\.png$/.test(url.pathname)) return null;
    // Do not forward arbitrary query parameters. The CDN resize bounds the input.
    url.search = '?size=256';
    return url.href;
  } catch { return null; }
}

export function validateAvatarPng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || buffer.length > MAX_AVATAR_BYTES || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  if (buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii', 12, 16) !== 'IHDR') return false;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return width > 0 && height > 0 && width <= 1024 && height <= 1024;
}

export async function fetchCardAvatar(value, { fetchImpl = fetch, timeoutMs = 2000 } = {}) {
  const url = validateAvatarUrl(value);
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader;
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'error' });
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim() !== 'image/png') return null;
    if (Number(response.headers.get('content-length')) > MAX_AVATAR_BYTES || !response.body) return null;
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > MAX_AVATAR_BYTES) return null;
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    return validateAvatarPng(buffer) ? buffer : null;
  } catch { return null; }
  finally {
    clearTimeout(timer);
    controller.abort();
    if (reader) await reader.cancel().catch(() => {});
  }
}

function grassBlock(x, y, size) {
  // Original, deterministic voxel artwork; no game textures or external assets.
  return `<g transform="translate(${x} ${y}) scale(${size / 32})">
    <path d="M0 0 32-16 64 0 32 16Z" fill="#709e48"/>
    <path d="M0 0 32 16V48L0 32Z" fill="#584934"/>
    <path d="M32 16 64 0V32L32 48Z" fill="#3b3529"/>
    <path d="M0 0 32 16V26L24 22V16L16 12V20L8 16V10L0 6Z" fill="#4e7939"/>
    <path d="M32 16 64 0V9L56 13V20L48 24V18L40 22V30L32 34Z" fill="#365d32"/>
    <path d="M8-1 24-9 32-5 16 3ZM34-7 42-11 54-5 46-1Z" fill="#91b75f"/>
    <path d="M8 21 16 25V31L8 27ZM22 32 28 35V41L22 38Z" fill="#796448"/>
    <path d="M40 33 48 29V35L40 39ZM54 20 60 17V23L54 26Z" fill="#564d38"/>
  </g>`;
}

function rewardChest(x, y, scale = 1) {
  return `<g transform="translate(${x} ${y}) scale(${scale})" shape-rendering="crispEdges">
    <ellipse cx="36" cy="64" rx="34" ry="5" fill="#040a08" opacity=".55"/>
    <path d="M0 18H72V62H0Z" fill="#3a2210"/>
    <path d="M4 22H68V58H4Z" fill="#6b401b"/>
    <path d="M8 26H64V54H8Z" fill="#9c632b"/>
    <path d="M8 26H64V32H8Z" fill="#bd7d3c" opacity=".55"/>
    <path d="M0 8H72V26H0Z" fill="#321d0e"/>
    <path d="M4 12H68V24H4Z" fill="#c7873b"/>
    <path d="M8 14H30V18H8ZM42 14H64V18H42Z" fill="#f7c86c" opacity=".82"/>
    <path d="M0 24H72V28H0Z" fill="#1b1109"/>
    <path d="M8 28H14V54H8ZM58 28H64V54H58Z" fill="#5e3818"/>
    <path d="M28 18H44V42H28Z" fill="#17120c"/>
    <path d="M30 20H42V38H30Z" fill="#f5d061"/>
    <path d="M32 22H40V26H32Z" fill="#fff6bd"/>
    <path d="M34 27H38V35H34Z" fill="#6e4b16"/>
    <path d="M4 54H68V58H4Z" fill="#2a180c"/>
  </g>`;
}

export function normalizeLevelUpMeta(profile = {}, value = {}) {
  const { level } = cardProgress(profile);
  const requestedLevels = positiveNumber(value.levelsGained ?? value.crossedLevelsCount, 1);
  const levelsGained = Math.max(1, requestedLevels);
  const previousLevel = Math.min(level, positiveNumber(value.previousLevel, Math.max(0, level - levelsGained)));
  return {
    previousLevel,
    newLevel: level,
    levelsGained: Math.max(1, level - previousLevel || levelsGained),
    experienceGained: positiveNumber(value.experienceGained),
    rewardSpins: positiveNumber(value.rewardSpins),
    happyHour: Boolean(value.happyHour),
    streakBonus: positiveNumber(value.streakBonus),
    qualityBonus: positiveNumber(value.qualityBonus),
  };
}

function renderCardPillsSvg(x, y, items = []) {
  let cursorX = x;
  const parts = [];
  for (const item of items.slice(0, 3)) {
    const label = text(item?.label || '', 26);
    if (!label) continue;
    const width = Math.max(82, Math.min(198, Math.round(label.length * 7.2 + 22)));
    const bg = cardAccent(item.bg || '#15342b');
    const border = cardAccent(item.border || '#79d697');
    const color = cardAccent(item.color || '#e9fbd8');
    parts.push(
      `<rect x="${cursorX}" y="${y}" width="${width}" height="22" rx="6" fill="${bg}" stroke="${border}" stroke-width="1.2" opacity=".95"/>`
      + `<text x="${cursorX + width / 2}" y="${y + 15}" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">${escapeCardText(label)}</text>`,
    );
    cursorX += width + 8;
    if (cursorX > 720) break;
  }
  return parts.join('');
}

export function levelUpCardSvg({ username, guildName, profile, accentColor, avatar = null, levelUpMeta = {} } = {}) {
  const { level, needed, experience, total, ratio } = cardProgress(profile);
  const meta = normalizeLevelUpMeta(profile, levelUpMeta);
  const accent = cardAccent(accentColor);
  const nameFit = fittedName(username || 'Thành viên', 436, 31);
  const name = nameFit.label;
  const guildFit = fittedName(guildName || 'Tên server', 600, 16, 13);
  const guild = guildFit.label;
  const initial = escapeCardText(text(username || '?', 1).toUpperCase());
  const levelText = numberFormat.format(level);
  const previousText = numberFormat.format(meta.previousLevel);
  const xpTags = [
    ...(meta.happyHour ? ['Giờ Vàng'] : []),
    ...(meta.qualityBonus > 0 ? [`+${meta.qualityBonus} Chất lượng`] : []),
    ...(meta.streakBonus > 0 ? [`+${meta.streakBonus} Streak`] : []),
  ];
  const xpText = xpTags.length
    ? `+${numberFormat.format(meta.experienceGained)} XP (${xpTags.join(' · ')})`
    : `+${numberFormat.format(meta.experienceGained)} XP`;
  const tier = getRankTier(level);
  const rewardText = meta.rewardSpins > 0 ? `+${numberFormat.format(meta.rewardSpins)} lượt quay` : tier.name;
  const levelsText = meta.levelsGained > 1 ? `+${numberFormat.format(meta.levelsGained)} cấp` : 'Hành trình mới';
  const rewardHint = meta.rewardSpins > 0 ? 'Sẵn sàng trong Minecraft khi đồng bộ' : 'Cùng xây dựng cộng đồng';
  const tierUp = getRankTier(meta.previousLevel).key !== tier.key;
  const tierColor = cardAccent(tier.color);
  const frameColor = tierUp ? tierColor : '#d9c068';
  const tierName = escapeCardText(text(tier.name, 16));
  const tierUpper = escapeCardText(text(tier.name, 16).toUpperCase());
  const congrats = tierUp ? `Thăng hạng ${tierName}! Chúc mừng bạn.` : 'Cột mốc mới đã được mở khóa.';
  const milestoneLabel = tierUp ? 'THĂNG HẠNG' : 'CỘT MỐC';
  const milestoneValue = tierUp ? tierName : levelsText;
  const milestoneColor = tierUp ? tierColor : '#f5dc78';
  const avatarMarkup = validateAvatarPng(avatar)
    ? `<image x="54" y="96" width="128" height="128" preserveAspectRatio="xMidYMid slice" clip-path="url(#level-avatar)" href="data:image/png;base64,${avatar.toString('base64')}"/>`
    : `<rect x="54" y="96" width="128" height="128" fill="#172e2b"/><path d="M54 96H182V124H154V152H126V180H98V208H54Z" fill="${accent}" opacity=".28"/><text x="120" y="182" text-anchor="middle" font-size="64" font-weight="700" fill="#07100d">${initial}</text><text x="118" y="178" text-anchor="middle" font-size="64" font-weight="700" fill="#f5f7df">${initial}</text>`;
  const sparkles = [[704,96,4],[742,130,2],[922,98,3],[942,155,2],[706,204,2],[938,225,3],[650,62,2],[598,84,3]]
    .map(([x,y,size]) => `<path d="M${x-size} ${y-size*3}h${size*2}v${size*2}h${size*2}v${size*2}h-${size*2}v${size*2}h-${size*2}v-${size*2}h-${size*2}v-${size*2}h${size*2}Z" fill="#f6da73"/>`).join('');
  const progressWidth = Math.max(0, Math.min(900, 900 * ratio));
  const capX = Math.max(50, Math.min(946, 50 + progressWidth - 3));
  const quarterTicks = [0.25, 0.5, 0.75]
    .map((point) => `<path d="M${50 + 900 * point} 377V393" stroke="#08110e" stroke-width="2" opacity=".6"/>`).join('');
  const totalLabel = `${numberFormat.format(total)} XP`;
  const percent = Math.floor(ratio * 100);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="420" viewBox="0 0 1000 420">
  <defs>
    <linearGradient id="level-bg" x2="1" y2=".58"><stop stop-color="#091519"/><stop offset=".5" stop-color="#0f2821"/><stop offset="1" stop-color="#2c351e"/></linearGradient>
    <radialGradient id="level-aura" gradientUnits="userSpaceOnUse" cx="818" cy="180" r="350"><stop stop-color="#f6d365" stop-opacity=".26"/><stop offset=".52" stop-color="#56d8a0" stop-opacity=".12"/><stop offset="1" stop-color="#56d8a0" stop-opacity="0"/></radialGradient>
    <radialGradient id="level-chest-glow" gradientUnits="userSpaceOnUse" cx="819" cy="160" r="110"><stop stop-color="#ffe580" stop-opacity=".32"/><stop offset="1" stop-color="#ffe580" stop-opacity="0"/></radialGradient>
    <radialGradient id="level-new-glow" gradientUnits="userSpaceOnUse" cx="551" cy="218" r="115"><stop stop-color="#ffe885" stop-opacity=".22"/><stop offset="1" stop-color="#ffe885" stop-opacity="0"/></radialGradient>
    <linearGradient id="level-gold" x2="0" y2="1"><stop stop-color="#fff4b0"/><stop offset=".45" stop-color="#ecc552"/><stop offset="1" stop-color="#9e6b1c"/></linearGradient>
    <linearGradient id="level-panel" x2="0" y2="1"><stop stop-color="#18352c"/><stop offset="1" stop-color="#091614"/></linearGradient>
    <linearGradient id="level-vault" x2="0" y2="1"><stop stop-color="#193326"/><stop offset=".55" stop-color="#10221a"/><stop offset="1" stop-color="#091411"/></linearGradient>
    <linearGradient id="level-xp" x2="0" y2="1"><stop stop-color="#e8ffa3"/><stop offset=".45" stop-color="#91dc4c"/><stop offset="1" stop-color="#4b992e"/></linearGradient>
    <pattern id="level-stone" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M0 0H24V12H48V24H12V48H0Z" fill="#d6e5cb" opacity=".024"/></pattern>
    <pattern id="level-slots" width="45" height="16" patternUnits="userSpaceOnUse" x="50" y="377"><rect width="3" height="16" fill="#102019" opacity=".72"/></pattern>
    <clipPath id="level-card"><path d="M16 6H984V16H994V404H984V414H16V404H6V16H16Z"/></clipPath>
    <clipPath id="level-avatar"><rect x="54" y="96" width="128" height="128"/></clipPath>
    <clipPath id="level-name"><rect x="216" y="116" width="440" height="46"/></clipPath>
    <clipPath id="level-guild"><rect x="54" y="28" width="600" height="30"/></clipPath>
    <clipPath id="level-progress"><rect x="50" y="377" width="${progressWidth}" height="16"/></clipPath>
  </defs>
  <path d="M12 0H988V12H1000V408H988V420H12V408H0V12H12Z" fill="#060d0f"/>
  <g clip-path="url(#level-card)">
    <rect width="1000" height="420" fill="url(#level-bg)"/>
    <rect width="1000" height="420" fill="url(#level-aura)"/>
    <rect width="1000" height="420" fill="url(#level-stone)"/>
    <path d="M620 236H656V200H692V164H728V200H764V164H800V128H836V164H872V128H908V164H944V122H1000V420H620Z" fill="#3d4d2b" opacity=".24"/>
    <path d="M664 286H700V254H740V278H780V242H820V268H860V232H900V256H944V226H1000V420H664Z" fill="#132820" opacity=".88"/>
    <g shape-rendering="crispEdges" opacity=".92">${sparkles}</g>
    ${grassBlock(656, 314, 22)}${grassBlock(944, 312, 26)}
    <path d="M16 8H984V12H16ZM8 16H12V404H8Z" fill="#687a6a"/>
    <path d="M984 16H992V404H984ZM16 404H984V412H16Z" fill="#081412"/>
    <rect x="24" y="24" width="4" height="372" fill="url(#level-gold)" opacity=".75"/>
    <path d="M18 50V18H50M950 18H982V50M18 370V402H50M950 402H982V370" fill="none" stroke="${frameColor}" stroke-width="3" opacity=".82"/>
  </g>
  <g font-family="Noto Sans" fill="#f4f6e8">
    <path d="M38 24H660V54H38V50H34V28H38Z" fill="#16382d" opacity=".9"/>
    <path d="M38 25H210" stroke="#78a688" stroke-opacity=".55"/>
    <path d="M38 32H48V37H38ZM38 40H48V45H38Z" fill="#0a1917" stroke="#8cb994"/><path d="M40 34H42V36H40ZM40 42H42V44H40Z" fill="${accent}"/>
    <text x="54" y="45" font-size="${guildFit.size}" font-weight="700" fill="#e5f4dc" clip-path="url(#level-guild)">${guild}</text>
    <path d="M826 24H962V52H826Z" fill="#132920" stroke="#6d6435" opacity=".9"/>
    <text x="894" y="43" text-anchor="middle" font-family="Press Start 2P" font-size="10" fill="#f3df8b">LEVEL CHAT</text>

    <path d="M44 80H190V86H198V238H190V244H44V238H38V86H44Z" fill="#020c0c" opacity=".7"/>
    <path d="M48 84H188V90H194V234H188V240H48V234H42V90H48Z" fill="#060e0e"/>
    <path d="M48 90H188V230H48Z" fill="#52635a"/>
    <path d="M48 90H188V96H54V224H48Z" fill="#a5b89b"/><path d="M182 96H188V230H48V224H182Z" fill="#26362f"/>
    ${avatarMarkup}
    <rect x="55" y="97" width="126" height="126" fill="none" stroke="#fff3b8" stroke-opacity=".22"/>
    <path d="M46 108V88H66M170 88H190V108M46 216V234H66M170 234H190V216" fill="none" stroke="#ecd97e" stroke-width="3"/>
    <rect x="48" y="230" width="140" height="4" fill="url(#level-gold)"/>
    <path d="M58 220H178V244H58Z" fill="#091714" stroke="${tierColor}" stroke-width="1.5"/>
    <text x="118" y="236" text-anchor="middle" font-size="10" font-weight="700" letter-spacing="1" fill="${tierColor}">BẬC ${tierUpper}</text>

    <path d="M46 266H194V344H46Z" fill="#050e0d" opacity=".6"/>
    <path d="M44 262H192V340H44Z" fill="url(#level-panel)" stroke="#4a634d"/>
    <rect x="44" y="262" width="148" height="3" fill="url(#level-gold)" opacity=".85"/>
    <text x="118" y="288" text-anchor="middle" font-size="10" font-weight="700" letter-spacing="1" fill="#98ad93">TỔNG TÍCH LŨY</text>
    <text x="118" y="320" text-anchor="middle" font-size="${Math.min(19, Math.floor(136 / (totalLabel.length * .62)))}" font-weight="700" fill="#f3f9e6">${totalLabel}</text>

    <text x="220" y="92" font-family="Press Start 2P" font-size="28" fill="#07100d">LEVEL UP!</text>
    <text x="216" y="88" font-family="Press Start 2P" font-size="28" fill="url(#level-gold)">LEVEL UP!</text>
    <text x="216" y="111" font-size="13" font-weight="700" fill="#d4e2c3">✦ ${congrats}</text>
    <text x="218" y="152" font-size="${nameFit.size}" font-weight="700" fill="#07100d" clip-path="url(#level-name)">${name}</text>
    <text x="216" y="148" font-size="${nameFit.size}" font-weight="700" fill="#ffffff" clip-path="url(#level-name)">${name}</text>
    <rect x="216" y="156" width="56" height="3" fill="url(#level-gold)"/>

    <path d="M218 174H368V274H218Z" fill="#050d0c" opacity=".72"/><path d="M216 170H366V270H216Z" fill="url(#level-panel)" stroke="#506a50"/>
    <path d="M220 184V174H232M350 174H362V184" fill="none" stroke="#89a686" opacity=".65"/>
    <text x="291" y="194" text-anchor="middle" font-size="10" font-weight="700" letter-spacing="1" fill="#99ad93">CẤP TRƯỚC</text>
    <text x="293" y="248" text-anchor="middle" font-family="Press Start 2P" font-size="${Math.min(32, Math.floor(116 / previousText.length))}" fill="#06100d">${previousText}</text>
    <text x="291" y="244" text-anchor="middle" font-family="Press Start 2P" font-size="${Math.min(32, Math.floor(116 / previousText.length))}" fill="#c4d3ba">${previousText}</text>

    <path d="M382 212H410V198L438 222L410 246V232H382Z" fill="#08120e" opacity=".75"/>
    <path d="M380 208H408V194L436 218L408 242V228H380Z" fill="url(#level-gold)"/>

    <path d="M454 168H662V278H454Z" fill="#050d0c" opacity=".78"/>
    <path d="M450 164H658V274H450Z" fill="#162c20" stroke="#ebd069" stroke-width="2"/>
    <rect x="452" y="166" width="204" height="106" fill="url(#level-new-glow)"/>
    <path d="M456 170H652V175H461V268H456Z" fill="#fff0a6" opacity=".28"/>
    <path d="M456 182V170H468M640 170H652V182M456 256V268H468M640 268H652V256" fill="none" stroke="#ffe885" stroke-width="2"/>
    <text x="554" y="189" text-anchor="middle" font-size="11" font-weight="700" letter-spacing="1.2" fill="#f2df96">CẤP MỚI</text>
    <text x="557" y="249" text-anchor="middle" font-family="Press Start 2P" font-size="${Math.min(44, Math.floor(174 / levelText.length))}" fill="#070d0b">${levelText}</text>
    <text x="554" y="245" text-anchor="middle" font-family="Press Start 2P" font-size="${Math.min(44, Math.floor(174 / levelText.length))}" fill="#fff3a8">${levelText}</text>
    <text x="554" y="265" text-anchor="middle" font-size="10" font-weight="700" fill="#cde0bc">${levelsText}</text>

    <path d="M218 292H432V344H218ZM448 292H662V344H448Z" fill="#050e0d" opacity=".6"/>
    <path d="M216 288H430V340H216ZM446 288H660V340H446Z" fill="url(#level-panel)" stroke="#4c644d"/>
    <rect x="216" y="288" width="4" height="52" fill="#8ee04a"/>
    <rect x="446" y="288" width="4" height="52" fill="${milestoneColor}"/>
    <text x="234" y="307" font-size="10" font-weight="700" letter-spacing="1" fill="#9cb096">XP VỪA NHẬN</text>
    <text x="234" y="330" font-size="${Math.min(19, Math.floor(180 / (xpText.length * .62)))}" font-weight="700" fill="#e3ffbe">${xpText}</text>
    <text x="464" y="307" font-size="10" font-weight="700" letter-spacing="1" fill="#9cb096">${milestoneLabel}</text>
    <text x="464" y="330" font-size="17" font-weight="700" fill="${milestoneColor}">${milestoneValue}</text>

    <path d="M686 84H960V344H686Z" fill="#050e0c" opacity=".76"/>
    <path d="M682 80H956V340H682Z" fill="url(#level-vault)" stroke="#cba94a" stroke-width="2"/>
    <rect x="684" y="82" width="270" height="256" fill="url(#level-chest-glow)"/>
    <path d="M688 86H950V92H694V334H688Z" fill="#f7df78" opacity=".18"/>
    <path d="M690 104V88H706M932 88H948V104M690 316V332H706M932 332H948V316" fill="none" stroke="#f0d36e" stroke-width="2"/>
    ${meta.rewardSpins > 0 ? rewardChest(780, 108, 1.08) : tierEmblem(788, 108, tierColor, 1.32)}
    <path d="M718 206H756M882 206H920" stroke="#8c7a3b" stroke-width="1.5" opacity=".8"/>
    <text x="819" y="210" text-anchor="middle" font-size="11" font-weight="700" letter-spacing="1.4" fill="#ecd583">${meta.rewardSpins > 0 ? 'PHẦN THƯỞNG' : 'DANH HIỆU'}</text>
    <path d="M706 222H932V268H706Z" fill="#081410" stroke="#857033" stroke-width="1.5"/>
    <text x="819" y="253" text-anchor="middle" font-size="${Math.min(23, Math.floor(206 / (rewardText.length * .62)))}" font-weight="700" fill="#fff2a6">${rewardText}</text>
    <text x="819" y="294" text-anchor="middle" font-size="11" font-weight="700" fill="#c7d8be">${rewardHint}</text>
    <text x="819" y="320" text-anchor="middle" font-size="11" font-weight="700" fill="${tierColor}">Danh hiệu: ${tierName}</text>

    <text x="44" y="363" font-size="12" font-weight="700" fill="#c6d9b8">Tiến độ level ${numberFormat.format(level + 1)}</text>
    <text x="956" y="363" text-anchor="end" font-size="12" font-weight="700" fill="#ebf2d5">${numberFormat.format(experience)} / ${numberFormat.format(needed)} XP · ${percent}%</text>
    <rect x="44" y="371" width="912" height="28" fill="#050d0d"/><path d="M46 373H954V375H48V397H46Z" fill="#4c5335"/>
    <rect x="50" y="377" width="900" height="16" fill="#253124"/>
    <g clip-path="url(#level-progress)"><rect x="50" y="377" width="900" height="16" fill="url(#level-xp)"/><path d="M50 377H950V380H50Z" fill="#f4ffd1" opacity=".58"/><path d="M50 390H950V393H50Z" fill="#316d28" opacity=".52"/></g>
    <rect x="50" y="377" width="900" height="16" fill="url(#level-slots)"/>
    ${quarterTicks}
    ${ratio > 0.01 ? `<rect x="${capX}" y="375" width="4" height="20" fill="#f4ffd1" opacity=".88"/>` : ''}
  </g>
</svg>`;
}

const MEDALS = Object.freeze({
  1: { color: '#f2c94c', edge: '#8a6a12' },
  2: { color: '#d5dbe3', edge: '#6c7686' },
  3: { color: '#d68a4a', edge: '#7a4720' },
});

/** Huy chương pixel cho top 1-3; trả về chuỗi rỗng với các hạng còn lại. */
function rankMedal(x, y, place) {
  const medal = MEDALS[place];
  if (!medal) return '';
  return `<g transform="translate(${x} ${y})" shape-rendering="crispEdges">
    <path d="M6 0H22V6H28V22H22V28H6V22H0V6H6Z" fill="${medal.edge}"/>
    <path d="M8 3H20V8H25V20H20V25H8V20H3V8H8Z" fill="${medal.color}"/>
    <path d="M8 3H18V6H8Z" fill="#ffffff" opacity=".45"/>
    <text x="14" y="19" text-anchor="middle" font-family="Press Start 2P" font-size="10" fill="${medal.edge}">${place}</text>
  </g>`;
}

/** Gợi ý khoảng cách tới bậc danh hiệu kế tiếp (hoặc thông báo đã đạt bậc cao nhất). */
export function nextTierHint(level) {
  const tier = getRankTier(level);
  const next = RANK_TIERS[RANK_TIERS.indexOf(tier) + 1];
  if (!next) return 'Bạn đang ở bậc danh hiệu cao nhất';
  return `Còn ${numberFormat.format(Math.max(1, next.minLevel - positiveNumber(level)))} cấp nữa để đạt ${next.name}`;
}

function statValueSize(value) {
  const length = String(value).length;
  const preferred = length <= 8 ? 20 : length <= 10 ? 17 : length <= 12 ? 14 : 12;
  return Math.min(preferred, Math.floor(128 / (Math.max(1, length) * .62)));
}

function statPanel(x, { label, value, color = '#eef5e7', medal = 0 }) {
  return `<path d="M${x + 2} 200H${x + 162}V258H${x + 2}Z" fill="#050e0e" opacity=".6"/>
    <path d="M${x} 196H${x + 160}V254H${x}Z" fill="url(#panel)" stroke="#425e48"/>
    <path d="M${x + 2} 210V198H${x + 26}" fill="none" stroke="#8ca97b" opacity=".6"/>
    <text x="${x + 16}" y="215" font-size="10" font-weight="700" letter-spacing="1" fill="#94ab91">${label}</text>
    <text x="${x + 16}" y="242" font-size="${statValueSize(value)}" font-weight="700" fill="${color}">${escapeCardText(value)}</text>
    ${rankMedal(x + 122, 206, medal)}`;
}

export function rankCardSvg({ username, guildName, profile, accentColor, position, levelUp = false, avatar = null, levelUpMeta = {}, stats = null } = {}) {
  if (levelUp) return levelUpCardSvg({ username, guildName, profile, accentColor, avatar, levelUpMeta });
  const { level, needed, experience, total, ratio } = cardProgress(profile);
  const accent = cardAccent(accentColor);
  const tier = getRankTier(level);
  const tierColor = cardAccent(tier.color);
  const tierName = escapeCardText(text(tier.name, 16).toUpperCase());
  const nameFit = fittedName(username || 'Thành viên', 524, 37);
  const name = nameFit.label;
  const guildFit = fittedName(guildName || 'Tên server', 600, 16, 13);
  const guild = guildFit.label;
  const initial = escapeCardText(text(username || '?', 1).toUpperCase());
  const levelText = String(level);
  const levelSize = Math.min(48, Math.floor(124 / levelText.length));
  const rank = positiveNumber(position);
  const percent = Math.floor(ratio * 100);
  const fillWidth = 900 * ratio;
  const capX = Math.max(50, Math.min(946, 50 + fillWidth - 3));
  const subtitle = escapeCardText(`Danh hiệu ${text(tier.name, 16)} · ${nextTierHint(level)}`);
  const cardPills = [];
  if (positiveNumber(stats?.streakDays) > 0) {
    cardPills.push({ label: `Streak ${numberFormat.format(stats.streakDays)} ngay`, bg: '#2b1e10', border: '#f59e0b', color: '#fde68a' });
  }
  if (positiveNumber(stats?.weeklyXp) > 0) {
    cardPills.push({ label: `Tuan +${numberFormat.format(stats.weeklyXp)} XP`, bg: '#122c30', border: '#38bdf8', color: '#bae6fd' });
  }
  if (stats?.happyHour) {
    cardPills.push({ label: `Gio Vang x${Number(stats.happyMultiplier || 2)}`, bg: '#2e1f0d', border: '#facc15', color: '#fef08a' });
  }
  const pillSvg = cardPills.length ? renderCardPillsSvg(280, 166, cardPills) : '';
  const statEntries = [
    { label: 'TỔNG TÍCH LŨY', value: `${numberFormat.format(total)} XP` },
    { label: 'THỨ HẠNG', value: rank ? `#${numberFormat.format(rank)}` : '—', color: MEDALS[rank]?.color || '#d3edb0', medal: rank },
    { label: 'CÒN LẠI', value: `${numberFormat.format(needed - experience)} XP`, color: '#cfe9a8' },
  ];
  const statPanels = statEntries.map((stat, index) => statPanel(216 + index * 170, stat)).join('\n    ');
  // Keep particles deterministic and outside the name/stat regions.
  const sparkles = [[756, 84, 3], [778, 144, 2], [962, 166, 3], [768, 204, 2], [920, 54, 2]]
    .map(([x, y, size]) => `<path d="M${x - size} ${y - size * 3}h${size * 2}v${size * 2}h${size * 2}v${size * 2}h-${size * 2}v${size * 2}h-${size * 2}v-${size * 2}h-${size * 2}v-${size * 2}h${size * 2}Z" fill="${tierColor}"/>`).join('');
  const stars = [[692, 36], [738, 72], [914, 34], [958, 84], [772, 42], [678, 94], [954, 160]]
    .map(([x, y], index) => `<rect x="${x}" y="${y}" width="${index % 2 ? 3 : 4}" height="${index % 2 ? 3 : 4}" fill="#c6e6b6" opacity=".45"/>`).join('');
  const quarterTicks = [0.25, 0.5, 0.75]
    .map((point) => `<path d="M${50 + 900 * point} 307V323" stroke="#08110e" stroke-width="2" opacity=".6"/>`).join('');
  const avatarMarkup = validateAvatarPng(avatar)
    ? `<image x="54" y="106" width="128" height="128" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatar)" href="data:image/png;base64,${avatar.toString('base64')}"/>`
    : `<rect x="54" y="106" width="128" height="128" fill="#172e2b"/><path d="M54 106H182V134H154V162H126V190H98V218H54Z" fill="${accent}" opacity=".24"/>
      <text x="120" y="192" text-anchor="middle" font-size="64" font-weight="700" fill="#060f0c">${initial}</text>
      <text x="118" y="188" text-anchor="middle" font-size="64" font-weight="700" fill="#f1f8df">${initial}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="360" viewBox="0 0 1000 360">
  <defs>
    <linearGradient id="bg" x2="1" y2=".5"><stop stop-color="#101b20"/><stop offset=".6" stop-color="#102622"/><stop offset="1" stop-color="#244335"/></linearGradient>
    <radialGradient id="aura" gradientUnits="userSpaceOnUse" cx="868" cy="142" r="300"><stop stop-color="${tierColor}" stop-opacity=".24"/><stop offset="1" stop-color="${tierColor}" stop-opacity="0"/></radialGradient>
    <linearGradient id="badge" x2=".6" y2="1"><stop stop-color="#254b40"/><stop offset=".5" stop-color="#102b26"/><stop offset="1" stop-color="#081713"/></linearGradient>
    <linearGradient id="panel" x2="0" y2="1"><stop stop-color="#162a26"/><stop offset="1" stop-color="#0a1617"/></linearGradient>
    <linearGradient id="server-plate"><stop stop-color="#193c30" stop-opacity=".9"/><stop offset="1" stop-color="#193c30" stop-opacity="0"/></linearGradient>
    <linearGradient id="xp" x2="0" y2="1"><stop stop-color="#c6fa6b"/><stop offset=".45" stop-color="#86d444"/><stop offset="1" stop-color="#4d9d31"/></linearGradient>
    <pattern id="stone" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M0 0H24V12H48V24H12V48H0Z" fill="#a4c0aa" opacity=".025"/></pattern>
    <pattern id="xp-slots" width="45" height="16" patternUnits="userSpaceOnUse" x="50" y="307"><rect width="3" height="16" fill="#102019" opacity=".7"/></pattern>
    <clipPath id="card"><path d="M16 6H984V16H994V344H984V354H16V344H6V16H16Z"/></clipPath>
    <clipPath id="avatar"><rect x="54" y="106" width="128" height="128"/></clipPath>
    <clipPath id="profile-name"><rect x="216" y="124" width="524" height="52"/></clipPath>
    <clipPath id="guild-name"><rect x="54" y="28" width="620" height="30"/></clipPath>
    <clipPath id="xp-fill"><rect x="50" y="307" width="${fillWidth}" height="16"/></clipPath>
  </defs>
  <path d="M12 0H988V12H1000V348H988V360H12V348H0V12H12Z" fill="#070e10"/>
  <g clip-path="url(#card)">
    <rect width="1000" height="360" fill="url(#bg)"/>
    <rect width="1000" height="360" fill="url(#aura)"/>
    <rect width="1000" height="360" fill="url(#stone)"/>
    <path d="M630 168H662V144H694V120H726V144H758V168H806V144H854V120H902V144H950V120H1000V360H630Z" fill="#244333" opacity=".42"/>
    <path d="M670 216H710V184H750V208H790V184H830V160H870V192H910V176H950V200H1000V360H670Z" fill="#122c25"/>
    <path d="M942 90H958V106H974V122H982V150H918V122H926V106H942ZM946 150H954V196H946Z" fill="#39704a" opacity=".48"/>
    ${stars}
    <g opacity=".4" shape-rendering="crispEdges">${sparkles}</g>
    ${grassBlock(730, 222, 27)}${grassBlock(920, 211, 36)}${grassBlock(872, 234, 24)}
    <path d="M16 8H984V12H16ZM8 16H12V344H8Z" fill="#526c5e"/>
    <path d="M984 16H992V344H984ZM16 344H984V352H16Z" fill="#091514"/>
    <rect x="24" y="24" width="4" height="312" fill="${accent}" opacity=".4"/>
    <path d="M18 50V18H50M950 18H982V50M18 310V342H50M950 342H982V310" fill="none" stroke="#90b39a" stroke-width="3" opacity=".7"/>
    <path d="M24 40V24H40M960 24H976V40M24 320V336H40M960 336H976V320" fill="none" stroke="${tierColor}" stroke-width="2" opacity=".8"/>
  </g>
  <g font-family="Noto Sans" fill="#eef5e7">
    <path d="M38 24H674V54H38V50H34V28H38Z" fill="url(#server-plate)"/>
    <path d="M38 25H192M35 29V49" fill="none" stroke="#6c987b" stroke-opacity=".6"/>
    <path d="M38 32H48V37H38ZM38 40H48V45H38Z" fill="#0a1917" stroke="#8cb994"/>
    <path d="M40 34H42V36H40ZM40 42H42V44H40Z" fill="${accent}"/>
    <text x="54" y="45" font-size="${guildFit.size}" font-weight="700" fill="#e0efd9" clip-path="url(#guild-name)">${guild}</text>
    <text x="958" y="43" text-anchor="end" font-family="Press Start 2P" font-size="10" fill="#a7c4a1">LEVEL CHAT</text>
    <path d="M44 62H192" stroke="#759a80" opacity=".3"/>
    <path d="M44 62H76" stroke="${accent}" stroke-width="2"/>
    <path d="M44 92H190V98H198V244H190V250H44V244H38V98H44Z" fill="#020c0c" opacity=".6"/>
    <path d="M48 94H188V100H194V240H188V246H48V240H42V100H48Z" fill="#060e0e"/>
    <path d="M48 100H188V240H48Z" fill="#52635a"/>
    <path d="M48 100H188V106H54V234H48Z" fill="#8c9e87"/>
    <path d="M182 106H188V240H48V234H182Z" fill="#26362f"/>
    ${avatarMarkup}
    <rect x="55" y="107" width="126" height="126" fill="none" stroke="#d8f1cf" stroke-opacity=".16"/>
    <path d="M46 118V98H66M170 98H190V118M46 226V244H66M170 244H190V226" fill="none" stroke="#b9ceac" stroke-width="3"/>
    <rect x="48" y="240" width="140" height="4" fill="${tierColor}"/>
    <text x="218" y="86" font-size="24" font-weight="700" letter-spacing="1" fill="#060e0e">HỒ SƠ CỘNG ĐỒNG</text>
    <text x="216" y="82" font-size="24" font-weight="700" letter-spacing="1" fill="#d8edc7">HỒ SƠ CỘNG ĐỒNG</text>
    <text x="216" y="110" font-size="14" fill="#b2c5ae">${subtitle}</text>
    <text x="218" y="165" font-size="${nameFit.size}" font-weight="700" fill="#060e0e" clip-path="url(#profile-name)">${name}</text>
    <text x="216" y="161" font-size="${nameFit.size}" font-weight="700" clip-path="url(#profile-name)">${name}</text>
    <rect x="216" y="176" width="44" height="3" fill="${accent}"/>
    ${pillSvg}
    ${statPanels}
    <path d="M796 238H940V246H948V258H788V246H796Z" fill="#061512"/>
    <path d="M796 242H940V248H932V252H804V248H796Z" fill="#48624b"/>
    <path d="M806 248H930V252H806Z" fill="${tierColor}" opacity=".45"/>
    <path d="M798 62H938V70H948V236H940V244H798V236H788V70H798Z" fill="#030f10" stroke="#4c7560"/>
    <path d="M802 68H934V76H942V232H934V240H802V232H794V76H802Z" fill="url(#badge)" stroke="${tierColor}" stroke-width="2"/>
    <path d="M806 72H930V76H938V228H934V80H802V228H798V80H806Z" fill="${tierColor}" opacity=".24"/>
    <path d="M804 90V78H820M916 78H932V90M804 218V230H820M916 230H932V218" fill="none" stroke="${tierColor}" stroke-width="2"/>
    <path d="M844 88H892V96H900V120H892V128H844V120H836V96H844Z" fill="#43d9bc" opacity=".09"/>
    ${tierEmblem(846, 82, tierColor, .92)}
    <text x="868" y="149" text-anchor="middle" font-family="Press Start 2P" font-size="10" fill="#afc2a6">LEVEL</text>
    <text x="871" y="211" text-anchor="middle" font-family="Press Start 2P" font-size="${levelSize}" fill="#020b09">${levelText}</text>
    <text x="868" y="207" text-anchor="middle" font-family="Press Start 2P" font-size="${levelSize}" fill="#dbf3c2">${levelText}</text>
    <text x="868" y="228" text-anchor="middle" font-size="11" font-weight="700" letter-spacing="1.5" fill="${tierColor}">${tierName}</text>
    <text x="44" y="286" font-size="13" font-weight="700" fill="#b7cba8">Tiến độ cấp ${numberFormat.format(level + 1)}</text>
    <text x="956" y="286" text-anchor="end" font-size="13" font-weight="700" fill="#dbedc5">${numberFormat.format(experience)} / ${numberFormat.format(needed)} XP · ${percent}%</text>
    <rect x="44" y="301" width="912" height="28" fill="#050d0d"/>
    <path d="M46 303H954V305H48V327H46Z" fill="#40513b"/>
    <rect x="50" y="307" width="900" height="16" fill="#253126"/>
    <g clip-path="url(#xp-fill)"><rect x="50" y="307" width="900" height="16" fill="url(#xp)"/><path d="M50 307H950V310H50Z" fill="#ecffc6" opacity=".55"/><path d="M50 320H950V323H50Z" fill="#2c6e24" opacity=".5"/></g>
    <rect x="50" y="307" width="900" height="16" fill="url(#xp-slots)"/>
    ${quarterTicks}
    ${ratio > 0.01 ? `<rect x="${capX}" y="305" width="4" height="20" fill="#f4ffd1" opacity=".85"/>` : ''}
  </g>
</svg>`;
}

export function createCachedAvatarLoader({ loadAvatar = fetchCardAvatar, ttlMs = 5 * 60_000, maxEntries = 24 } = {}) {
  const cache = new Map();
  const safeTtl = Math.max(1_000, Math.min(30 * 60_000, Number(ttlMs) || 5 * 60_000));
  const safeMax = Math.max(1, Math.min(100, Number(maxEntries) || 24));

  return async (value) => {
    const key = validateAvatarUrl(value);
    if (!key) return null;
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) {
      // LRU touch; the same in-flight Promise is shared across burst requests.
      cache.delete(key);
      cache.set(key, cached);
      return cached.promise;
    }
    if (cached) cache.delete(key);

    const promise = Promise.resolve().then(() => loadAvatar(key))
      .then((buffer) => validateAvatarPng(buffer) ? buffer : null).catch(() => null);
    const entry = { promise, expiresAt: now + safeTtl };
    cache.set(key, entry);
    while (cache.size > safeMax) cache.delete(cache.keys().next().value);

    const result = await promise.catch(() => null);
    if (!result && cache.get(key) === entry) cache.delete(key);
    return result;
  };
}

const cachedCardAvatar = createCachedAvatarLoader();

export function renderCardWorker(svg, { timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./rank-card-worker.js', import.meta.url), {
      workerData: { svg },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 48 },
    });
    let settled = false;
    const finish = async (error, png) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Capacity is released only after the worker has actually stopped.
      await worker.terminate().catch(() => {});
      if (error) reject(error); else resolve(Buffer.from(png));
    };
    const timer = setTimeout(() => finish(new Error('Rank card render timeout')), timeoutMs);
    worker.once('message', (result) => finish(result.error ? new Error(result.error) : null, result.png));
    worker.once('error', (error) => finish(error));
    worker.once('exit', () => { if (!settled) finish(new Error('Rank card worker exited')); });
  });
}

function cardRenderKey(options) {
  const profile = options.profile || {};
  const stats = options.stats || {};
  return JSON.stringify([
    options.username, options.guildName, options.accentColor, options.position ?? null, options.avatarUrl ?? null,
    profile.level, profile.experience, profile.experienceForNextLevel, profile.totalExperience,
    stats.streakDays ?? 0, stats.weeklyXp ?? 0, Boolean(stats.happyHour), stats.happyMultiplier ?? null,
  ]);
}

export function createRankCardRenderer({
  render = renderCardWorker, loadAvatar = cachedCardAvatar, maxConcurrent = 2,
  cacheTtlMs = 60_000, cacheEntries = 32, now = Date.now,
} = {}) {
  let active = 0;
  const cache = new Map(); // key -> { png, expiresAt } (LRU)
  const inflight = new Map(); // key -> Promise<Buffer|null>, gộp các yêu cầu giống hệt nhau

  async function draw(options) {
    if (active >= maxConcurrent) return null;
    active += 1;
    try {
      const avatar = await loadAvatar(options.avatarUrl);
      return await render(rankCardSvg({ ...options, avatar }));
    } catch { return null; }
    finally { active -= 1; }
  }

  return async (options) => {
    // Level-up card là duy nhất cho từng sự kiện: không cache/gộp.
    if (options.levelUp || cacheTtlMs <= 0) return draw(options);

    const key = cardRenderKey(options);
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.png;
    }
    if (hit) cache.delete(key);
    if (inflight.has(key)) return inflight.get(key);

    const pending = draw(options).then((png) => {
      if (png) {
        cache.set(key, { png, expiresAt: now() + cacheTtlMs });
        while (cache.size > cacheEntries) cache.delete(cache.keys().next().value);
      }
      return png;
    }).finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  };
}

export const renderRankCard = createRankCardRenderer();
