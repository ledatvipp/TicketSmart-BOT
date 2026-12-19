import { prisma } from '../lib/db.js';
import { ValidationError, cleanDiscordId, cleanInteger } from '../api/security/validation.js';
import {
  grantChatBonusExperienceInTransaction,
  normalizeChatContent,
  normalizeChatLevelConfig,
  withChatAwardQueue,
} from './chatLevelService.js';

const DISCORD_ID = /^\d{15,22}$/;
const ACTIVE_SLOT = 'active';
const DAY_MS = 24 * 60 * 60 * 1000;

export const CHAT_GAME_CATEGORIES = Object.freeze({
  minecraft: { label: 'Minecraft', emoji: '⛏️', color: 0x57F287 },
  vietnam: { label: 'Việt Nam', emoji: '🗺️', color: 0xFEE75C },
  arithmetic: { label: 'Toán nhanh', emoji: '🧮', color: 0x5865F2 },
  scramble: { label: 'Giải mã từ vựng', emoji: '🧩', color: 0xE67E22 },
});

const SCRAMBLE_BANK = Object.freeze([
  { word: 'NETHERITE', hint: 'Khoáng sản mạnh nhất ở Nether' },
  { word: 'DIAMOND', hint: 'Khoáng sản quý màu xanh lam' },
  { word: 'ENCHANTING', hint: 'Phù phép vũ khí và giáp' },
  { word: 'ENDERMAN', hint: 'Mob cao kều biết dịch chuyển tức thời' },
  { word: 'OBSIDIAN', hint: 'Khối đá đen tạo cổng Nether' },
  { word: 'CREEPER', hint: 'Mob màu xanh phát nổ khi lại gần' },
  { word: 'SKYBLOCK', hint: 'Chế độ chơi sinh tồn trên đảo bay' },
  { word: 'BEACON', hint: 'Khối đèn hiệu tăng sức mạnh từ kim tự tháp' },
  { word: 'ELYTRA', hint: 'Đôi cánh giúp người chơi bay lượn' },
  { word: 'REDSTONE', hint: 'Đá đỏ dùng chế tạo mạch điện tự động' },
  { word: 'VILLAGER', hint: 'Dân làng trao đổi vật phẩm' },
  { word: 'SHULKER', hint: 'Chiếc hộp lưu trữ đồ khi đập ra không rớt' },
  { word: 'WARDEN', hint: 'Quái vật mù cực mạnh dưới Deep Dark' },
  { word: 'TRIDENT', hint: 'Cây đinh ba vũ khí dưới đại dương' },
  { word: 'PICKAXE', hint: 'Dụng cụ dùng để đào đá và khoáng sản' },
  { word: 'SURVIVAL', hint: 'Chế độ chơi sinh tồn kinh điển' },
  { word: 'EMERALD', hint: 'Ngọc lục bảo dùng giao dịch với dân làng' },
  { word: 'SPAWNER', hint: 'Lồng triệu hồi quái vật tự động' },
  { word: 'BREEZE', hint: 'Quái gió nhảy nhót trong Trial Chamber 1.21' },
  { word: 'MACE', hint: 'Chùy đập rơi từ trên cao gây sát thương cực lớn' },
  { word: 'AMETHYST', hint: 'Tinh thể thạch anh tím phát âm thanh trong hang' },
  { word: 'AXOLOTL', hint: 'Kỳ nhông nước dễ thương giúp đánh dưới biển' },
  { word: 'ALLAY', hint: 'Sinh vật xanh bay lượn nhặt vật phẩm rơi' },
  { word: 'PHANTOM', hint: 'Quái bay tấn công khi người chơi thức đêm quá lâu' },
  { word: 'GUARDIAN', hint: 'Quái cá một mắt canh giữ đền thờ đại dương' },
  { word: 'WITHER', hint: 'Boss ba đầu triệu hồi từ cát linh hồn' },
  { word: 'HOPPER', hint: 'Phễu hút và truyền vật phẩm vào rương tự động' },
  { word: 'PISTON', hint: 'Khối đẩy khối đá khác bằng tín hiệu Redstone' },
  { word: 'ANVIL', hint: 'Cái đe dùng sửa chữa và ghép sách phù phép' },
  { word: 'TOTEM', hint: 'Vật phẩm cứu tử giữ bạn sống sót khi cạn máu' },
  { word: 'LANTERN', hint: 'Đèn lồng phát sáng đẹp hơn đuốc thường' },
  { word: 'COMPASS', hint: 'La bàn chỉ hướng điểm hồi sinh hoặc nam châm' },
]);

