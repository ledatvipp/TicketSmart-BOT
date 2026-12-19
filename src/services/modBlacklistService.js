import { prisma } from '../lib/db.js';
import { sendChannelMessage, editChannelMessage } from '../lib/discord.js';

export const IS_COMPONENTS_V2 = 1 << 15; // 32768
export const EPHEMERAL_FLAG = 1 << 6;    // 64

export const MOD_CATEGORIES = ['HACK_CLIENT', 'HACK_MODULE', 'MOD'];
export const MOD_STATUSES = ['BANNED', 'CONDITIONAL', 'ALLOWED'];

export const MOD_CATEGORY_META = Object.freeze({
  HACK_CLIENT: { label: 'Client', groupTitle: 'Hack clients' },
  HACK_MODULE: { label: 'Module hack', groupTitle: 'Module hack' },
  MOD: { label: 'Mod', groupTitle: 'Mods' },
});

export const MOD_STATUS_META = Object.freeze({
  BANNED: {
    badge: '⛔ CẤM',
    icon: '⛔',
    shortLabel: 'CẤM',
    accentColor: 0xED4245,
  },
  CONDITIONAL: {
    badge: '⚠️ CÓ ĐIỀU KIỆN',
    icon: '⚠️',
    shortLabel: 'CÓ ĐIỀU KIỆN',
    accentColor: 0xF59E0B,
  },
  ALLOWED: {
    badge: '✅ CHO PHÉP',
    icon: '✅',
    shortLabel: 'CHO PHÉP',
    accentColor: 0x22C55E,
  },
});

export const DEFAULT_PANEL_CONFIG = Object.freeze({
  brandTitle: '🛡️ IS7MC.NET • MOD BLACKLIST',
  headerSubtitle: 'DANH SÁCH MOD / CLIENT',
  policyBanSummary: 'Ban 1–3 ngày tùy trường hợp và bằng chứng.',
  policyNote: 'Không tự động ban; nếu tên mod chưa có, hỏi Staff.',
  footerBrand: 'IS7MC.NET',
  accentColor: 0x5865F2,
  rulesContent: [
    '1. **Nghiêm cấm tuyệt đối Hack Client & Module Cheat:** Mọi hành vi sử dụng Client hack (Meteor, LiquidBounce, Wurst, Vape, Doomsday, ThunderHack,...) hoặc Module/Mod gian lận (KillAura, HitBox, Reach, AutoClicker, X-Ray, ClickCrystals, Walksy/Marlow Optimizer, AutoTotem, Baritone, Tweakeroo,...) đều bị xử lý khóa tài khoản.',
    '2. **Quy định về Mod Có Điều Kiện:**',
    '   • **Litematica:** Chỉ được phép bật Hologram xem bản vẽ xây dựng thủ công. Nghiêm cấm bật EasyPlace / Printer tự động đặt block.',
    '   • **Xaero\'s Minimap:** Chỉ dùng bản Fair-Play (tắt Entity Radar tìm người chơi/chest tracker và tắt Cave Mode nhìn xuyên lòng đất).',
    '   • **Freecam:** Chỉ dùng chụp ảnh công trình cá nhân; nghiêm cấm dùng để phá/tấn công xuyên block, dò căn cứ, hầm ngục hoặc lấy tầm nhìn PvP.',
    '   • **Inventory Tweaks:** Chỉ dùng sắp xếp kho đồ cá nhân ngoài giao tranh; cấm Auto-Armor / SwitchTotems / InventoryMove / ItemScroller trong PvP.',
    '3. **Quy trình Kiểm tra (SS) & Xử lý tại iS7mc.net:**',
    '   • **Kiểm tra máy (Screenshare - SS):** Khi Police/Staff kiểm tra máy phát hiện có **Macro hoặc phần mềm hỗ trợ thứ 3** (dù đang không bật sử dụng) vẫn sẽ bị xử lý ban theo quy định.',
    '   • **Từ chối SS / Tự ý thoát game:** Trường hợp nghi vấn hack mà từ chối SS hoặc tự ý out game không phản hồi sẽ bị khóa tài khoản có thời hạn.',
    '   • **Hỗ trợ Refund vật phẩm:** Nếu bạn bị người chơi dùng hack giết và **có video bằng chứng rõ ràng**, hãy mở Ticket để được Admin hỗ trợ hoàn trả (refund) đồ.',
    '   • **Lưu ý:** Staff có toàn quyền xử lý nếu phát hiện Client/Mod có tính năng tương tự hack/cheat dù chưa liệt kê cụ thể trong danh sách.',
  ].join('\n'),
});

