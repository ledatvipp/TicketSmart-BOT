import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isSafeLearnedPattern } from '../src/moderation/config.js';
import { looksLikeOfficialServerMention } from '../src/moderation/policy.js';

const SKYFREE_CHANNEL_ID = '1577984230083002468';

test('recognizes SkyFree as an official IS7MC cluster across moderation policy and learned-pattern guards', () => {
  assert.equal(looksLikeOfficialServerMention('vào cụm skyfree chơi chung đi mọi người'), true);
  assert.equal(looksLikeOfficialServerMention('đang cày ở cụm SkyFree nè'), true);
  assert.equal(isSafeLearnedPattern('cụm skyfree lag quá', 'toxic', 0.98), false);
  assert.equal(isSafeLearnedPattern('qua skyfree đi', 'spam', 0.99), false);
});

test('registers #cʜᴀᴛ﹒skyfree ID and SkyFree metadata across bot, API, AI classifier, FAQ, and changelog sources', () => {
  const watchdogSrc = readFileSync(new URL('../src/bot/handlers/chatWatchdogHandler.js', import.meta.url), 'utf8');
  const apiSrc = readFileSync(new URL('../src/api/index.js', import.meta.url), 'utf8');
  const classifierSrc = readFileSync(new URL('../src/intelligence/aiWatchdogClassifier.js', import.meta.url), 'utf8');
  const serverIpSrc = readFileSync(new URL('../src/bot/handlers/serverIpHandler.js', import.meta.url), 'utf8');
  const changelogSrc = readFileSync(new URL('../src/bot/services/changelogStudioService.js', import.meta.url), 'utf8');

  assert.match(watchdogSrc, new RegExp(`'${SKYFREE_CHANNEL_ID}'`));
  assert.match(apiSrc, new RegExp(`'${SKYFREE_CHANNEL_ID}'`));
  assert.ok(apiSrc.includes('hasMissingDefaultChannel'), 'startup sync should detect newly added default channels even if current length >= defaults');
  assert.match(classifierSrc, /SkyFree/);
  assert.match(serverIpSrc, /SkyFree/);
  assert.match(changelogSrc, /'SkyFree'/);
});
