// Server IP & Smart Quick FAQ Responder: tự động trả lời IP Minecraft, tra cứu nhanh từng Mod cấm/cho phép,
// và hướng dẫn thông minh 10 chủ đề thường gặp trong các kênh chat cộng đồng iS7mc.net.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { foldText, matchesServerIpQuestion, readServerIpConfig } from '../../serverip/config.js';
import { buildDefaultModSeedList, MOD_CATEGORY_META, MOD_STATUS_META } from '../../services/modBlacklistService.js';
import { DEFAULT_WATCHDOG_CHANNEL_IDS } from './chatWatchdogHandler.js';
import logger from '../utils/logger.js';

const GUILD_ID = '1390328557040828569';
const MAX_COOLDOWN_ENTRIES = 500;
const channelCooldowns = new Map(); // key -> lần trả lời gần nhất (ms)
const QUICK_FAQ_TOPIC_COOLDOWN_SECONDS = 25;
const QUICK_FAQ_USER_COOLDOWN_SECONDS = 12;
const QUICK_FAQ_MAX_LENGTH = 180;
const QUICK_FAQ_AUTO_DELETE_MS = 45_000; // Tự thu hồi sau 45s để giữ kênh chat chung gọn gàng

// ─── Liên kết trực tiếp tới các kênh thực tế trên Discord iS7mc.net ─────────
const CHANNEL_LINKS = Object.freeze({
  ticket: `https://discord.com/channels/${GUILD_ID}/1390328557921898578`,
  donate: `https://discord.com/channels/${GUILD_ID}/1480597772158894121`,
  verify: `https://discord.com/channels/${GUILD_ID}/1479659302338957494`,
  modBlacklist: `https://discord.com/channels/${GUILD_ID}/1400717792621232188`,
  rmtRule: `https://discord.com/channels/${GUILD_ID}/1517561209883332751`,
  rules: `https://discord.com/channels/${GUILD_ID}/1390328557099679778`,
  report: `https://discord.com/channels/${GUILD_ID}/1415961285320769736`.replace('9736', '9536'),
  feedback: `https://discord.com/channels/${GUILD_ID}/1479499332419059784`,
  announce: `https://discord.com/channels/${GUILD_ID}/1390332656390115439`,
  event: `https://discord.com/channels/${GUILD_ID}/1390328557539950736`,
  voiceCreate: `https://discord.com/channels/${GUILD_ID}/1390342104013607034`,
});

// Từ đồng nghĩa tiếng Việt / lỗi chính tả phổ biến khi người chơi hỏi về Mod
const EXTRA_MOD_SYNONYMS = Object.freeze({
  litematica: ['litematika', 'litematic', 'schematica', 'schematic', 'xay nha tu dong', 'in nha'],
  "xaero's minimap": ['xearo', 'xareo', 'minimap', 'voxelmap', 'journeymap', 'ban do nho', 'mod ban do'],
  freecam: ['frecam', 'free cam', 'xuat hon', 'bay xem'],
  optifine: ['optfine', 'opti fine'],
  'auto click / macro': ['autoclick', 'autoclicker', 'auto clicker', 'click tu dong'],
  baritone: ['barritone', 'auto mine', 'tu dong dao', 'bot dao'],
  'x-ray (mod / resource pack)': ['xray', 'x ray', 'soi quang', 'nhin xuyen tuong', 'pack soi quang'],
  'fullbright / gamma': ['fullbright', 'full bright', 'sang trong hang', 'mod sang'],
  'invmove / gui walk': ['invwalk', 'invmove', 'gui move', 'di khi mo ruong'],
  autototem: ['auto totem', 'tu cam totem'],
  'elytra swap / chestplate swap': ['elytra swap', 'elytraswap', 'doi canh nhanh'],
});

// ─── Bộ chỉ mục Mod/Client trong RAM để tra cứu tức thời (< 1ms) ngay tại kênh chat ───
const MOD_LOOKUP_INDEX = (() => {
  const entries = buildDefaultModSeedList('global');
  const list = [];
  for (const item of entries) {
    const foldedName = foldText(item.name);
    const extra = EXTRA_MOD_SYNONYMS[foldedName] || [];
    const tokens = [
      foldedName,
      ...String(item.aliases || '').split(',').map((a) => foldText(a)),
      ...extra.map((a) => foldText(a)),
    ].filter((t) => t && t.length >= 3 && !['mod', 'client', 'fly', 'speed', 'timer', 'reach'].includes(t));
    list.push({
      item,
      tokens: [...new Set(tokens)].sort((a, b) => b.length - a.length),
    });
  }
  return list;
})();

const QUESTION_SIGNAL_RE = /\b(o dau|nhu nao|nhu the nao|ntn|lam sao|cach|sao|khong|ko|k|dc|duoc|bi|chua|loi|hoi|co cam|bi cam|bi ban|may ngay|khi nao|bao gio|xin|cho minh|cho em|giup|ad|admin|staff|mod|lenh|phien ban|version|pb)\b/i;
const MOD_QUESTION_SIGNAL_RE = /\b(co cam|bi cam|duoc dung|dc dung|duoc xai|dc xai|duoc phep|co bi ban|ban may ngay|co sao khong|co sao ko|dung duoc|xai duoc|sai duoc|mod|client|pack)\b/i;

