import { renderCardWorker, validateAvatarPng } from '../bot/utils/rank-card.js';
import { resolveAiProviderRuntime } from './aiProvider.js';
import { resilientJsonRequest } from './aiRuntime.js';

const seasons = [
  ['#B8FBFF', 'winter at dawn on a frost-covered mountain pass, with silver pines and pale blue mist'],
  ['#FFBDD6', 'early spring in a peach orchard, with pink blossoms over mossy terraces and soft dawn fog'],
  ['#D4FF96', 'spring in a highland valley, with fresh green rice terraces and white plum blossoms'],
  ['#ACDCFF', 'late spring after a shower, with young fern-covered slopes, blue pools and one gentle waterfall'],
  ['#FFE285', 'early summer over a golden meadow, with tall grasses, sunflowers and clear amber sunlight'],
  ['#68FFE4', 'summer at a turquoise cove, with sunlit shore rocks, green cliffs and clear shallow water'],
  ['#FFC689', 'midsummer beside a lush winding river at sunset, with orange light reflecting off the water'],
  ['#D0BCFF', 'late summer in a green mountain valley after a storm, with humid lilac dusk and low clouds'],
  ['#FFDA88', 'early autumn over harvest-gold rice terraces, with one lantern on a footbridge at blue hour'],
  ['#FFAB7F', 'mid-autumn at the edge of a copper-leaf woodland, with a curved path and cool evening mist'],
  ['#FBD68C', 'late autumn by a still lake, with amber birches, scattered fallen leaves and soft low sunlight'],
  ['#B2F8E5', 'winter at blue hour beside a frozen alpine lake, snow-laden spruce ridges and one amber-lit cabin'],
];

function artworkPrompt(scene) {
  return `Wide 3:2 seasonal landscape for a Minecraft community event. Scene: ${scene}.
Show the season through terrain, trees, weather and natural light. Use a clear foreground, a readable landscape in the middle distance, and soft atmospheric depth. Keep decorations sparse and the left 45% in quiet, low-contrast shade for poster text.
Hero: an original golden voxel pufferfish with a rounded block silhouette, cream belly, short spikes, blue fins and lively dark eyes. Show it whole, facing inward at x=74%, y=51% and around 37% of the canvas width. Let the landscape frame it with room at the edges.
Hand-crafted voxel geometry and tactile textures with restrained cinematic lighting. Edge-to-edge art. No letters, numerals, logos, watermarks, borders, UI or symbols.`;
}

async function requestArt(provider, prompt, config) {
  const runtime = await resolveAiProviderRuntime(config, { provider, purpose: 'image' });
  if (!runtime) throw new Error('chưa có API key');
  const mini = provider === 'minimax';
  const url = mini ? 'https://api.minimax.io/v1/image_generation' : 'https://openrouter.ai/api/v1/images';
  const body = mini
    ? { model: 'image-01', prompt, aspect_ratio: '3:2', response_format: 'base64', n: 1 }
    : { model: 'openai/gpt-image-2.6-flare', prompt, aspect_ratio: '3:2', output_format: 'png', quality: 'medium' };
  // Retrying a timed-out generation can charge twice. Move to the next provider instead.
  const { payload } = await resilientJsonRequest(url, {
    method: 'POST', headers: runtime.headers, body: JSON.stringify(body),
  }, { service: `promotion-poster-${provider}`, retries: 0, timeoutMs: 120000 });
  if (mini && payload?.base_resp?.status_code) throw new Error(`mã ${Number(payload.base_resp.status_code)}`);
  const base64 = mini ? payload?.data?.image_base64?.[0] : payload?.data?.[0]?.b64_json;
  if (typeof base64 !== 'string' || base64.length > 16 * 1024 * 1024) throw new Error('dữ liệu ảnh không hợp lệ');
  return Buffer.from(base64, 'base64');
}

