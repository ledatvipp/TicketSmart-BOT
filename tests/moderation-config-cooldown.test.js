import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MODERATION_DEFAULTS, normalizeModerationConfig } from '../src/moderation/config.js';

test('normalizes unverifiedChatCooldownEnabled and unverifiedChatCooldownSeconds safely within bounds', () => {
  assert.equal(MODERATION_DEFAULTS.unverifiedChatCooldownEnabled, true);
  assert.equal(MODERATION_DEFAULTS.unverifiedChatCooldownSeconds, 15);

  const defaults = normalizeModerationConfig({});
  assert.equal(defaults.unverifiedChatCooldownEnabled, true);
  assert.equal(defaults.unverifiedChatCooldownSeconds, 15);

  const custom = normalizeModerationConfig({
    unverifiedChatCooldownEnabled: false,
    unverifiedChatCooldownSeconds: 30,
  });
  assert.equal(custom.unverifiedChatCooldownEnabled, false);
  assert.equal(custom.unverifiedChatCooldownSeconds, 30);

  const zeroDisabled = normalizeModerationConfig({ unverifiedChatCooldownSeconds: 0 });
  assert.equal(zeroDisabled.unverifiedChatCooldownSeconds, 0);

  // Invalid / out-of-range values fall back safely to default 15s and true
  for (const bad of [-1, 301, 15.5, '30', null, NaN]) {
    const out = normalizeModerationConfig({
      unverifiedChatCooldownEnabled: 'yes',
      unverifiedChatCooldownSeconds: bad,
    });
    assert.equal(out.unverifiedChatCooldownEnabled, true);
    assert.equal(out.unverifiedChatCooldownSeconds, 15);
  }
});

test('wires unverified cooldown initialization and Watchdog controls consistently across sources', () => {
  const watchdogSrc = readFileSync(new URL('../src/bot/handlers/chatWatchdogHandler.js', import.meta.url), 'utf8');
  const apiSrc = readFileSync(new URL('../src/api/index.js', import.meta.url), 'utf8');
  const presentationSrc = readFileSync(new URL('../src/bot/ui/control-presentation.js', import.meta.url), 'utf8');
  const interactionSrc = readFileSync(new URL('../src/bot/handlers/controlInteractionHandler.js', import.meta.url), 'utf8');

  assert.match(watchdogSrc, /DEFAULT_VERIFIED_ROLE_ID = '1543196526946291783'/);
  assert.match(watchdogSrc, /MAIN_CHAT_CHANNEL_ID = '1509925929722445864'/);
  assert.match(watchdogSrc, /enforceUnverifiedChatCooldown/);
  assert.match(apiSrc, /needsUnverifiedCooldownInit/);
  assert.match(presentationSrc, /control_watchdog_toggle_unverified_cooldown/);
  assert.match(interactionSrc, /control_watchdog_toggle_unverified_cooldown/);
});