// ─── Danh sách 10 chủ đề Quick FAQ Thông Minh cho iS7mc.net ──────────────────
const QUICK_FAQ_RULES = Object.freeze([
  {
    key: 'verify_account',
    title: '🔐 Hướng Dẫn Xác Thực & Mở Khóa Kênh',
    color: 0x57F287,
    exactPhrases: [
      'xac thuc o dau', 'cach xac thuc', 'lien ket tai khoan', 'lien ket discord',
      'sao khong thay kenh', 'sao ko thay kenh', 'verify o dau', 'cach verify',
      'khong chat duoc', 'mo khoa kenh',
    ],
    intentGroups: [
      ['xac thuc', 'lien ket', 'verify'],
      ['o dau', 'cach', 'lam sao', 'sao', 'khong', 'ko', 'kenh'],
    ],
    description: [
      'Để hiển thị **đầy đủ tất cả các kênh**, gỡ **cooldown chat** và mở khóa tích điểm **Level Chat**, bạn vui lòng:',
      '> **1.** Vào kênh <#1479659302338957494>',
      '> **2.** Nhấn nút **🔐 Xác Thực Tài Khoản** để liên kết tài khoản **Minecraft** tại sảnh chờ `[Lobby]` với **Discord** nhé!',
    ].join('\n'),
    buttons: [
      { label: '🔐 Tới Kênh Xác Thực', url: CHANNEL_LINKS.verify },
    ],
  },
  {
    key: 'donate_coin',
    title: '💰 Hướng Dẫn Nạp Thẻ & Chuyển Xu Vào Cụm',
    color: 0xFEE75C,
    exactPhrases: [
      'nap the o dau', 'cach nap the', 'cach nap xu', 'nap xu o dau', 'chuyen xu o dau',
      'cach chuyen xu', 'nap the chua vao', 'nap the bi loi', 'nap tien chua nhan',
      'chuyen xu chua nhan', 'chuyen xu bi delay', 'chuyen xu chua vao', 'mua rank o dau',
      'donate o dau', 'ung ho o dau', 'ho tro nap the', 'loi nap the',
    ],
    intentGroups: [
      ['nap the', 'nap xu', 'chuyen xu', 'donate', 'ung ho'],
      ['o dau', 'cach', 'lam sao', 'sao', 'chua', 'loi', 'delay', 'khong vao', 'ko vao'],
    ],
    description: [
      '• Xem hướng dẫn chi tiết cách nạp & chuyển xu vào cụm tại kênh <#1480597772158894121>.',
      '• **Lưu ý quan trọng:** Chuyển xu từ Lobby vào cụm có thể bị **delay 2–3 phút**.',
      '• Nếu quá **3 phút** vẫn chưa nhận được xu, bạn vui lòng **chụp ảnh lịch sử chuyển xu** và tạo Ticket tại <#1390328557921898578> để Staff kiểm tra ngay nhé!',
    ].join('\n'),
    buttons: [
      { label: '💰 Hướng Dẫn Nạp & Chuyển Xu', url: CHANNEL_LINKS.donate },
      { label: '🎫 Tạo Ticket Hỗ Trợ', url: CHANNEL_LINKS.ticket },
    ],
  },
  {
    key: 'mobile_pe',
    title: '📱 Hướng Dẫn Chơi Trên Điện Thoại (PojavLauncher)',
    color: 0x3498DB,
    exactPhrases: [
      'pe choi duoc khong', 'pe choi dc ko', 'pe vao duoc khong', 'bedrock choi duoc khong',
      'dien thoai choi duoc khong', 'dien thoai choi sao', 'mobile choi duoc khong',
      'port pe la gi', 'xin port pe', 'co ho tro pe khong', 'co pe khong', 'pojav choi duoc khong',
    ],
    intentGroups: [
      ['dien thoai', 'bedrock', 'mobile', 'pojav', 'pojavlauncher', 'android', 'ios'],
      ['choi', 'vao', 'port', 'ip', 'duoc khong', 'dc ko', 'ho tro', 'cach', 'sao'],
    ],
    description: [
      '• Hiện tại mùa này máy chủ **chưa hỗ trợ trực tiếp Bedrock/PE** để đảm bảo môi trường chống gian lận tốt nhất.',
      '• Nếu bạn dùng **Điện thoại**, vui lòng tải ứng dụng **PojavLauncher** (chạy phiên bản Java) và nhập địa chỉ IP **`is7mc.net`** để tham gia bình thường nhé!',
      '• Theo dõi thông báo cập nhật mới nhất tại <#1390332656390115439>.',
    ].join('\n'),
    buttons: [
      { label: '📣 Xem Thông Báo Máy Chủ', url: CHANNEL_LINKS.announce },
    ],
  },
  {
    key: 'mod_blacklist',
    title: '🛡️ Danh Sách Mod Cấm & Công Cụ Tra Cứu Mod',
    color: 0x5865F2,
    exactPhrases: [
      'mod nao bi cam', 'danh sach mod cam', 'xem mod cam o dau', 'mod nao duoc phep',
      'tra cuu mod cam', 'client nao bi cam', 'client nao duoc dung', 'quy dinh mod',
    ],
    intentGroups: [
      ['mod cam', 'danh sach mod', 'tra cuu mod', 'client cam'],
      ['o dau', 'xem', 'nao', 'quy dinh', 'hoi'],
    ],
    description: [
      'Bạn có thể kiểm tra toàn bộ **59 Client / Module / Mod** (Cấm, Có Điều Kiện, Cho Phép) tại bài viết <#1400717792621232188>.',
      '• Nhấn nút **🔎 Tra cứu Mod** dưới bài viết và nhập tên Mod để xem chi tiết lý do & điều kiện sử dụng!',
      '• **Lưu ý:** Litematica (cấm Printer/EasyPlace), Xaero\'s Minimap (bắt buộc tắt Radar/Cave Mode), Freecam (cấm dùng dò căn cứ/PvP).',
    ].join('\n'),
    buttons: [
      { label: '🔎 Mở Bảng Tra Cứu Mod Cấm', url: CHANNEL_LINKS.modBlacklist },
    ],
  },
  {
    key: 'minecraft_logs',
    title: '📄 Cách Lấy File Logs Minecraft Khi Bị Crash / Lỗi',
    color: 0x9B59B6,
    exactPhrases: [
      'lay file log o dau', 'cach mo file log', 'cach mo file logs', 'gui log o dau',
      'cach lay log minecraft', 'bi crash game', 'vang game lien tuc', 'bi vang game',
    ],
    intentGroups: [
      ['file log', 'file logs', 'crash game', 'vang game'],
      ['o dau', 'cach', 'lam sao', 'gui', 'bi', 'sua'],
    ],
    description: [
      'Để lấy file **Logs** gửi cho Staff kiểm tra nguyên nhân lỗi/văng game, bạn làm theo các bước sau:',
      '> **1.** Nhấn tổ hợp phím **`Win + R`** trên bàn phím',
      '> **2.** Nhập **`%appdata%`** rồi nhấn **Enter**',
      '> **3.** Mở thư mục **`.minecraft`** ➔ **`logs`**',
      '> **4.** Gửi **2–3 file logs gần nhất** vào trong kênh <#1390328557921898578> để Đội ngũ Kỹ thuật hỗ trợ nhé!',
    ].join('\n'),
    buttons: [
      { label: '🎫 Gửi Logs Qua Ticket', url: CHANNEL_LINKS.ticket },
    ],
  },
  {
    key: 'ticket_support',
    title: '🎫 Hướng Dẫn Tạo Ticket Hỗ Trợ & Khiếu Nại',
    color: 0x5865F2,
    exactPhrases: [
      'bi mat do', 'bi ket acc', 'quen mat khau', 'quen pass', 'tao ticket o dau',
      'cach tao ticket', 'lien he admin o dau', 'nho ad ho tro', 'bi hack giet',
      'refund do', 'hoan tra do', 'loi trong game',
    ],
    intentGroups: [
      ['mat do', 'ket acc', 'quen mat khau', 'quen pass', 'tao ticket', 'mo ticket'],
      ['o dau', 'cach', 'lam sao', 'bi', 'giup', 'ho tro', 'ad', 'staff'],
    ],
    description: [
      'Nếu bạn bị **mất vật phẩm, kẹt tài khoản, quên mật khẩu, bị kẻ gian dùng hack giết (có video bằng chứng)** hoặc cần hỗ trợ:',
      '> • Vui lòng vào kênh <#1390328557921898578> và chọn đúng **cụm máy chủ (SMP, Skyblock, SkyFree, Survival, Ủng Hộ)** ở menu bên dưới để tạo phòng hỗ trợ riêng với Staff nhé!',
    ].join('\n'),
    buttons: [
      { label: '🎫 Tạo Ticket Ngay', url: CHANNEL_LINKS.ticket },
    ],
  },
  {
    key: 'report_rule',
    title: '🚨 Tố Cáo Gian Lận (Hack/Scam) & Quy Định RMT',
    color: 0xED4245,
    exactPhrases: [
      'to cao hack o dau', 'to cao o dau', 'bao cao hack o dau', 'bao cao scam',
      'mua ban vnd co bi ban khong', 'giao dich tien that', 'luat server o dau',
      'noi quy o dau',
    ],
    intentGroups: [
      ['to cao', 'bao cao hack', 'luat server', 'noi quy'],
      ['o dau', 'cach', 'kenh nao', 'xem'],
    ],
    description: [
      '• **Tố cáo Hack / Lừa đảo:** Gửi kèm **hình ảnh hoặc video bằng chứng rõ nét** tại kênh <#1415961285320769536> hoặc mở Ticket tại <#1390328557921898578>.',
      '• **Nghiêm cấm RMT/VNĐ:** Mọi hành vi mua bán vật phẩm, tiền tệ hoặc tài khoản bằng tiền thật đều bị cấm tuyệt đối (xem chi tiết tại <#1517561209883332751>).',
      '• **Nội quy chung:** Xem tại <#1390328557099679778>.',
    ].join('\n'),
    buttons: [
      { label: '📛 Kênh Tố Cáo', url: CHANNEL_LINKS.report },
      { label: '📜 Xem Nội Quy', url: CHANNEL_LINKS.rules },
    ],
  },
  {
    key: 'voice_and_feedback',
    title: '🔊 Tạo Phòng Voice Riêng & Đóng Góp Ý Kiến',
    color: 0x1ABC9C,
    exactPhrases: [
      'tao voice o dau', 'cach tao phong voice', 'khoa phong voice', 'chinh phong voice',
      'gop y o dau', 'de xuat tinh nang', 'gop y cho server',
    ],
    intentGroups: [
      ['tao voice', 'phong voice', 'gop y', 'de xuat'],
      ['o dau', 'cach', 'lam sao', 'muon', 'kenh nao'],
    ],
    description: [
      '• **Tạo phòng Voice riêng:** Bấm vào kênh <#1390342104013607034> để hệ thống tự tạo phòng và tùy chỉnh khóa/giới hạn người tại <#1390342105720684614>.',
      '• **Đóng góp ý kiến / Đề xuất tính năng mới:** Đăng bài kèm tên cụm máy chủ tại diễn đàn <#1479499332419059784> nhé!',
    ].join('\n'),
    buttons: [
      { label: '📦 Diễn Đàn Góp Ý', url: CHANNEL_LINKS.feedback },
    ],
  },
  {
    key: 'level_and_events',
    title: '⭐ Level Chat, Giờ Vàng X2 EXP & Sự Kiện / Giftcode',
    color: 0xE67E22,
    exactPhrases: [
      'cach len level chat', 'xem level o dau', 'lenh xem level', 'gio vang x2',
      'nhan luot quay o dau', 'nhap code o dau', 'nhap giftcode o dau', 'cach nhap code',
      'cach nhap giftcode', 'code tan thu', 'xin code server', 'lay code o dau', 'giftcode o dau',
    ],
    intentGroups: [
      ['level chat', 'giftcode', 'code tan thu', 'gio vang', 'luot quay'],
      ['o dau', 'cach', 'lam sao', 'xem', 'xin', 'nhan', 'nhap', 'may gio'],
    ],
    description: [
      '• **Xem Cấp Độ & Bảng Xếp Hạng:** Gõ lệnh **`/level`** để xem thẻ cấp độ và tiến trình nhận thưởng lượt quay.',
      '• **Giờ Vàng X2 EXP:** Trò chuyện trong khung giờ **`20:00 – 22:00`** mỗi tối để được **nhân đôi (x2.0) EXP** và tham gia giải đố **ChatGames** (`+50 ~ +60 EXP`).',
      '• **Sự kiện & Giftcode:** Theo dõi các đợt phát quà, giải đấu và thông báo sự kiện mới nhất tại <#1390332656390115439> và <#1390328557539950736>!',
    ].join('\n'),
    buttons: [
      { label: '📣 Kênh Thông Báo', url: CHANNEL_LINKS.announce },
      { label: '🧊 Kênh Sự Kiện', url: CHANNEL_LINKS.event },
    ],
  },
  {
    key: 'version_fps_guide',
    title: '🎮 Phiên Bản Minecraft Khuyên Dùng & Tối Ưu FPS',
    color: 0x2ECC71,
    exactPhrases: [
      'sv choi phien ban may', 'server choi phien ban may', 'phien ban may', 'version may',
      'pb may', 'choi 1 20 hay 1 21', '1 20 hay 1 21', 'choi ban may', 'sv ban may',
      'mod tang fps', 'client nao muot',
    ],
    intentGroups: [
      ['phien ban', 'version', 'tang fps', 'tuong thich'],
      ['may', 'nao', 'tot nhat', 'muot', 'choi', 'vao'],
    ],
    description: [
      '• **Phiên bản khuyên dùng:** **`Minecraft Java 1.20.4 – 1.21.x`** (ổn định và đầy đủ tính năng nhất trên **`is7mc.net`**).',
      '• **Mod / Client hỗ trợ tăng FPS hợp lệ:** **Sodium, Lithium, Iris Shaders, EntityCulling, OptiFine, Feather Client, Lunar Client**.',
      '• **Điện thoại:** Dùng ứng dụng **PojavLauncher** và chọn phiên bản `1.20.4` hoặc `1.21.1`.',
    ].join('\n'),
    buttons: [
      { label: '🛡️ Xem Danh Sách Mod Hợp Lệ', url: CHANNEL_LINKS.modBlacklist },
    ],
  },
  {
    key: 'connection_lag_fix',
    title: '🌐 Khắc Phục Lỗi Không Vào Được Server / Lag / Ping Cao',
    color: 0xE67E22,
    exactPhrases: [
      'sao khong vao duoc sv', 'sao ko vao dc sv', 'khong vao duoc server', 'ko vao dc server',
      'ket noi that bai', 'connection reset', 'unknown host', 'io netty', 'sv lag ha',
      'ping cao qua', 'bi dis lien tuc', 'bi vang khoi sv',
    ],
    intentGroups: [
      ['khong vao duoc', 'ko vao dc', 'connection reset', 'unknown host', 'ping cao', 'bi dis'],
      ['sv', 'server', 'may chu', 'sao', 'loi', 'cach sua', 'khac phuc'],
    ],
    description: [
      'Nếu bạn gặp lỗi **Connection Reset / Unknown Host** hoặc **Ping cao**, hãy thử ngay 3 cách sau:',
      '> **1.** Kiểm tra đúng địa chỉ IP: **`is7mc.net`** rồi nhấn **Refresh (Làm mới)** danh sách máy chủ.',
      '> **2.** Đổi DNS mạng sang **`1.1.1.1` / `1.0.0.1`** (Cloudflare) hoặc **`8.8.8.8` / `8.8.4.4`** (Google).',
      '> **3.** Bật ứng dụng **Cloudflare WARP (1.1.1.1)** miễn phí nếu đường truyền nhà mạng bị nghẽn.',
      '• Kiểm tra lịch bảo trì định kỳ tại <#1390332656390115439>.',
    ].join('\n'),
    buttons: [
      { label: '📣 Xem Thông Báo Bảo Trì', url: CHANNEL_LINKS.announce },
      { label: '🎫 Tạo Ticket Báo Lỗi', url: CHANNEL_LINKS.ticket },
    ],
  },
  {
    key: 'skyblock_guide',
    title: '🏝️ Cẩm Nang Lệnh Cơ Bản Cụm Skyblock',
    color: 0x3498DB,
    exactPhrases: [
      'cach tao dao skyblock', 'lenh tao dao', 'lenh skyblock', 'moi ban vao dao',
      'cach moi ban vao dao', 'lenh coop skyblock', 'cach choi skyblock', 'nang cap dao skyblock',
      've dao kieu gi', 'lenh ve dao',
    ],
    intentGroups: [
      ['skyblock', 'tao dao', 'moi vao dao', 'nang cap dao'],
      ['lenh', 'cach', 'lam sao', 'sao', 'huong dan', 'choi'],
    ],
    description: [
      'Các lệnh thông dụng nhất tại cụm **Skyblock (`is7mc.net`)**:',
      '• **`/is`** hoặc **`/island`**: Mở bảng điều khiển đảo / tạo đảo mới / dịch chuyển về đảo.',
      '• **`/is invite <tên>`** & **`/is accept`**: Mời bạn bè vào ở chung đảo.',
      '• **`/is upgrade`**: Nâng cấp kích thước đảo, giới hạn thành viên & tỉ lệ quặng.',
      '• **`/ah`** (Chợ trời) · **`/shop`** (Cửa hàng) · **`/is top`** (Đua Top Đảo).',
      '• Thảo luận cùng cộng đồng Skyblock tại <#1493617706010935457>!',
    ].join('\n'),
    buttons: [
      { label: '🎫 Hỗ Trợ Cụm Skyblock', url: CHANNEL_LINKS.ticket },
    ],
  },
  {
    key: 'smp_survival_guide',
    title: '⚔️ Cẩm Nang Lệnh Cơ Bản Cụm SMP & Survival',
    color: 0x2ECC71,
    exactPhrases: [
      'cach set home', 'lenh sethome', 'lenh tpa', 'lenh rtp', 'cach random tp',
      'cach claim dat', 'lam sao bao ve nha', 'lenh co ban smp', 'lenh survival',
      'cach ve spawn', 'chợ đen ở đâu', 'cho troi o dau',
    ],
    intentGroups: [
      ['sethome', 'claim dat', 'bao ve nha', 'random tp', 'lenh smp', 'lenh survival'],
      ['cach', 'lam sao', 'lenh', 'o dau', 'huong dan'],
    ],
    description: [
      'Các lệnh thiết yếu trong cụm **SMP & Survival (`is7mc.net`)**:',
      '• **`/rtp`**: Dịch chuyển ngẫu nhiên ra vùng đất hoang để bắt đầu sinh tồn.',
      '• **`/sethome <tên>`** & **`/home <tên>`**: Lưu và dịch chuyển về nhà của bạn.',
      '• **`/tpa <tên>`** & **`/tpaccept`**: Xin dịch chuyển tới vị trí bạn bè.',
      '• **`/ah`** (Chợ đấu giá người chơi) · **`/shop`** (Cửa hàng vật phẩm) · **`/spawn`** (Về sảnh).',
    ].join('\n'),
    buttons: [
      { label: '🎫 Hỗ Trợ Cụm SMP / Survival', url: CHANNEL_LINKS.ticket },
    ],
  },
  {
    key: 'boxpvp_tutien_guide',
    title: '🔥 Hướng Dẫn Cụm BoxPvP & Tu Tiên',
    color: 0x9B59B6,
    exactPhrases: [
      'cach choi boxpvp', 'boxpvp choi sao', 'tu tien choi sao', 'cach dot pha',
      'lenh tu tien', 'nang cap do boxpvp', 'dao khoang san boxpvp',
    ],
    intentGroups: [
      ['boxpvp', 'tu tien', 'dot pha canh gioi'],
      ['cach choi', 'choi sao', 'huong dan', 'lenh', 'lam sao'],
    ],
    description: [
      '• **Cụm BoxPvP (<#1500489563477639208>):** Khai thác tài nguyên tại các khu mỏ, nén nguyên liệu và trao đổi với hệ thống **NPC Nâng Cấp** tại khu an toàn để rèn giáp/vũ khí cấp cao.',
      '• **Cụm Tu Tiên (<#1480113802761732187>):** Tích lũy linh khí, luyện đan và đột phá cảnh giới để mở khóa kỹ năng mới.',
      '• **Lưu ý PvP:** Nghiêm cấm sử dụng **AutoClick, Macro, Elytra Swap, AutoTotem** để đảm bảo công bằng!',
    ].join('\n'),
    buttons: [
      { label: '🛡️ Quy Định Mod PvP', url: CHANNEL_LINKS.modBlacklist },
    ],
  },
  {
    key: 'unban_appeal_guide',
    title: '⚖️ Hướng Dẫn Khiếu Nại / Kháng Cáo Khóa Tài Khoản (Ban / Mute)',
    color: 0xE74C3C,
    exactPhrases: [
      'bi ban oan', 'em bi ban oan', 'xin unban', 'khang cao ban', 'bi khoa acc',
      'tai sao em bi ban', 'bi anticheat ban', 'bi console ban', 'xin go ban',
    ],
    intentGroups: [
      ['ban oan', 'unban', 'go ban', 'khang cao', 'anticheat ban', 'console ban'],
      ['bi', 'xin', 'cach', 'lam sao', 'o dau', 'ad', 'admin'],
    ],
    description: [
      'Nếu bạn cho rằng tài khoản bị **AntiCheat / Console khóa nhầm** hoặc muốn gửi đơn kháng cáo:',
      '> **1.** Vào kênh <#1390328557921898578> để tạo Ticket hỗ trợ riêng.',
      '> **2.** Cung cấp đầy đủ: **Tên Ingame + Ảnh chụp màn hình thông báo Ban + File Logs (`.minecraft/logs`)** lúc vừa bị văng để Admin kiểm tra nhật ký hệ thống nhé!',
    ].join('\n'),
    buttons: [
      { label: '🎫 Tạo Ticket Kháng Cáo', url: CHANNEL_LINKS.ticket },
    ],
  },
]);

