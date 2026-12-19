import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classifyWithRules } from '../src/intelligence/ruleEngine.js';
import { normalizeText } from '../src/intelligence/text.js';

function isSupportQuestionLocalMatch(content, handlerSrc) {
  // Verify exact rule-score behavior seen on 'sv 10mem' stays below tightened 0.68 bar
  const classified = classifyWithRules(content);
  assert.ok(handlerSrc.includes('classified.confidence >= 0.68'));
  return (classified.key !== 'UNKNOWN_SUPPORT' && classified.confidence >= 0.68)
    || /\b(ho tro|giup voi|giup minh|bi loi|khong vao duoc|lam sao de|cach nao|lenh gi|nap the|nap tien|tao ticket)\b/.test(normalizeText(content));
}

test('casual server chat like "sv 10mem" stays well below support-question trigger threshold', () => {
  const handlerSrc = readFileSync(new URL('../src/bot/handlers/ai-support-handler.js', import.meta.url), 'utf8');
  for (const casual of ['sv 10mem', 'server dong vui qua', 'choi minecraft thoi mn', 'may chu nay muot']) {
    assert.equal(isSupportQuestionLocalMatch(casual, handlerSrc), false, `Expected casual chat ignored: ${casual}`);
  }
  assert.equal(isSupportQuestionLocalMatch('làm sao để tạo ticket nạp thẻ?', handlerSrc), true);
});

test('disables unprompted Smart Assistant clarification spam in public chat across API, config, and handlers', () => {
  const apiSrc = readFileSync(new URL('../src/api/index.js', import.meta.url), 'utf8');
  const controllerSrc = readFileSync(new URL('../src/api/controllers/configController.js', import.meta.url), 'utf8');
  const aiHandlerSrc = readFileSync(new URL('../src/bot/handlers/ai-support-handler.js', import.meta.url), 'utf8');
  const smartMsgSrc = readFileSync(new URL('../src/bot/handlers/smartMessageHandler.js', import.meta.url), 'utf8');

  assert.match(apiSrc, /dataUpdate\.smartSupportEnabled = false/);
  assert.match(apiSrc, /dataUpdate\.smartMentionOnly = true/);
  assert.match(apiSrc, /dataUpdate\.smartClarificationEnabled = false/);

  assert.match(controllerSrc, /smartSupportEnabled:\s*false/);
  assert.match(controllerSrc, /smartMentionOnly:\s*true/);
  assert.match(controllerSrc, /smartClarificationEnabled:\s*false/);

  assert.match(aiHandlerSrc, /!cfg\.smartMentionOnly \|\| mentioned/);
  assert.match(smartMsgSrc, /!mentioned && \(awaitingCluster \|\| intent\.needsClarification \|\| intent\.key === 'UNKNOWN_SUPPORT'\)/);
  assert.match(smartMsgSrc, /!mentioned && !combinedMetadata\.evidenceSufficient && !combinedMetadata\.answerAiUsed/);
});