const QUESTION_BANK = Object.freeze({
  minecraft: [
    { key: 'mc-diamond-pickaxe', question: 'Muốn đào được quặng kim cương, bạn cần dùng loại cuốc tối thiểu nào?', answers: ['cuoc sat', 'iron pickaxe', 'cuốc sắt'] },
    { key: 'mc-redstone-power', question: 'Trong Minecraft, Redstone chủ yếu được dùng để làm gì?', answers: ['mach dien', 'mạch điện', 'circuit', 'mach redstone'] },
    { key: 'mc-end-dragon', question: 'Tên con boss cuối ở The End là gì?', answers: ['ender dragon', 'rong ender', 'rồng ender'] },
    { key: 'mc-nether-portal', question: 'Cổng đến Nether được tạo chủ yếu bằng khối nào?', answers: ['obsidian', 'hắc diện thạch', 'hac dien thach'] },
    { key: 'mc-crafting-table', question: 'Bàn chế tạo trong Minecraft có tên tiếng Anh là gì?', answers: ['crafting table', 'ban che tao', 'bàn chế tạo'] },
    { key: 'mc-creeper', question: 'Mob màu xanh, im lặng và có thể phát nổ là mob nào?', answers: ['creeper'] },
    { key: 'mc-villager-trade', question: 'Dân làng trong Minecraft có thể làm gì với người chơi?', answers: ['giao dich', 'giao dịch', 'trade', 'trao doi', 'trao đổi'] },
    { key: 'mc-enchanting', question: 'Bàn phù phép có tên tiếng Anh là gì?', answers: ['enchanting table', 'ban phu phep', 'bàn phù phép'] },
  ],
  vietnam: [
    { key: 'vn-hanoi-capital', question: 'Thủ đô của Việt Nam là thành phố nào?', answers: ['ha noi', 'hà nội'] },
    { key: 'vn-hue-specialty', question: 'Bún bò là đặc sản nổi tiếng của thành phố nào?', answers: ['hue', 'huế'] },
    { key: 'vn-pho-origin', question: 'Nguyên liệu chính làm bánh phở là loại hạt nào?', answers: ['gao', 'gạo', 'bot gao', 'bột gạo', 'rice'] },
    { key: 'vn-danang-bridge', question: 'Cầu Rồng là biểu tượng nổi tiếng của thành phố nào?', answers: ['da nang', 'đà nẵng'] },
    { key: 'vn-hoian-lantern', question: 'Phố cổ nổi tiếng với đèn lồng nhiều màu và Chùa Cầu có tên gì?', answers: ['hoi an', 'hội an'] },
    { key: 'vn-halong-bay', question: 'Vịnh Hạ Long thuộc tỉnh nào?', answers: ['quang ninh', 'quảng ninh'] },
    { key: 'vn-banpiaj', question: 'Loại bánh nhiều lớp, thường có nhân sầu riêng và trứng muối, nổi tiếng ở Sóc Trăng tên gì?', answers: ['banh pia', 'bánh pía', 'pia', 'pía'] },
    { key: 'vn-bentre-coconut', question: 'Bến Tre nổi tiếng với loại kẹo làm từ nước cốt của quả gì?', answers: ['dua', 'dừa', 'qua dua', 'quả dừa'] },
  ],
});

function isUniqueError(error) {
  return error?.code === 'P2002';
}

function validDiscordId(value, label) {
  if (!DISCORD_ID.test(String(value || ''))) throw new ValidationError(`${label} không hợp lệ`);
  return String(value);
}

export function normalizeChatGameAnswer(value) {
  const text = String(value ?? '').trim().normalize('NFKC');
  const normalized = normalizeChatContent(text);
  // Preserve numeric punctuation: -16 and 1.6 must never become the answer 16.
  if (/^[+\-−.,\s]*\d/.test(text) || /^\d+$/.test(normalized)) return text.replaceAll('−', '-').toLowerCase();
  return normalized;
}

export function categoryMeta(category) {
  return CHAT_GAME_CATEGORIES[category] || { label: 'ChatGames', emoji: '🎮', color: 0x5865F2 };
}

function randomInteger(min, max, random = Math.random) {
  return min + Math.floor(Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * (max - min + 1));
}