const HACK_CLIENTS_SEED = [
  ['3arthh4ck', 'earthhack, 3arthhack'],
  ['Aristois', 'aristois client'],
  ['Astolfo Client', 'astolfo'],
  ['Augustus Client', 'augustus'],
  ['Azura Client', 'azura'],
  ['BleachHack', 'bleach hack, bleach'],
  ['doomsday', 'doomsday client, doomday'],
  ['Drip Lite', 'drip, drip client'],
  ['Entropy Client', 'entropy'],
  ['FDPClient', 'fdp, fdp client'],
  ['Flux Client', 'flux'],
  ['Future Client', 'future'],
  ['Huzuni', 'huzuni client'],
  ['Impact Client', 'impact'],
  ['Inertia Client', 'inertia'],
  ['KAMI Blue', 'kami, kamiblue'],
  ['Konas Client', 'konas'],
  ['LiquidBounce', 'liquid, liquid bounce, lb'],
  ['Meteor Client', 'meteor, meteorclient, catlean, jigsaw, seedcrackerx'],
  ['Nodus Client', 'nodus'],
  ['Novoline', 'novoline client'],
  ['Phobos', 'phobos client'],
  ['Prestige Client', 'prestige'],
  ['Raven B+', 'raven bplus, raven b, raven'],
  ['Raven XD', 'ravenxd, raven xd'],
  ['Rise Client', 'rise'],
  ['RusherHack', 'rusher, rusher hack'],
  ['Seppuku', 'seppuku client'],
  ['Sigma Client', 'sigma, sigma jello'],
  ['Slinky Client', 'slinky'],
  ['Tenacity Client', 'tenacity'],
  ['ThunderHack', 'thunder, thunder hack'],
  ['Vape Client', 'vape, vape v4, vape lite'],
  ['Wolfram', 'wolfram client'],
  ['Wurst Client', 'wurst, wurstclient'],
];

const HACK_MODULES_SEED = [
  ['AimAssist', 'aim assist, aimbot, smooth aim, optimal aim', 'Module tự động ghim/hỗ trợ ngắm mục tiêu trái phép trong PvP; không cho phép sử dụng trên server.'],
  ['AutoClicker', 'auto click, autoclick, macro click, macro, macrok', 'Công cụ/module tự động click chuột hoặc Macro tạo lợi thế bất công (phát hiện trong máy khi SS dù không bật vẫn bị xử lý).'],
  ['CrystalAura', 'crystal aura, auto crystal, ca, clickcrystals, clickcrystal, walksy, marlow, cw, crystal optimizer', 'Module/Mod tự động đặt/phá End Crystal hoặc can thiệp tốc độ đặt Crystal (ClickCrystals, Walksy/Marlow Optimizer, CW); nghiêm cấm trên server.'],
  ['Fast-exp', 'fastexp, fast xp, fastplace, quick exp, accurate block placement', 'Module tăng tốc độ ném bình kinh nghiệm / đặt block trái phép (Fast-exp, Quick Exp, AccurateBlockPlacement); không cho phép sử dụng trên server.'],
  ['Fly', 'flight, creative fly, boatfly, baritone, baritones', 'Module bay lượn hoặc bot tự động di chuyển/đào đường (Fly, Baritone); không cho phép sử dụng trên server.'],
  ['HitBox', 'hitbox, hitboxes, expand hitbox, attack through grass', 'Module mở rộng vùng va chạm (hitbox) hoặc đánh xuyên cỏ/vật cản; không cho phép sử dụng trên server.'],
  ['KillAura', 'killaura, aura, forcefield, ka, autototem, auto totem, switchtotems, quickelytra, elytraswap', 'Module tự động tấn công hoặc tự động nạp Totem/đổi giáp tức thời trong giao tranh (KillAura, AutoTotem, SwitchTotems, QuickElytra); nghiêm cấm trên server.'],
  ['NoFall', 'nofall, anti fall', 'Module triệt tiêu sát thương khi rơi từ trên cao; không cho phép sử dụng trên server.'],
  ['Nuker', 'nuker, bednuker, automine, autotools, tweakeroo', 'Module tự động phá hủy block hàng loạt hoặc can thiệp thao tác block (Nuker, Tweakeroo, AutoTools); không cho phép sử dụng trên server.'],
  ['Reach', 'reach, long arms, extra reach, hit range', 'Module tăng tầm đánh xa hơn giới hạn mặc định của Minecraft; không cho phép sử dụng trên server.'],
  ['Scaffold', 'scaffold, blockfly, autobridge, bridging mod, safewalk', 'Module tự động đặt block dưới chân khi di chuyển/bắc cầu (Scaffold, Bridging Mod); không cho phép sử dụng trên server.'],
  ['Speed', 'speed, bhop, strafe, invmove, inventorymove, togglesneak', 'Module tăng tốc độ di chuyển hoặc vừa mở kho đồ vừa chạy (Speed, InvMove, ToggleSneak); không cho phép sử dụng trên server.'],
  ['Timer', 'timer, gamespeed, tickrate, no input lag tick rate, viafabricplus', 'Module tua nhanh tốc độ xử lý tick hoặc can thiệp gói tin phiên bản (Timer, TickRate, ViaFabricPlus); không cho phép sử dụng trên server.'],
  ['TriggerBot', 'triggerbot, trigger, autoattack', 'Module tự động vung vũ khí ngay khi tâm ngắm chạm vào đối thủ; không cho phép sử dụng trên server.'],
  ['Velocity', 'velocity, antikb, anti knockback', 'Module giảm hoặc xóa bỏ hoàn toàn độ bật lùi (knockback) khi bị tấn công; không cho phép sử dụng trên server.'],
  ['X-Ray', 'xray, x ray, esp, chest tracker, ore finder, cavefinder, seedcracker', 'Module/Resource Pack nhìn xuyên block để dò tìm khoáng sản, rương, hầm ngục hoặc căn cứ ẩn (X-Ray, ESP, Chest Tracker); không cho phép sử dụng trên server.'],
];

