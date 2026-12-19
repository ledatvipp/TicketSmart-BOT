import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CHAT_LEVEL_CONFIG,
  normalizeChatLevelConfig,
  experienceForNextLevel,
  normalizeChatContent,
  usefulCharacterCount,
  contentSimilarity,
  rewardSpinsForLevel,
  RANK_TIERS,
  getRankTier,
  calculateMemberMultiplier,
  calculateDailyChatStreak,
  experienceForChatMessage,
} from '../src/services/chatLevelService.js';
import * as levelCommand from '../src/bot/commands/level.js';

test('DEFAULT_CHAT_LEVEL_CONFIG chứa đầy đủ các thiết lập mở rộng', () => {
  assert.equal(DEFAULT_CHAT_LEVEL_CONFIG.globalXpMultiplier, 1.0);
  assert.deepEqual(DEFAULT_CHAT_LEVEL_CONFIG.roleMultipliers, []);
  assert.equal(DEFAULT_CHAT_LEVEL_CONFIG.streakBonusEnabled, true);
  assert.equal(DEFAULT_CHAT_LEVEL_CONFIG.xpPerMessage, 20);
});

test('normalizeChatLevelConfig chuẩn hóa và kiểm tra hợp lệ các hệ số mở rộng', () => {
  const custom = normalizeChatLevelConfig({
    globalXpMultiplier: 2.0,
    roleMultipliers: [
      { roleId: '123456789012345678', multiplier: 1.5 },
      { roleId: '987654321098765432', multiplier: 2.0 },
    ],
    streakBonusEnabled: true,
  });
  assert.equal(custom.globalXpMultiplier, 2.0);
  assert.equal(custom.roleMultipliers.length, 2);
  assert.equal(custom.roleMultipliers[0].multiplier, 1.5);
  assert.equal(custom.streakBonusEnabled, true);

  // Fallback an toàn khi truyền null/undefined
  const fallback = normalizeChatLevelConfig({});
  assert.equal(fallback.globalXpMultiplier, 1.0);
  assert.deepEqual(fallback.roleMultipliers, []);
});

test('experienceForNextLevel tính toán đường cong EXP chính xác theo cấp độ', () => {
  assert.equal(experienceForNextLevel(1), 100);
  assert.equal(experienceForNextLevel(2), 125);
  assert.equal(experienceForNextLevel(3), 150);
  assert.equal(experienceForNextLevel(10), 325);
  assert.throws(() => experienceForNextLevel(0), RangeError);
  assert.throws(() => experienceForNextLevel(-1), RangeError);
});

test('RANK_TIERS và getRankTier phân loại bậc danh hiệu chuẩn xác', () => {
  assert.equal(RANK_TIERS.length, 6);
  assert.equal(getRankTier(0).key, 'bronze');
  assert.equal(getRankTier(4).key, 'bronze');
  assert.equal(getRankTier(5).key, 'silver');
  assert.equal(getRankTier(14).key, 'silver');
  assert.equal(getRankTier(15).key, 'gold');
  assert.equal(getRankTier(29).key, 'gold');
  assert.equal(getRankTier(30).key, 'platinum');
  assert.equal(getRankTier(49).key, 'platinum');
  assert.equal(getRankTier(50).key, 'diamond');
  assert.equal(getRankTier(74).key, 'diamond');
  assert.equal(getRankTier(75).key, 'legend');
  assert.equal(getRankTier(100).key, 'legend');
});

test('calculateMemberMultiplier tính hệ số nhân cao nhất cho role và sự kiện', () => {
  const config = {
    globalXpMultiplier: 1.0,
    roleMultipliers: [
      { roleId: 'role_vip', multiplier: 1.2 },
      { roleId: 'role_booster', multiplier: 1.5 },
    ],
  };

  // Người dùng thường không có role bonus
  assert.equal(calculateMemberMultiplier([], config), 1.0);

  // Người dùng có 1 role VIP
  assert.equal(calculateMemberMultiplier(['role_vip'], config), 1.2);

  // Người dùng có cả role VIP và Booster -> lấy role cao nhất (1.5)
  assert.equal(calculateMemberMultiplier(['role_vip', 'role_booster'], config), 1.5);

  // Sự kiện x2 toàn server + role booster x1.5 -> 2.0 * 1.5 = 3.0
  config.globalXpMultiplier = 2.0;
  assert.equal(calculateMemberMultiplier(['role_booster'], config), 3.0);
});