export function randomGameDelayMs(gameConfig, random = Math.random) {
  return randomInteger(gameConfig.intervalMinMinutes, gameConfig.intervalMaxMinutes, random) * 60_000;
}

function randomBonusExperience(gameConfig, random = Math.random) {
  return randomInteger(gameConfig.bonusExperienceMin, gameConfig.bonusExperienceMax, random);
}

export function createArithmeticQuestion(random = Math.random) {
  const operation = ['+', '-', '×', '÷'][randomInteger(0, 3, random)];
  let left;
  let right;
  let answer;
  if (operation === '+') {
    left = randomInteger(12, 99, random);
    right = randomInteger(4, 75, random);
    answer = left + right;
  } else if (operation === '-') {
    left = randomInteger(30, 150, random);
    right = randomInteger(5, left, random);
    answer = left - right;
  } else if (operation === '×') {
    left = randomInteger(3, 15, random);
    right = randomInteger(2, 12, random);
    answer = left * right;
  } else {
    right = randomInteger(2, 12, random);
    answer = randomInteger(2, 20, random);
    left = right * answer;
  }
  return {
    key: `math-${operation}-${left}-${right}`,
    question: `Tính nhanh: **${left} ${operation} ${right} = ?**`,
    answers: [String(answer)],
  };
}

export function createScrambleQuestion(random = Math.random, indexOverride = null) {
  const idx = indexOverride !== null
    ? indexOverride % SCRAMBLE_BANK.length
    : randomInteger(0, SCRAMBLE_BANK.length - 1, random);
  const entry = SCRAMBLE_BANK[idx];
  const chars = [...entry.word];
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInteger(0, i, random);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  if (chars.join('') === entry.word && chars.length > 1) {
    [chars[0], chars[chars.length - 1]] = [chars[chars.length - 1], chars[0]];
  }
  const scrambled = chars.join(' • ');
  return {
    key: `scramble-${entry.word.toLowerCase()}`,
    question: `Giải mã từ khóa Minecraft (${entry.hint}): **\`${scrambled}\`**`,
    displayAnswer: entry.word,
    answers: [entry.word.toLowerCase()],
  };
}

export function selectChatGameQuestion(gameConfig, recentQuestionKeys = [], random = Math.random) {
  const categories = gameConfig.categories || [];
  const recent = new Set(recentQuestionKeys);
  const available = categories.filter((category) => category === 'arithmetic'
    || (category === 'scramble' && SCRAMBLE_BANK.some((item) => !recent.has(`scramble-${item.word.toLowerCase()}`)))
    || (QUESTION_BANK[category] || []).some((row) => !recent.has(row.key)));
  const oldestRecentIndex = Math.max(...categories.flatMap((category) => {
    if (category === 'scramble') {
      return SCRAMBLE_BANK.map((item) => recentQuestionKeys.indexOf(`scramble-${item.word.toLowerCase()}`));
    }
    return (QUESTION_BANK[category] || []).map((row) => recentQuestionKeys.indexOf(row.key));
  }));
  const categoryPool = available.length ? available : categories.filter((category) => {
    if (category === 'scramble') {
      return SCRAMBLE_BANK.some((item) => recentQuestionKeys.indexOf(`scramble-${item.word.toLowerCase()}`) === oldestRecentIndex);
    }
    return (QUESTION_BANK[category] || []).some((row) => recentQuestionKeys.indexOf(row.key) === oldestRecentIndex);
  });
  const category = categoryPool[randomInteger(0, categoryPool.length - 1, random)];
  if (category === 'scramble') {
    let row;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = createScrambleQuestion(random);
      if (!recent.has(candidate.key)) { row = candidate; break; }
    }
    if (!row) {
      for (let i = 0; i < SCRAMBLE_BANK.length; i += 1) {
        const candidate = createScrambleQuestion(random, i);
        if (!recent.has(candidate.key)) { row = candidate; break; }
      }
    }
    if (!row) row = createScrambleQuestion(random, 0);
    return { category, ...row, answers: row.answers.map(normalizeChatGameAnswer) };
  }
  if (category === 'arithmetic') {
    let row;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = createArithmeticQuestion(random);
      if (!recent.has(candidate.key)) { row = candidate; break; }
    }
    // A repeating RNG must not defeat the no-repeat window (at most 100 keys).
    if (!row) {
      for (let left = 12; left <= 99 && !row; left += 1) {
        for (let right = 4; right <= 75; right += 1) {
          const key = `math-+-${left}-${right}`;
          if (!recent.has(key)) {
            row = { key, question: `Tính nhanh: **${left} + ${right} = ?**`, answers: [String(left + right)] };
            break;
          }
        }
      }
    }
    if (!row) throw new ValidationError('Không có câu hỏi toán ngoài cửa sổ chống lặp');
    return { category, ...row, answers: row.answers.map(normalizeChatGameAnswer) };
  }
  const rows = QUESTION_BANK[category] || [];
  const candidates = rows.filter((row) => !recent.has(row.key));
  // History is newest first; when exhausted, reuse only the oldest question.
  const oldestIndex = Math.max(...rows.map((row) => recentQuestionKeys.indexOf(row.key)));
  const pool = candidates.length ? candidates : rows.filter((row) => recentQuestionKeys.indexOf(row.key) === oldestIndex);
  const row = pool[randomInteger(0, pool.length - 1, random)];
  if (!row) throw new ValidationError('Không có câu hỏi ChatGames cho chủ đề đã chọn');
  const displayAnswer = row.answers.find((answer) => /[^\x00-\x7F]/.test(answer)) || row.answers[0];
  return { category, key: row.key, question: row.question, displayAnswer, answers: row.answers.map(normalizeChatGameAnswer) };
}