const CONDITIONAL_MODS_SEED = [
  [
    'Freecam',
    'free cam, camera mod, camera utils, better third person, shoulder surfing',
    'Chỉ cho phép dùng để quan sát/chụp ảnh công trình cá nhân; nghiêm cấm dùng để phá/đánh xuyên block, nhìn xuyên tường, dò căn cứ, hầm ngục hoặc lấy thông tin PvP.',
    'Ban 1–3 ngày nếu sử dụng để dò map hoặc gian lận PvP.',
  ],
  [
    'Inventory Tweaks',
    'invtweaks, inventory profiles next, mouse wheelie, mouse tweaks, item scroller, quickcraft, autoswitch',
    'Chỉ cho phép sắp xếp kho đồ cá nhân ngoài giao tranh; nghiêm cấm dùng Inventory Profiles Next / Mouse Wheelie / Item Scroller / Auto-Armor / Auto-Totem để thao tác vật phẩm tức thời trong PvP.',
    'Ban 1–3 ngày tùy bằng chứng và mức độ.',
  ],
  [
    'Litematica',
    'schematica, litematic, hologram build',
    'Chỉ cho phép hiển thị bản vẽ (Hologram) để người chơi tự đặt block thủ công; nghiêm cấm sử dụng chế độ EasyPlace hoặc Printer tự động đặt block.',
    'Ban 1–3 ngày nếu phát hiện bật Printer / EasyPlace.',
  ],
  [
    "Xaero's Minimap",
    'xaero, xaeros minimap, minimap, xaerosworldmap, xaero better pvp, voxelmap, journeymap',
    'Chỉ cho phép sử dụng chế độ Fair-Play (bắt buộc tắt Entity Radar định vị người chơi/mob, tắt Chest Tracker và tắt Cave Mode dò hang động ngầm).',
    'Ban 1–3 ngày nếu bật Radar người chơi, Chest Tracker hoặc Cave Mode.',
  ],
];

const ALLOWED_MODS_SEED = [
  [
    'Fabric API',
    'fabric, fabricapi, mod menu, cloth config, appleskin, inventoryhud+, 3d skin layers, capes, essential',
    'Thư viện nền tảng và các Mod hiển thị HUD hợp lệ (Fabric API, Mod Menu, Cloth Config, AppleSkin, InventoryHUD+, 3D Skin Layers) được phép sử dụng an toàn trên server.',
    'Được phép sử dụng an toàn.',
  ],
  [
    'Iris',
    'iris shaders, iris mod, lambdynamiclights, lambdabettergrass, bobby, animatica',
    'Mod hỗ trợ nạp Shaders cải thiện ánh sáng và đồ họa, không ảnh hưởng cân bằng gameplay.',
    'Được phép sử dụng an toàn.',
  ],
  [
    'OptiFine',
    'optifine, of, optifabric, ok zoomer, zoomify, gamma utils, low fire, nohurtcam',
    'Mod tối ưu hóa FPS, hỗ trợ Zoom và Resource Pack / Shaders hợp lệ trên server.',
    'Được phép sử dụng an toàn.',
  ],
  [
    'Sodium',
    'sodium, sodium extra, lithium, phosphor, ferritecore, entityculling, immediatelyfast, starlight, krypton, lazydfu, indium, more culling',
    'Bộ Mod tối ưu hóa hiệu năng render giúp tăng FPS và giảm lag (Sodium, Lithium, FerriteCore, Entity Culling, ImmediatelyFast, Starlight) hoàn toàn hợp lệ trên server.',
    'Được phép sử dụng an toàn.',
  ],
];