// Cấu hình từ API đã được chuẩn hóa; memo theo identity để không chuẩn hóa lại ở mỗi tin nhắn.
const configMemo = new WeakMap();
function configFrom(cfg) {
  const raw = cfg?.serverIpConfig;
  if (!raw || typeof raw !== 'object') return readServerIpConfig(raw);
  let config = configMemo.get(raw);
  if (!config) { config = readServerIpConfig(raw); configMemo.set(raw, config); }
  return config;
}

function onCooldown(key, seconds, now) {
  const last = channelCooldowns.get(key);
  if (last !== undefined && now - last < seconds * 1000) return true;
  channelCooldowns.delete(key);
  channelCooldowns.set(key, now);
  while (channelCooldowns.size > MAX_COOLDOWN_ENTRIES) channelCooldowns.delete(channelCooldowns.keys().next().value);
  return false;
}

function isOnCooldownOnly(key, seconds, now) {
  const last = channelCooldowns.get(key);
  return last !== undefined && now - last < seconds * 1000;
}

/** Chỉ dùng cho test. */
export function resetServerIpCooldowns() { channelCooldowns.clear(); }

/**
 * Kiểm tra xem người chơi có đang hỏi đích danh 1 hoặc nhiều Mod/Client cụ thể trong kênh chat hay không
 * (VD: "freecam có cấm không?", "litematica với xaero minimap dùng được ko ad", "sodium có được xài không")
 */