function parseAnswerSpec(value) {
  try {
    const parsed = JSON.parse(String(value || '{}'));
    const answers = Array.isArray(parsed?.answers) ? parsed.answers.map(normalizeChatGameAnswer).filter(Boolean) : [];
    return new Set(answers);
  } catch {
    return new Set();
  }
}

function safeDate(value, fallback = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function serializeAnswerSpec(answers, displayAnswer) {
  return JSON.stringify({ answers: [...new Set(answers.map(normalizeChatGameAnswer).filter(Boolean))], displayAnswer: displayAnswer || answers[0] });
}

async function scheduleNextQuestion(tx, { guildId, channelId, config, now, random }) {
  const nextQuestionAt = new Date(now.getTime() + randomGameDelayMs(config.chatGames, random));
  await tx.chatGameChannelState.upsert({
    where: { guildId_channelId: { guildId, channelId } },
    create: { guildId, channelId, lastQuestionAt: now, nextQuestionAt },
    update: { lastQuestionAt: now, nextQuestionAt },
  });
  return nextQuestionAt;
}

/** Create one PENDING round only when the persisted channel schedule is due. */
export async function createDueChatGameRound({ guildId, channelId, config, now = new Date(), random = Math.random, db = prisma }) {
  const normalizedConfig = normalizeChatLevelConfig(config);
  const games = normalizedConfig.chatGames;
  if (!games.enabled) return { created: false, reason: 'disabled' };
  validDiscordId(guildId, 'Guild ID');
  validDiscordId(channelId, 'Channel ID');

  try {
    return await db.$transaction(async (tx) => {
      const active = await tx.chatGameRound.findFirst({ where: { guildId, channelId, activeSlot: ACTIVE_SLOT } });
      if (active) return { created: false, reason: 'active', round: active };
      let state = await tx.chatGameChannelState.findUnique({ where: { guildId_channelId: { guildId, channelId } } });
      if (!state) {
        const nextQuestionAt = new Date(now.getTime() + randomGameDelayMs(games, random));
        state = await tx.chatGameChannelState.create({ data: { guildId, channelId, nextQuestionAt } });
        return { created: false, reason: 'scheduled', nextQuestionAt };
      }
      if (state.nextQuestionAt > now) return { created: false, reason: 'not_due', nextQuestionAt: state.nextQuestionAt };
      const recentRows = games.noRepeatWindow
        ? await tx.chatGameRound.findMany({
          where: { guildId, channelId }, orderBy: { scheduledAt: 'desc' }, take: games.noRepeatWindow, select: { questionKey: true },
        }) : [];
      const question = selectChatGameQuestion(games, recentRows.map((row) => row.questionKey), random);
      const bonusExperience = randomBonusExperience(games, random);
      const round = await tx.chatGameRound.create({
        data: {
          guildId, channelId, activeSlot: ACTIVE_SLOT, status: 'PENDING', category: question.category,
          questionKey: question.key, questionText: question.question, answerSpec: serializeAnswerSpec(question.answers, question.displayAnswer),
          scheduledAt: now, bonusExperience,
        },
      });
      // Hold scheduling until this durable lifecycle ends; it is released by win/expiry/cancel.
      await tx.chatGameChannelState.update({
        where: { guildId_channelId: { guildId, channelId } }, data: { lastQuestionAt: now, nextQuestionAt: new Date(now.getTime() + DAY_MS) },
      });
      return { created: true, round };
    });
  } catch (error) {
    if (isUniqueError(error)) return { created: false, reason: 'active' };
    throw error;
  }
}

export async function getPendingChatGameRounds(guildId, channelId, db = prisma) {
  return db.chatGameRound.findMany({
    where: { guildId, channelId, status: 'PENDING', activeSlot: ACTIVE_SLOT }, orderBy: { scheduledAt: 'asc' }, take: 1,
  });
}

export async function openChatGameRound({ roundId, questionMessageId = null, now = new Date(), config, db = prisma }) {
  const games = normalizeChatLevelConfig(config).chatGames;
  const expiresAt = new Date(now.getTime() + games.answerWindowSeconds * 1000);
  const updated = await db.chatGameRound.updateMany({
    where: { id: roundId, status: 'PENDING', activeSlot: ACTIVE_SLOT },
    data: { status: 'OPEN', questionMessageId, openedAt: now, expiresAt },
  });
  return updated.count === 1 ? { opened: true, expiresAt } : { opened: false };
}

export async function attachChatGameQuestionMessage(roundId, questionMessageId, db = prisma) {
  const updated = await db.chatGameRound.updateMany({
    where: {
      id: roundId,
      questionMessageId: null,
      OR: [
        { status: 'OPEN', activeSlot: ACTIVE_SLOT },
        { status: { in: ['WON', 'EXPIRED'] }, activeSlot: null },
      ],
    },
    data: { questionMessageId },
  });
  return updated.count === 1;
}

export async function cancelChatGameRound({ roundId, config, now = new Date(), random = Math.random, db = prisma }) {
  return db.$transaction(async (tx) => {
    const round = await tx.chatGameRound.findFirst({ where: { id: roundId, status: 'PENDING', activeSlot: ACTIVE_SLOT } });
    if (!round) return false;
    const updated = await tx.chatGameRound.updateMany({
      where: { id: roundId, status: 'PENDING', activeSlot: ACTIVE_SLOT },
      data: { status: 'CANCELLED', activeSlot: null, closedAt: now },
    });
    if (!updated.count) return false;
    await scheduleNextQuestion(tx, { guildId: round.guildId, channelId: round.channelId, config: normalizeChatLevelConfig(config), now, random });
    return true;
  });
}

export async function expireDueChatGameRounds({ guildId, channelId, config, now = new Date(), random = Math.random, db = prisma }) {
  const expired = await db.chatGameRound.findMany({
    where: { guildId, channelId, status: 'OPEN', activeSlot: ACTIVE_SLOT, expiresAt: { lte: now } }, orderBy: { expiresAt: 'asc' }, take: 10,
  });
  const results = [];
  for (const round of expired) {
    const result = await db.$transaction(async (tx) => {
      const updated = await tx.chatGameRound.updateMany({
        where: { id: round.id, status: 'OPEN', activeSlot: ACTIVE_SLOT, expiresAt: { lte: now } },
        data: { status: 'EXPIRED', activeSlot: null, closedAt: now },
      });
      if (!updated.count) return null;
      await scheduleNextQuestion(tx, { guildId, channelId, config: normalizeChatLevelConfig(config), now, random });
      return { ...round, status: 'EXPIRED', closedAt: now };
    });
    if (result) results.push(result);
  }
  return results;
}

/**
 * Atomically records an answer and grants a single winner the ChatGames XP bonus.
 * The first transaction to change OPEN -> WON is the winner; all other correct
 * messages are retained as attempts but cannot receive XP.
 */
export async function claimChatGameAnswer({
  guildId, channelId, userId, messageId, content, messageCreatedAt = new Date(), memberRoleIds = [], config,
  now = new Date(), random = Math.random, db = prisma,
}) {
  const normalizedConfig = normalizeChatLevelConfig(config);
  const games = normalizedConfig.chatGames;
  if (!games.enabled) return { handled: false, reason: 'disabled' };
  validDiscordId(guildId, 'Guild ID');
  validDiscordId(channelId, 'Channel ID');
  validDiscordId(userId, 'User ID');
  validDiscordId(messageId, 'Message ID');
  if (games.requireVerifiedRole && normalizedConfig.requiredVerifiedRoleIds.length
    && !normalizedConfig.requiredVerifiedRoleIds.some((id) => memberRoleIds.includes(id))) return { handled: false, reason: 'role' };

  const answer = normalizeChatGameAnswer(content);
  if (!answer) return { handled: false, reason: 'empty' };
  const answerAt = safeDate(messageCreatedAt, now);

  return withChatAwardQueue(guildId, userId, async () => {
    try {
      return await db.$transaction(async (tx) => {
        const round = await tx.chatGameRound.findFirst({
          where: { guildId, channelId, status: 'OPEN', activeSlot: ACTIVE_SLOT }, orderBy: { openedAt: 'desc' },
        });
        if (!round) return { handled: false, reason: 'no_round' };
        const duplicate = await tx.chatGameAnswerAttempt.findUnique({ where: { guildId_messageId: { guildId, messageId } } });
        if (duplicate) return { handled: true, won: false, reason: 'duplicate' };
        const openedAt = safeDate(round.openedAt, now);
        if (!round.expiresAt || answerAt < openedAt || answerAt >= round.expiresAt) return { handled: false, reason: 'outside_window' };

        const actionableWhere = {
          roundId: round.id,
          userId,
          messageCreatedAt: { lte: answerAt },
          outcome: { notIn: ['RATE_LIMITED', 'ATTEMPT_LIMITED'] },
        };
        const [actionableCount, latestActionable] = await Promise.all([
          tx.chatGameAnswerAttempt.count({ where: actionableWhere }),
          tx.chatGameAnswerAttempt.findFirst({ where: actionableWhere, orderBy: { messageCreatedAt: 'desc' } }),
        ]);
        let outcome = 'INCORRECT';
        if (actionableCount >= games.maxAttemptsPerUser) outcome = 'ATTEMPT_LIMITED';
        else if (latestActionable && answerAt.getTime() - latestActionable.messageCreatedAt.getTime() < games.attemptCooldownSeconds * 1000) outcome = 'RATE_LIMITED';
        else if (parseAnswerSpec(round.answerSpec).has(answer)) outcome = 'CORRECT';

        const attempt = await tx.chatGameAnswerAttempt.create({
          data: { roundId: round.id, guildId, channelId, userId, messageId, normalizedAnswer: answer, outcome, messageCreatedAt: answerAt },
        });
        if (outcome !== 'CORRECT') return { handled: true, won: false, reason: outcome.toLowerCase(), roundId: round.id };

        const responseMs = Math.max(0, answerAt.getTime() - openedAt.getTime());
        const claimed = await tx.chatGameRound.updateMany({
          where: { id: round.id, status: 'OPEN', activeSlot: ACTIVE_SLOT, expiresAt: { gt: answerAt } },
          data: {
            status: 'WON', activeSlot: null, closedAt: now, winnerUserId: userId, winnerMessageId: messageId,
            winnerMessageCreatedAt: answerAt, winnerResponseMs: responseMs,
          },
        });
        if (!claimed.count) {
          await tx.chatGameAnswerAttempt.update({ where: { id: attempt.id }, data: { outcome: 'TOO_LATE' } });
          return { handled: true, won: false, reason: 'too_late', roundId: round.id };
        }

        await tx.chatGameWin.create({
          data: { roundId: round.id, guildId, userId, category: round.category, responseMs, bonusExperience: round.bonusExperience, answeredAt: answerAt },
        });
        const stat = await tx.chatGamePlayerStat.upsert({
          where: { guildId_userId: { guildId, userId } },
          create: { guildId, userId, wins: 1, totalResponseMs: responseMs, fastestResponseMs: responseMs, lastWinAt: now },
          update: {
            wins: { increment: 1 }, totalResponseMs: { increment: responseMs },
            lastWinAt: now,
          },
        });
        if (stat.fastestResponseMs === null || responseMs < stat.fastestResponseMs) {
          await tx.chatGamePlayerStat.update({
            where: { guildId_userId: { guildId, userId } }, data: { fastestResponseMs: responseMs },
          });
        }
        const reward = await grantChatBonusExperienceInTransaction(tx, {
          guildId, userId, experience: round.bonusExperience, config: normalizedConfig,
        });
        await scheduleNextQuestion(tx, { guildId, channelId, config: normalizedConfig, now, random });
        return { handled: true, won: true, round: { ...round, responseMs }, reward };
      });
    } catch (error) {
      if (isUniqueError(error)) return { handled: true, won: false, reason: 'duplicate' };
      throw error;
    }
  });
}

export async function getChatGameLeaderboard(guildId, limit = 10, db = prisma) {
  validDiscordId(guildId, 'Guild ID');
  const take = Math.min(20, Math.max(1, Number(limit) || 10));
  const rows = await db.chatGamePlayerStat.findMany({
    where: { guildId, fastestResponseMs: { not: null } },
    orderBy: [
      { fastestResponseMs: 'asc' }, { wins: 'desc' }, { totalResponseMs: 'asc' }, { lastWinAt: 'asc' }, { id: 'asc' },
    ],
    take,
  });
  return rows.map((row, index) => ({
    ...row, position: index + 1,
    averageResponseMs: row.wins ? Math.round(row.totalResponseMs / row.wins) : null,
  }));
}

export async function getChatGameProfile(guildId, userId, db = prisma) {
  validDiscordId(guildId, 'Guild ID');
  validDiscordId(userId, 'User ID');
  const profile = await db.chatGamePlayerStat.findUnique({ where: { guildId_userId: { guildId, userId } } });
  if (!profile) return null;
  const wins = await db.chatGameWin.findMany({
    where: { guildId, userId }, orderBy: { answeredAt: 'desc' }, take: 5, select: { category: true, responseMs: true, answeredAt: true },
  });
  return { ...profile, averageResponseMs: profile.wins ? Math.round(profile.totalResponseMs / profile.wins) : null, recentWins: wins };
}

export function chatGameAnswerForDisplay(round) {
  try {
    const { displayAnswer } = JSON.parse(round?.answerSpec || '{}');
    if (typeof displayAnswer === 'string' && displayAnswer.trim()) return displayAnswer;
  } catch { /* Legacy or malformed answer specs use the canonical fallback. */ }
  return [...parseAnswerSpec(round?.answerSpec)][0] || 'Không xác định';
}

export async function cancelStaleChatGameRounds({ guildId, channelId = null, config, now = new Date(), random = Math.random, db = prisma }) {
  const normalizedConfig = config ? normalizeChatLevelConfig(config) : null;
  const rounds = await db.chatGameRound.findMany({
    where: {
      guildId, activeSlot: ACTIVE_SLOT,
      ...(channelId ? { channelId: { not: channelId } } : {}),
      status: { in: ['PENDING', 'OPEN'] },
    },
    select: { id: true, guildId: true, channelId: true }, take: 100,
  });
  let count = 0;
  for (const round of rounds) {
    const result = await db.$transaction(async (tx) => {
      const updated = await tx.chatGameRound.updateMany({
        where: { id: round.id, activeSlot: ACTIVE_SLOT, status: { in: ['PENDING', 'OPEN'] } },
        data: { status: 'CANCELLED', activeSlot: null, closedAt: now },
      });
      if (updated.count && normalizedConfig) {
        await scheduleNextQuestion(tx, { guildId: round.guildId, channelId: round.channelId, config: normalizedConfig, now, random });
      }
      return updated;
    });
    count += result.count;
  }
  return count;
}
export async function getChatGameOpenRoundsNeedingMessage(guildId, channelId, db = prisma) {
  return db.chatGameRound.findMany({
    where: {
      guildId, channelId, questionMessageId: null,
      OR: [
        { status: 'OPEN', activeSlot: ACTIVE_SLOT },
        { status: { in: ['WON', 'EXPIRED'] }, activeSlot: null, presentationUpdatedAt: null },
      ],
    },
    orderBy: { openedAt: 'asc' }, take: 3,
  });
}
export async function getChatGameRoundsNeedingPresentation(guildId, channelId, db = prisma) {
  return db.chatGameRound.findMany({
    where: {
      guildId, channelId, status: { in: ['WON', 'EXPIRED'] },
      presentationUpdatedAt: null, questionMessageId: { not: null },
    },
    orderBy: { closedAt: 'asc' }, take: 10,
  });
}
export async function markChatGamePresentationUpdated(roundId, now = new Date(), db = prisma) {
  await db.chatGameRound.updateMany({
    where: { id: roundId, status: { in: ['WON', 'EXPIRED', 'CANCELLED'] } }, data: { presentationUpdatedAt: now },
  });
}