export function buildDefaultModSeedList(guildId = 'global') {
  const list = [];

  for (const [name, aliases] of HACK_CLIENTS_SEED) {
    list.push({
      guildId,
      name,
      aliases,
      category: 'HACK_CLIENT',
      status: 'BANNED',
      reason: 'Client hỗ trợ các module cheat; không cho phép sử dụng trên server.',
      punishment: 'Ban 1–3 ngày tùy bằng chứng và mức độ.',
    });
  }

  for (const [name, aliases, reason] of HACK_MODULES_SEED) {
    list.push({
      guildId,
      name,
      aliases,
      category: 'HACK_MODULE',
      status: 'BANNED',
      reason,
      punishment: 'Ban 1–3 ngày tùy bằng chứng và mức độ.',
    });
  }

  for (const [name, aliases, reason, punishment] of CONDITIONAL_MODS_SEED) {
    list.push({
      guildId,
      name,
      aliases,
      category: 'MOD',
      status: 'CONDITIONAL',
      reason,
      punishment,
    });
  }

  for (const [name, aliases, reason, punishment] of ALLOWED_MODS_SEED) {
    list.push({
      guildId,
      name,
      aliases,
      category: 'MOD',
      status: 'ALLOWED',
      reason,
      punishment,
    });
  }

  return list.map((item) => ({
    id: `seed_${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    ...item,
  }));
}

let modTablesEnsured = false;

async function ensureModTablesExist() {
  if (modTablesEnsured) return;
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "ModBlacklistEntry" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "guildId" TEXT NOT NULL DEFAULT 'global',
        "name" TEXT NOT NULL,
        "aliases" TEXT NOT NULL DEFAULT '',
        "category" TEXT NOT NULL DEFAULT 'HACK_CLIENT',
        "status" TEXT NOT NULL DEFAULT 'BANNED',
        "reason" TEXT NOT NULL,
        "punishment" TEXT NOT NULL DEFAULT 'Ban 1–3 ngày tùy bằng chứng và mức độ.',
        "createdBy" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "ModBlacklistEntry_guildId_name_key" ON "ModBlacklistEntry"("guildId", "name");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "ModBlacklistEntry_guildId_status_category_idx" ON "ModBlacklistEntry"("guildId", "status", "category");`
    );
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "ModBlacklistPanel" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "guildId" TEXT NOT NULL,
        "brandTitle" TEXT NOT NULL DEFAULT '🛡️ IS7MC.NET • MOD BLACKLIST',
        "headerSubtitle" TEXT NOT NULL DEFAULT 'DANH SÁCH MOD / CLIENT',
        "policyBanSummary" TEXT NOT NULL DEFAULT 'Ban 1–3 ngày tùy trường hợp và bằng chứng.',
        "policyNote" TEXT NOT NULL DEFAULT 'Không tự động ban; nếu tên mod chưa có, hỏi Staff.',
        "footerBrand" TEXT NOT NULL DEFAULT 'IS7MC.NET',
        "accentColor" INTEGER NOT NULL DEFAULT 5793266,
        "rulesContent" TEXT NOT NULL DEFAULT '',
        "discordChannelId" TEXT,
        "discordMessageId" TEXT,
        "lastPublishedAt" DATETIME,
        "updatedAt" DATETIME NOT NULL
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "ModBlacklistPanel_guildId_key" ON "ModBlacklistPanel"("guildId");`
    );
    modTablesEnsured = true;
  } catch {
    // Bỏ qua nếu đang chạy môi trường mock không có $executeRawUnsafe
  }
}

/**
 * Đảm bảo Guild đã có cấu hình Panel và danh sách 59 Mod mặc định nếu chưa khởi tạo
 */
export async function ensureModBlacklistInitialized(guildId = 'global') {
  const targetGuildId = String(guildId || 'global');
  await ensureModTablesExist();

  let panel = await prisma.modBlacklistPanel.findUnique({
    where: { guildId: targetGuildId },
  });

  if (!panel) {
    panel = await prisma.modBlacklistPanel.create({
      data: {
        guildId: targetGuildId,
        ...DEFAULT_PANEL_CONFIG,
        discordChannelId: '1400717792621232188',
        discordMessageId: '1566995104005234759',
        lastPublishedAt: new Date(),
      },
    });
  } else if (!panel.discordChannelId || !panel.discordMessageId) {
    panel = await prisma.modBlacklistPanel.update({
      where: { guildId: targetGuildId },
      data: {
        discordChannelId: panel.discordChannelId || '1400717792621232188',
        discordMessageId: panel.discordMessageId || '1566995104005234759',
        lastPublishedAt: panel.lastPublishedAt || new Date(),
      },
    });
  }

  const count = await prisma.modBlacklistEntry.count({
    where: { guildId: targetGuildId },
  });

  if (count === 0) {
    const seedItems = buildDefaultModSeedList(targetGuildId);
    const ops = seedItems.map(({ id: _seedId, ...item }) =>
      prisma.modBlacklistEntry.upsert({
        where: {
          guildId_name: {
            guildId: targetGuildId,
            name: item.name,
          },
        },
        update: {},
        create: item,
      })
    );
    if (typeof prisma.$transaction === 'function') {
      await prisma.$transaction(ops);
    } else {
      for (const op of ops) await op;
    }
  }

  return panel;
}

/**
 * Gắn hàm toJSON() cho Component V2 để cả discord.js (MessagePayload) lẫn fetch trực tiếp đều giữ nguyên cấu trúc snake_case
 */
function wrapV2Component(rawComponent) {
  return {
    ...rawComponent,
    toJSON() {
      return rawComponent;
    },
  };
}

/**
 * Xây dựng Discord Components V2 Payload cho bảng chính "MOD BLACKLIST & TRA CỨU MOD"
 * Nút bấm nằm liền bên trong khung Container (type: 17) chuẩn JDA Components V2 mới
 */
export function buildModBlacklistPanelV2Payload(entries = [], panelConfig = {}) {
  const cfg = { ...DEFAULT_PANEL_CONFIG, ...(panelConfig || {}) };
  const sorted = [...entries].sort((a, b) =>
    String(a.name).localeCompare(String(b.name), 'vi', { sensitivity: 'base' })
  );

  const bannedClients = sorted.filter((e) => e.status === 'BANNED' && e.category === 'HACK_CLIENT');
  const bannedModules = sorted.filter((e) => e.status === 'BANNED' && e.category === 'HACK_MODULE');
  const bannedOtherMods = sorted.filter((e) => e.status === 'BANNED' && e.category === 'MOD');
  const totalBanned = bannedClients.length + bannedModules.length + bannedOtherMods.length;

  const conditionalMods = sorted.filter((e) => e.status === 'CONDITIONAL');
  const allowedMods = sorted.filter((e) => e.status === 'ALLOWED');

  const headerLines = [
    `## ${cfg.brandTitle || DEFAULT_PANEL_CONFIG.brandTitle}`,
    `**${cfg.headerSubtitle || DEFAULT_PANEL_CONFIG.headerSubtitle}**`,
    `⛔ Client / module hack: **CẤM**`,
    `⚖️ **Xử lý: ${cfg.policyBanSummary || DEFAULT_PANEL_CONFIG.policyBanSummary}**`,
    `📌 ${cfg.policyNote || DEFAULT_PANEL_CONFIG.policyNote}`,
    `🔎 Bấm **Tra cứu Mod** để xem lý do chi tiết.`,
  ];

  const bodySections = [];

  const bannedLines = [`**⛔ CẤM (${totalBanned})**`];
  if (bannedClients.length > 0) {
    bannedLines.push(`**Hack clients (${bannedClients.length}):**`);
    bannedLines.push(bannedClients.map((e) => e.name).join(' · '));
  }
  if (bannedModules.length > 0) {
    bannedLines.push(`**Module hack (${bannedModules.length}):**`);
    bannedLines.push(bannedModules.map((e) => e.name).join(' · '));
  }
  if (bannedOtherMods.length > 0) {
    bannedLines.push(`**Mod cấm (${bannedOtherMods.length}):**`);
    bannedLines.push(bannedOtherMods.map((e) => e.name).join(' · '));
  }
  bodySections.push(bannedLines.join('\n'));

  bodySections.push(
    [
      `**⚠️ CÓ ĐIỀU KIỆN (${conditionalMods.length})**`,
      conditionalMods.length > 0
        ? conditionalMods.map((e) => e.name).join(' · ')
        : '*(Chưa có mục nào)*',
    ].join('\n')
  );

  bodySections.push(
    [
      `**✅ CHO PHÉP (${allowedMods.length})**`,
      allowedMods.length > 0
        ? allowedMods.map((e) => e.name).join(' · ')
        : '*(Chưa có mục nào)*',
    ].join('\n')
  );

  const footerText = `-# ${cfg.footerBrand || 'LMANBER'} • ${sorted.length} mục • ${cfg.policyBanSummary.replace(/\.$/, '')} • Không phải công cụ quét hack`;

  let bodyText = bodySections.join('\n\n');
  if (bodyText.length > 3200) {
    bodyText = `${bodyText.slice(0, 3150)}...\n*(Danh sách dài — bấm **🔎 Tra cứu Mod** bên dưới để tìm kiếm đầy đủ)*`;
  }

  const container = wrapV2Component({
    type: 17, // Container (Components V2)
    accent_color: Number(cfg.accentColor) || 0x5865F2,
    components: [
      {
        type: 10, // TextDisplay: Header & Policy
        content: headerLines.join('\n'),
      },
      {
        type: 14, // Separator
        divider: true,
        spacing: 1,
      },
      {
        type: 10, // TextDisplay: Categorized Mod Lists
        content: bodyText,
      },
      {
        type: 14, // Separator
        divider: true,
        spacing: 1,
      },
      {
        type: 10, // TextDisplay: Subtext Footer
        content: footerText,
      },
      {
        type: 1, // ActionRow liền ngay trong Container (JDA V2 style)
        components: [
          {
            type: 2,
            style: 1, // Primary (Blurple)
            label: 'Tra cứu Mod',
            emoji: { name: '🔎' },
            custom_id: 'modcheck_open_modal',
          },
          {
            type: 2,
            style: 2, // Secondary (Gray)
            label: 'Quy định',
            emoji: { name: '📖' },
            custom_id: 'modcheck_rules',
          },
          {
            type: 2,
            style: 2, // Secondary (Gray)
            label: `Có điều kiện (${conditionalMods.length})`,
            emoji: { name: '⚠️' },
            custom_id: 'modcheck_filter:CONDITIONAL',
          },
          {
            type: 2,
            style: 3, // Success (Green)
            label: `Cho phép (${allowedMods.length})`,
            emoji: { name: '✅' },
            custom_id: 'modcheck_filter:ALLOWED',
          },
        ],
      },
    ],
  });

  return {
    flags: IS_COMPONENTS_V2,
    components: [container],
  };
}

/**
 * Chuẩn hóa chuỗi để tìm kiếm Mod thông minh (không phân biệt hoa thường, dấu cách, gạch ngang)
 */
function normalizeModSearchTerm(str = '') {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9+]/g, '');
}