export function matchSpecificModQuestion(content) {
  const folded = foldText(content);
  if (!folded || folded.length > QUICK_FAQ_MAX_LENGTH) return null;
  if (!MOD_QUESTION_SIGNAL_RE.test(folded)) return null;

  const padded = ` ${folded} `;
  const matchedItems = [];
  const seenNames = new Set();

  for (const entry of MOD_LOOKUP_INDEX) {
    if (seenNames.has(entry.item.name)) continue;
    for (const token of entry.tokens) {
      if (padded.includes(` ${token} `)) {
        seenNames.add(entry.item.name);
        matchedItems.push(entry.item);
        break;
      }
    }
    if (matchedItems.length >= 3) break;
  }

  if (matchedItems.length === 0) return null;

  if (matchedItems.length === 1) {
    const item = matchedItems[0];
    const statusMeta = MOD_STATUS_META[item.status] || MOD_STATUS_META.BANNED;
    const catMeta = MOD_CATEGORY_META[item.category] || { label: 'Mod' };
    return {
      key: `mod_${foldText(item.name).replace(/\s+/g, '_')}`,
      title: `🔎 Tra Cứu Nhanh • ${statusMeta.badge} • ${item.name}`,
      color: statusMeta.accentColor,
      description: [
        `• **Phân loại:** ${catMeta.label}`,
        `• **Trạng thái trên iS7mc.net:** **${statusMeta.badge}**`,
        `• **Lý do / Điều kiện:** ${item.reason}`,
        `• **Xử lý vi phạm:** ${item.punishment}`,
        '',
        '*Xem đầy đủ 59 mục Mod/Client tại <#1400717792621232188>.*',
      ].join('\n'),
      buttons: [
        { label: '🛡️ Mở Bảng Tra Cứu Mod Cấm', url: CHANNEL_LINKS.modBlacklist },
      ],
    };
  }

  // Trường hợp người chơi hỏi gộp 2–3 Mod trong cùng 1 câu hỏi
  const firstMeta = MOD_STATUS_META[matchedItems[0].status] || MOD_STATUS_META.BANNED;
  const blocks = matchedItems.map((item) => {
    const statusMeta = MOD_STATUS_META[item.status] || MOD_STATUS_META.BANNED;
    return `**${item.name}** — **${statusMeta.badge}**\n> • *Quy định:* ${item.reason}\n> • *Chế tài:* ${item.punishment}`;
  });

  return {
    key: `mods_${matchedItems.map((i) => foldText(i.name).slice(0, 8)).join('_')}`,
    title: `🔎 Tra Cứu Nhanh ${matchedItems.length} Mod / Client`,
    color: firstMeta.accentColor,
    description: [
      ...blocks,
      '',
      '*Xem đầy đủ 59 mục Mod/Client tại <#1400717792621232188>.*',
    ].join('\n\n'),
    buttons: [
      { label: '🛡️ Mở Bảng Tra Cứu Mod Cấm', url: CHANNEL_LINKS.modBlacklist },
    ],
  };
}

