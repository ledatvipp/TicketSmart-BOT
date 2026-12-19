import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CHAT_LEVEL_CONFIG, normalizeChatLevelConfig } from '../src/services/chatLevelService.js';
import {
  CHAT_GAME_CATEGORIES,
  chatGameAnswerForDisplay,
  createArithmeticQuestion,
  normalizeChatGameAnswer,
  randomGameDelayMs,
  selectChatGameQuestion,
} from '../src/services/chatGameService.js';

test('ChatGames defaults follow the requested reward and schedule', () => {
  const games = DEFAULT_CHAT_LEVEL_CONFIG.chatGames;
  assert.equal(games.intervalMinMinutes, 25);
  assert.equal(games.intervalMaxMinutes, 35);
  assert.equal(games.bonusExperienceMin, 50);
  assert.equal(games.bonusExperienceMax, 60);
  assert.deepEqual(games.categories, ['minecraft', 'vietnam', 'arithmetic']);
});

test('Numeric answers retain signs and decimal separators instead of matching a positive integer', () => {
  for (const value of ['-16', '+16', '1.6', '1,6', '-1.6', '- 16', '--16', '.16', '− 16', '(-16)', '**-16**', '–16']) {
    assert.equal(normalizeChatGameAnswer(value), value.replaceAll('−', '-'));
    assert.notEqual(normalizeChatGameAnswer(value), normalizeChatGameAnswer('16'));
  }
  assert.equal(normalizeChatGameAnswer(' −16 '), '-16');
  assert.equal(normalizeChatGameAnswer('１６'), '16');
});

test('Arithmetic selection avoids the full recent window even with a constant RNG', () => {
  const recent = [];
  for (let i = 0; i < 100; i += 1) {
    const question = selectChatGameQuestion({ categories: ['arithmetic'] }, recent, () => 0);
    assert.ok(!recent.includes(question.key));
    recent.unshift(question.key);
  }
  assert.equal(new Set(recent).size, 100);
});

function staticKeys(category) {
  const keys = [];
  for (let i = 0; i < 8; i += 1) keys.push(selectChatGameQuestion({ categories: [category] }, keys, () => 0).key);
  return keys;
}

test('An exhausted static category yields to an unseen enabled category', () => {
  const recent = staticKeys('minecraft');
  const question = selectChatGameQuestion({ categories: ['minecraft', 'vietnam'] }, recent, () => 0);
  assert.equal(question.category, 'vietnam');
  assert.ok(!recent.includes(question.key));
});

test('Exhausted static categories reuse the globally least recently asked question', () => {
  const recent = [...staticKeys('minecraft'), ...staticKeys('vietnam')];
  const question = selectChatGameQuestion({ categories: ['minecraft', 'vietnam'] }, recent, () => 0);
  assert.equal(question.key, recent.at(-1));
});

test('Answer display prefers Vietnamese presentation and supports legacy answer specs', () => {
  assert.equal(chatGameAnswerForDisplay({ answerSpec: JSON.stringify({ answers: ['ha noi'], displayAnswer: 'Hà Nội' }) }), 'Hà Nội');
  assert.equal(chatGameAnswerForDisplay({ answerSpec: JSON.stringify({ answers: ['Hà Nội'] }) }), 'ha noi');
  assert.equal(chatGameAnswerForDisplay({ answerSpec: '{broken' }), 'Không xác định');
});

test('ChatGames config validates ranges and preserves safe defaults', () => {
  const config = normalizeChatLevelConfig({
    chatGames: { enabled: true, intervalMinMinutes: 25, intervalMaxMinutes: 35, bonusExperienceMin: 50, bonusExperienceMax: 60 },
  });
  assert.equal(config.chatGames.enabled, true);
  assert.equal(config.chatGames.answerWindowSeconds, 60);
  assert.throws(() => normalizeChatLevelConfig({ chatGames: { intervalMinMinutes: 40, intervalMaxMinutes: 20 } }));
  assert.throws(() => normalizeChatLevelConfig({ chatGames: { categories: ['not-a-category'] } }));
});

test('ChatGames normalizes Vietnamese answers consistently', () => {
  assert.equal(normalizeChatGameAnswer('  Đà   Nẵng! '), 'da nang');
  assert.equal(normalizeChatGameAnswer('HẮC-diện_thạch'), 'hac dien thach');
});

test('Arithmetic questions are deterministic and have canonical numeric answers', () => {
  const question = createArithmeticQuestion(() => 0.25);
  assert.match(question.question, /\*\*/);
  assert.equal(question.answers.length, 1);
  assert.match(question.answers[0], /^\d+$/);
});

test('Question selection supplies valid categories and avoids a recent static key', () => {
  const config = { categories: ['minecraft'], noRepeatWindow: 10 };
  const first = selectChatGameQuestion(config, [], () => 0);
  const next = selectChatGameQuestion(config, [first.key], () => 0);
  assert.equal(first.category, 'minecraft');
  assert.notEqual(first.key, next.key);
  assert.ok(CHAT_GAME_CATEGORIES[first.category]);
});

test('Random game delay stays within configured minute bounds', () => {
  const games = { intervalMinMinutes: 25, intervalMaxMinutes: 35 };
  assert.equal(randomGameDelayMs(games, () => 0), 25 * 60_000);
  assert.equal(randomGameDelayMs(games, () => 0.999999), 35 * 60_000);
});