/**
 * Tìm kiếm Mod theo tên / từ khóa phụ (Aliases) / khớp một phần
 */
export function findMatchingMods(entries = [], rawQuery = '') {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return { primary: null, related: [] };

  const qLower = trimmed.toLowerCase();
  const qNorm = normalizeModSearchTerm(trimmed);

  const scored = [];
  for (const entry of entries) {
    const nameLower = String(entry.name || '').toLowerCase();
    const nameNorm = normalizeModSearchTerm(entry.name);
    const aliasesList = String(entry.aliases || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const aliasesNorm = aliasesList.map(normalizeModSearchTerm);

    let score = 0;
    if (nameLower === qLower || (qNorm && nameNorm === qNorm)) {
      score = 100;
    } else if (aliasesList.includes(qLower) || (qNorm && aliasesNorm.includes(qNorm))) {
      score = 95;
    } else if (nameLower.startsWith(qLower) || (qNorm && nameNorm.startsWith(qNorm))) {
      score = 85;
    } else if (nameLower.includes(qLower) || (qNorm && qNorm.length >= 2 && nameNorm.includes(qNorm))) {
      score = 75;
    } else if (
      aliasesList.some((a) => a.includes(qLower)) ||
      (qNorm && qNorm.length >= 2 && aliasesNorm.some((a) => a.includes(qNorm)))
    ) {
      score = 65;
    } else if (qNorm && qNorm.length >= 3 && (qNorm.includes(nameNorm) || aliasesNorm.some((a) => a.length >= 3 && qNorm.includes(a)))) {
      score = 55;
    }

    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.entry.name).localeCompare(String(b.entry.name), 'vi', { sensitivity: 'base' });
  });

  if (scored.length === 0) {
    return { primary: null, related: [] };
  }

  return {
    primary: scored[0].entry,
    related: scored.slice(1, 5).map((s) => s.entry),
  };
}