/**
 * Khớp câu hỏi thường gặp theo 2 tầng:
 * 1) Tra cứu đích danh Mod/Client cụ thể
 * 2) Cụm từ chính xác (exactPhrases) hoặc Tổ hợp Ý định + Chủ đề (intentGroups)
 */
export function matchQuickFaqQuestion(content) {
  const folded = foldText(content);
  if (!folded || folded.length < 6 || folded.length > QUICK_FAQ_MAX_LENGTH) return null;

  // Tầng 1: Người chơi hỏi đích danh một Mod/Client (Freecam, Litematica, Xaero, OptiFine, Sodium, AutoClick...)
  const specificMod = matchSpecificModQuestion(content);
  if (specificMod) return specificMod;

  const padded = ` ${folded} `;
  const hasQuestionMark = String(content).includes('?');
  const hasQuestionSignal = hasQuestionMark || QUESTION_SIGNAL_RE.test(folded);

  // Tầng 2: Khớp cụm từ chính xác
  for (const rule of QUICK_FAQ_RULES) {
    if (rule.exactPhrases.some((kw) => padded.includes(` ${kw} `))) {
      return rule;
    }
  }

  // Tầng 3: Khớp theo tổ hợp Ý định câu hỏi + Từ khóa chủ đề
  if (hasQuestionSignal) {
    for (const rule of QUICK_FAQ_RULES) {
      if (!Array.isArray(rule.intentGroups) || rule.intentGroups.length < 2) continue;
      const [topicKeywords, questionKeywords] = rule.intentGroups;
      const matchedTopic = topicKeywords.some((kw) => padded.includes(` ${kw} `));
      const matchedQuestion = hasQuestionMark || questionKeywords.some((kw) => padded.includes(` ${kw} `));
      if (matchedTopic && matchedQuestion) {
        return rule;
      }
    }
  }

  return null;
}