function imageDataUri(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 12 * 1024 * 1024) throw new Error('Ảnh nền không hợp lệ');
  const isPng = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && bytes.subarray(-8, -4).toString() === 'IEND';
  const isJpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff' && bytes.subarray(-2).toString('hex') === 'ffd9';
  if (!isPng && !isJpeg) throw new Error('nhà cung cấp trả về ảnh lỗi');
  return `data:image/${isPng ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`;
}

export async function generatePromotionPoster(month, logoBuffer, config = {}) {
  validateInputs(month, logoBuffer);
  const prompt = artworkPrompt(seasons[month - 1][1]);
  const errors = [];
  let artwork;
  for (const provider of ['minimax', 'openrouter']) {
    try {
      const bytes = await requestArt(provider, prompt, config);
      artwork = imageDataUri(bytes);
      break;
    } catch (error) {
      errors.push(`${provider}: ${error.message}`);
    }
  }
  if (!artwork) throw new Error(`Không tạo được poster (${errors.join(', ')})`);
  return renderPoster(month, logoBuffer, artwork);
}

function validateInputs(month, logoBuffer) {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError('Tháng phải từ 1 đến 12');
  if (!validateAvatarPng(logoBuffer)) throw new Error('Logo IS7MC phải là ảnh PNG hợp lệ');
}

export async function composePromotionPoster(month, logoBuffer, artBuffer) {
  validateInputs(month, logoBuffer);
  return renderPoster(month, logoBuffer, imageDataUri(artBuffer));
}

function renderPoster(month, logoBuffer, artwork) {
  const [accent] = seasons[month - 1];
  const date = `${month}/${month}`;
  // Typeset exact Vietnamese copy and composite the original logo after generation.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="800" viewBox="0 0 1200 800">
    <defs>
      <linearGradient id="shade"><stop stop-color="#09121C" stop-opacity=".95"/><stop offset=".38" stop-color="#09121C" stop-opacity=".80"/><stop offset=".69" stop-color="#09121C" stop-opacity=".05"/><stop offset="1" stop-color="#09121C" stop-opacity="0"/></linearGradient>
      <g id="headline" font-family="Press Start 2P">
        <text x="60" y="410" font-size="56">UNG<tspan x="249">HO</tspan></text>
        <!-- The pixel font lacks Ủ and Ộ. Draw their hook, circumflex and dot on its 7px grid. -->
        <path d="M81 328h14v7h7v7h-7v7H81v-7h7v-7h-7z M319 342h7v-7h14v7h7v7h-14v-7h-7v7h-7z M326 410h7v7h-7z"/>
      </g>
      <text id="offer" x="55" y="550" font-family="Press Start 2P" font-size="96">+100%</text>
    </defs>
    <rect width="1200" height="800" fill="#15202C"/>
    <image width="1200" height="800" preserveAspectRatio="xMidYMid slice" xlink:href="${artwork}"/>
    <rect width="1200" height="800" fill="url(#shade)"/>
    <image x="53" y="42" width="110" height="110" preserveAspectRatio="xMidYMid meet" xlink:href="data:image/png;base64,${logoBuffer.toString('base64')}"/>
    <g font-family="Noto Sans" font-weight="700">
      <text x="180" y="111" font-size="36" letter-spacing="2" fill="#FFFFFF">IS7MC</text>
      <rect x="62" y="225" width="58" height="7" fill="${accent}"/>
      <text x="60" y="292" font-size="50" fill="${accent}">${date}</text>
      <g aria-label="ỦNG HỘ" font-weight="400">
        <use xlink:href="#headline" transform="translate(5 6)" fill="#111B2C"/>
        <use xlink:href="#headline" fill="#FFFFFF"/>
      </g>
      <g font-weight="400">
        <use xlink:href="#offer" transform="translate(6 8)" stroke="#10252D" stroke-width="4" fill="#10252D"/>
        <use xlink:href="#offer" fill="${accent}"/>
      </g>
      <rect x="62" y="670" width="4" height="49" fill="${accent}"/>
      <text x="85" y="708" font-size="33" fill="#FFFFFF">IP: is7mc.net</text>
    </g>
  </svg>`;
  return renderCardWorker(svg, { timeoutMs: 15000 });
}