/**
 * Xây dựng Discord Components V2 Payload cho "🔎 KẾT QUẢ TRA CỨU MOD" (Ephemeral)
 * Nút bấm nằm liền bên trong khung Container (type: 17)
 */
export function buildModLookupResultV2Payload(query, primaryMatch, relatedMatches = [], panelConfig = {}) {
  const actionButtons = [
    {
      type: 2,
      style: 1,
      label: 'Tra cứu Mod khác',
      emoji: { name: '🔎' },
      custom_id: 'modcheck_open_modal',
    },
    {
      type: 2,
      style: 2,
      label: 'Quy định',
      emoji: { name: '📖' },
      custom_id: 'modcheck_rules',
    },
  ];

  if (!primaryMatch) {
    const notFoundContainer = wrapV2Component({
      type: 17,
      accent_color: 0x5865F2,
      components: [
        {
          type: 10,
          content: [
            '### 🔎 KẾT QUẢ TRA CỨU MOD',
            `**❓ CHƯA CÓ TRONG DANH SÁCH · ${String(query || '').slice(0, 60)}**`,
            '**Loại:** Chưa xác định',
            '**Lý do / Điều kiện:** Mod hoặc Client này hiện chưa có trong cơ sở dữ liệu tra cứu nhanh của máy chủ.',
            `**Xử lý:** ${panelConfig?.policyNote || 'Không tự động ban; vui lòng mở Ticket hoặc hỏi trực tiếp Staff trước khi sử dụng.'}`,
          ].join('\n'),
        },
        {
          type: 14,
          divider: true,
          spacing: 1,
        },
        {
          type: 10,
          content: '-# Trạng thái là chính sách của server, không phải kết quả quét thiết bị.',
        },
        {
          type: 1,
          components: actionButtons,
        },
      ],
    });

    return {
      flags: IS_COMPONENTS_V2 | EPHEMERAL_FLAG,
      components: [notFoundContainer],
    };
  }

  const statusMeta = MOD_STATUS_META[primaryMatch.status] || MOD_STATUS_META.BANNED;
  const categoryMeta = MOD_CATEGORY_META[primaryMatch.category] || MOD_CATEGORY_META.MOD;

  const detailLines = [
    '### 🔎 KẾT QUẢ TRA CỨU MOD',
    `**${statusMeta.badge} · ${primaryMatch.name}**`,
    `**Loại:** ${categoryMeta.label}`,
    `**Lý do / Điều kiện:** ${primaryMatch.reason}`,
    `**Xử lý:** ${primaryMatch.punishment || panelConfig?.policyBanSummary || 'Ban 1–3 ngày tùy bằng chứng và mức độ.'}`,
  ];

  if (relatedMatches.length > 0) {
    detailLines.push(
      `\n-# 💡 Kết quả liên quan khác: ${relatedMatches.map((m) => `${MOD_STATUS_META[m.status]?.icon || '•'} ${m.name}`).join(' · ')}`
    );
  }

  const innerComponents = [
    {
      type: 10,
      content: detailLines.join('\n'),
    },
    {
      type: 14,
      divider: true,
      spacing: 1,
    },
    {
      type: 10,
      content: '-# Trạng thái là chính sách của server, không phải kết quả quét thiết bị.',
    },
    {
      type: 1,
      components: actionButtons,
    },
  ];

  if (relatedMatches.length > 0) {
    innerComponents.push({
      type: 1,
      components: relatedMatches.slice(0, 4).map((rel) => ({
        type: 2,
        style: 2,
        label: String(rel.name).slice(0, 40),
        emoji: { name: MOD_STATUS_META[rel.status]?.icon || '🔎' },
        custom_id: `modcheck_item:${rel.id}`,
      })),
    });
  }

  const container = wrapV2Component({
    type: 17,
    accent_color: statusMeta.accentColor || 0x5865F2,
    components: innerComponents,
  });

  return {
    flags: IS_COMPONENTS_V2 | EPHEMERAL_FLAG,
    components: [container],
  };
}