function buildQuickFaqReplyPayload(rule) {
  if (!rule.title && rule.replyText) {
    return {
      content: rule.replyText,
      allowedMentions: { parse: [], repliedUser: false },
    };
  }

  const embed = new EmbedBuilder()
    .setColor(rule.color || 0x5865F2)
    .setTitle(rule.title)
    .setDescription(rule.description)
    .setFooter({ text: 'Trợ lý Hướng dẫn Tự động • iS7mc.net' });

  const components = [];
  if (Array.isArray(rule.buttons) && rule.buttons.length > 0) {
    const row = new ActionRowBuilder();
    for (const btn of rule.buttons.slice(0, 3)) {
      if (btn?.label && btn?.url) {
        row.addComponents(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel(btn.label)
            .setURL(btn.url)
        );
      }
    }
    if (row.components.length > 0) components.push(row);
  }

  return {
    embeds: [embed],
    components,
    allowedMentions: { parse: [], repliedUser: false },
  };
}

/**
 * @returns {Promise<boolean>} true nếu đã gửi câu trả lời.
 */
export async function handleServerIpMessage(message, cfg, { now = Date.now } = {}) {
  if (!message?.guild || message.author?.bot || message.webhookId || !message.content) return false;
  const config = configFrom(cfg);
  const currentNow = now();

  // 1. Trả lời IP & Phiên bản Server theo cấu hình
  if (config.enabled && config.replyText) {
    const allowedIpChannel = !config.channelIds.length || config.channelIds.includes(message.channelId);
    if (allowedIpChannel && matchesServerIpQuestion(message.content, config)) {
      if (onCooldown(message.channelId, config.cooldownSeconds, currentNow)) return false;
      try {
        // allowedMentions rỗng: nội dung do admin cấu hình không thể ping @everyone/role/người dùng.
        await message.reply({ content: config.replyText, allowedMentions: { parse: [], repliedUser: false } });
        logger.info(`Đã trả lời IP server trong #${message.channel?.name || message.channelId}`);
        return true;
      } catch (error) {
        logger.warn(`Không gửi được câu trả lời IP server: ${error.message}`);
        return false;
      }
    }
  }

  // 2. Smart Quick FAQ Auto-Responder cho các kênh chat cộng đồng
  if (DEFAULT_WATCHDOG_CHANNEL_IDS.includes(String(message.channelId))) {
    // Nếu serverIpConfig chưa được bật trong DB nhưng người chơi hỏi IP tại kênh chat cộng đồng -> trả lời IP mặc định is7mc.net
    if ((!config.enabled || !config.replyText) && matchesServerIpQuestion(message.content, config)) {
      const ipCooldownKey = `${message.channelId}:faq:default_ip`;
      if (onCooldown(ipCooldownKey, QUICK_FAQ_TOPIC_COOLDOWN_SECONDS, currentNow)) return false;
      try {
        const ipPayload = buildQuickFaqReplyPayload({
          title: '🌐 Địa Chỉ IP Máy Chủ • iS7mc.net',
          color: 0x57F287,
          description: [
            '• **IP Server (Java):** **`is7mc.net`**',
            '• **Các cụm máy chủ:** Skyblock • SkyFree • Survival • BoxPvP • SMP',
            '• **Điện thoại (Android/iOS):** Sử dụng **PojavLauncher** và nhập IP **`is7mc.net`**.',
            '• **Lưu ý:** Đừng quên liên kết tài khoản tại <#1479659302338957494> để mở khóa toàn bộ kênh Discord nhé!',
          ].join('\n'),
          buttons: [
            { label: '🔐 Xác Thực Tài Khoản', url: CHANNEL_LINKS.verify },
            { label: '🛡️ Xem Mod Cấm / Cho Phép', url: CHANNEL_LINKS.modBlacklist },
          ],
        });
        const sent = await message.reply(ipPayload);
        if (sent && typeof sent.delete === 'function') {
          setTimeout(() => sent.delete().catch(() => {}), QUICK_FAQ_AUTO_DELETE_MS).unref?.();
        }
        logger.info(`Đã trả lời IP mặc định trong #${message.channel?.name || message.channelId}`);
        return true;
      } catch (error) {
        logger.warn(`Không gửi được câu trả lời IP mặc định: ${error.message}`);
        return false;
      }
    }

    const faqRule = matchQuickFaqQuestion(message.content);
    if (faqRule) {
      const userCooldownKey = `user:${message.author.id}:faq`;
      const topicCooldownKey = `${message.channelId}:faq:${faqRule.key}`;
      if (
        isOnCooldownOnly(userCooldownKey, QUICK_FAQ_USER_COOLDOWN_SECONDS, currentNow)
        || isOnCooldownOnly(topicCooldownKey, QUICK_FAQ_TOPIC_COOLDOWN_SECONDS, currentNow)
      ) {
        return false;
      }
      onCooldown(userCooldownKey, QUICK_FAQ_USER_COOLDOWN_SECONDS, currentNow);
      onCooldown(topicCooldownKey, QUICK_FAQ_TOPIC_COOLDOWN_SECONDS, currentNow);

      try {
        const payload = buildQuickFaqReplyPayload(faqRule);
        const sent = await message.reply(payload);
        if (sent && typeof sent.delete === 'function') {
          setTimeout(() => sent.delete().catch(() => {}), QUICK_FAQ_AUTO_DELETE_MS).unref?.();
        }
        logger.info(`Đã trả lời Smart Quick FAQ (${faqRule.key}) trong #${message.channel?.name || message.channelId}`);
        return true;
      } catch (error) {
        logger.warn(`Không gửi được câu trả lời Quick FAQ: ${error.message}`);
        return false;
      }
    }
  }

  return false;
}