test('calculateDailyChatStreak nhận biết chuỗi chat hàng ngày chính xác', () => {
  const now = new Date('2026-09-23T10:00:00Z');

  // Lần đầu chat
  const first = calculateDailyChatStreak(null, now);
  assert.equal(first.isNewDay, true);
  assert.equal(first.streakBonus, 0);

  // Chat lại sau 1 giờ (cùng ngày) -> không có streak bonus ngày mới
  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const sameDay = calculateDailyChatStreak(oneHourAgo, now);
  assert.equal(sameDay.isNewDay, false);
  assert.equal(sameDay.streakBonus, 0);

  // Chat sau 24 giờ (ngày hôm sau) -> nhận streak bonus +5 EXP
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const nextDay = calculateDailyChatStreak(yesterday, now);
  assert.equal(nextDay.isNewDay, true);
  assert.equal(nextDay.streakBonus, 5);

  // Chat sau 72 giờ (quá 48h gián đoạn) -> không tính streak
  const threeDaysAgo = new Date(now.getTime() - 72 * 60 * 60 * 1000);
  const brokenStreak = calculateDailyChatStreak(threeDaysAgo, now);
  assert.equal(brokenStreak.isNewDay, false);
  assert.equal(brokenStreak.streakBonus, 0);
});

test('experienceForChatMessage áp dụng hệ số nhân, lọc từ bậy và cộng streak bonus', () => {
  const config = {
    xpPerMessage: 20,
    profanityTerms: ['đm', 'fuck'],
    profanityXpMultiplier: 0.5,
    globalXpMultiplier: 1.0,
    roleMultipliers: [{ roleId: 'role_booster', multiplier: 1.5 }],
    streakBonusEnabled: true,
  };

  // Tin nhắn thông thường
  const normal = experienceForChatMessage(config, 'Xin chào mọi người chúc một ngày tốt lành');
  assert.equal(normal.moderated, false);
  assert.equal(normal.experienceGained, 20);

  // Tin nhắn có từ bậy -> bị giảm 50% EXP (20 * 0.5 = 10)
  const bad = experienceForChatMessage(config, 'Thằng này nói chuyện vcl đm bực mình');
  assert.equal(bad.moderated, true);
  assert.equal(bad.experienceGained, 10);

  // Tin nhắn từ Booster -> nhận 20 * 1.5 = 30 EXP
  const booster = experienceForChatMessage(config, 'Server hôm nay vui quá mọi người ơi', {
    memberRoleIds: ['role_booster'],
  });
  assert.equal(booster.moderated, false);
  assert.equal(booster.experienceGained, 30);

  // Tin nhắn ngày mới duy trì streak -> 20 + 5 = 25 EXP
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const streak = experienceForChatMessage(config, 'Chào buổi sáng cả nhà!', {
    lastAwardedAt: yesterday,
  });
  assert.equal(streak.streakBonus, 5);
  assert.equal(streak.experienceGained, 25);
});

test('normalizeChatContent và usefulCharacterCount loại bỏ link và chuẩn hóa ký tự', () => {
  assert.equal(normalizeChatContent('Xin   CHÀO https://discord.gg/abc !!!'), 'xin chao');
  assert.equal(usefulCharacterCount('Xin chào bạn!'), 10);
  assert.equal(usefulCharacterCount('     '), 0);
});

test('contentSimilarity phát hiện độ tương đồng giữa các tin nhắn', () => {
  assert.equal(contentSimilarity('chao buoi sang', 'chao buoi sang'), 1);
  assert.equal(contentSimilarity('chao buoi sang', 'chuc ngu ngon'), 0);
  assert.ok(contentSimilarity('chao buoi sang ban', 'chao buoi toi ban') > 0.4);
});

test('rewardSpinsForLevel trả về số lượt quay chính xác theo cấu hình và mốc level', () => {
  const config = {
    rewardSpins: 1,
    rewardMilestones: [
      { minLevel: 10, spins: 2 },
      { minLevel: 30, spins: 5 },
    ],
  };
  assert.equal(rewardSpinsForLevel(config, 5), 1);
  assert.equal(rewardSpinsForLevel(config, 10), 2);
  assert.equal(rewardSpinsForLevel(config, 25), 2);
  assert.equal(rewardSpinsForLevel(config, 30), 5);
  assert.equal(rewardSpinsForLevel(config, 50), 5);
});

test('level.js xuất hàm executePrefix cho lệnh prefix !level', () => {
  assert.equal(typeof levelCommand.executePrefix, 'function');
});