/**
 * Xây dựng Discord Components V2 Payload cho nút "📖 Quy định" (Ephemeral)
 */
export function buildModRulesV2Payload(panelConfig = {}) {
  const cfg = { ...DEFAULT_PANEL_CONFIG, ...(panelConfig || {}) };
  const rulesText = cfg.rulesContent || DEFAULT_PANEL_CONFIG.rulesContent;

  const container = wrapV2Component({
    type: 17,
    accent_color: Number(cfg.accentColor) || 0x5865F2,
    components: [
      {
        type: 10,
        content: [
          `### 📖 QUY ĐỊNH MOD & CLIENT (${cfg.footerBrand || 'LMANBER'})`,
          rulesText,
        ].join('\n\n'),
      },
      {
        type: 14,
        divider: true,
        spacing: 1,
      },
      {
        type: 10,
        content: '-# Trạng thái là chính sách của server, không phải kết quả quét thiết bị.',
      },
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 1,
            label: 'Tra cứu Mod ngay',
            emoji: { name: '🔎' },
            custom_id: 'modcheck_open_modal',
          },
        ],
      },
    ],
  });

  return {
    flags: IS_COMPONENTS_V2 | EPHEMERAL_FLAG,
    components: [container],
  };
}

/**
 * Xây dựng Discord Components V2 Payload khi người chơi bấm xem nhanh nhóm "⚠️ Có điều kiện" hoặc "✅ Cho phép"
 */
export function buildModStatusGroupV2Payload(status = 'CONDITIONAL', entries = [], panelConfig = {}) {
  const statusMeta = MOD_STATUS_META[status] || MOD_STATUS_META.CONDITIONAL;
  const filtered = entries
    .filter((e) => e.status === status)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'vi', { sensitivity: 'base' }));

  const itemBlocks = filtered.length
    ? filtered.map(
        (item) =>
          `**${statusMeta.icon} ${item.name}** *(${MOD_CATEGORY_META[item.category]?.label || 'Mod'})*\n• **Lý do / Điều kiện:** ${item.reason}\n• **Xử lý:** ${item.punishment}`
      )
    : ['*(Hiện chưa có mục nào trong danh sách này)*'];

  const container = wrapV2Component({
    type: 17,
    accent_color: statusMeta.accentColor || 0x5865F2,
    components: [
      {
        type: 10,
        content: [
          `### ${statusMeta.badge} — CHI TIẾT (${filtered.length} MỤC)`,
          itemBlocks.join('\n\n'),
        ].join('\n\n'),
      },
      {
        type: 14,
        divider: true,
        spacing: 1,
      },
      {
        type: 10,
        content: '-# Trạng thái là chính sách của server, không phải kết quả quét thiết bị.',
      },
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 1,
            label: 'Tra cứu Mod bất kỳ',
            emoji: { name: '🔎' },
            custom_id: 'modcheck_open_modal',
          },
          {
            type: 2,
            style: 2,
            label: 'Quy định chung',
            emoji: { name: '📖' },
            custom_id: 'modcheck_rules',
          },
        ],
      },
    ],
  });

  return {
    flags: IS_COMPONENTS_V2 | EPHEMERAL_FLAG,
    components: [container],
  };
}

/**
 * Nếu channelId là một Thread đang bị archived, tự động mở lại (unarchive) trước khi gửi hoặc sửa tin nhắn
 */
async function ensureChannelOrThreadActive(channelId) {
  if (!channelId || !process.env.BOT_TOKEN) return;
  try {
    const checkRes = await fetch(`https://discord.com/api/v10/channels/${channelId}`, {
      headers: { Authorization: `Bot ${process.env.BOT_TOKEN}` },
    });
    if (!checkRes.ok) return;
    const chData = await checkRes.json();
    if (chData?.thread_metadata?.archived) {
      await fetch(`https://discord.com/api/v10/channels/${channelId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bot ${process.env.BOT_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ archived: false, auto_archive_duration: 10080 }),
      });
    }
  } catch {}
}

/**
 * Tự động đồng bộ / cập nhật lại bảng Mod Blacklist đã đăng trên kênh Discord (nếu có)
 */
export async function syncPublishedModBlacklistPanel(guildId = 'global') {
  const targetGuildId = String(guildId || 'global');
  const panel = await prisma.modBlacklistPanel.findUnique({
    where: { guildId: targetGuildId },
  });
  if (!panel?.discordChannelId || !panel?.discordMessageId) {
    return { synced: false };
  }

  const entries = await prisma.modBlacklistEntry.findMany({
    where: { guildId: targetGuildId },
    orderBy: { name: 'asc' },
  });

  const payload = buildModBlacklistPanelV2Payload(entries, panel);
  try {
    await ensureChannelOrThreadActive(panel.discordChannelId);
    await editChannelMessage(panel.discordChannelId, panel.discordMessageId, payload);
    return { synced: true, channelId: panel.discordChannelId, messageId: panel.discordMessageId };
  } catch (err) {
    return { synced: false, error: err.message };
  }
}

/**
 * Đăng mới hoặc cập nhật bảng Mod Blacklist lên kênh hoặc Thread Discord chỉ định
 */
export async function publishModBlacklistPanelToChannel(guildId = 'global', channelId) {
  const targetGuildId = String(guildId || 'global');
  const panel = await ensureModBlacklistInitialized(targetGuildId);
  const entries = await prisma.modBlacklistEntry.findMany({
    where: { guildId: targetGuildId },
    orderBy: { name: 'asc' },
  });

  await ensureChannelOrThreadActive(channelId);
  const payload = buildModBlacklistPanelV2Payload(entries, panel);
  const sent = await sendChannelMessage(channelId, payload);

  const updatedPanel = await prisma.modBlacklistPanel.update({
    where: { guildId: targetGuildId },
    data: {
      discordChannelId: String(channelId),
      discordMessageId: sent?.id ? String(sent.id) : null,
      lastPublishedAt: new Date(),
    },
  });

  return {
    panel: updatedPanel,
    messageId: sent?.id || null,
    channelId: String(channelId),
    totalEntries: entries.length,
  };
}
