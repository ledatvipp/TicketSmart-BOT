import { prisma } from '../../lib/db.js';
import { encryptSecret } from '../../lib/secrets.js';
import { logAudit } from '../../lib/audit.js';
import { getAiRuntimeSnapshot, getAiUsageSnapshot } from '../../intelligence/aiRuntime.js';
import { requestAiCompletion } from '../../intelligence/ai-completion.js';
import { clearAiProviderCredentialCache, fetchMiniMaxCodingPlanQuota, getAiProviderStatus, providerKeyMeta, resolveAiProviderRuntime, validateAiProvider, validateProviderApiKey, validateProviderModel } from '../../intelligence/aiProvider.js';
import { ValidationError } from '../security/validation.js';
import { getSystemLiveContextDetails } from '../../intelligence/system-context.js';
import { aiCacheIdentity } from '../../intelligence/aiProvider.js';
import { ASSISTANCE_LIMITS, digest, economicalConfig, prepareAssistanceInput, runAssistance } from '../../intelligence/assistance-budget.js';
import { performSystemAudit, diagnoseSingleTicket } from '../../intelligence/system-diagnostics.js';
import { getFullDatabaseOverview, getTableSampleData } from '../../intelligence/database-inspector.js';

function guildIdOrThrow() {
  const guildId = String(process.env.GUILD_ID || '').trim();
  if (!guildId) throw new ValidationError('GUILD_ID chưa cấu hình');
  return guildId;
}
async function currentConfig() { return prisma.guildConfig.findUnique({ where: { guildId: guildIdOrThrow() } }); }
function requestedProvider(req, legacy = false) {
  try { return validateAiProvider(legacy ? 'openrouter' : req.params?.provider || 'openrouter'); }
  catch (error) { throw new ValidationError(error.message); }
}
function validatedKey(value, provider) {
  try { return validateProviderApiKey(value, provider); }
  catch (error) { throw new ValidationError(error.message); }
}
function candidateConfig(config, req, provider) {
  const candidate = { ...config, aiProvider: provider };
  if (req.body?.model !== undefined && String(req.body.model || '').trim()) {
    try { candidate[provider === 'minimax' ? 'miniMaxModel' : 'openRouterModel'] = validateProviderModel(req.body.model); }
    catch (error) { throw new ValidationError(error.message); }
  }
  return candidate;
}
function sendSafeError(res, error, provider, action) {
  const status = Number(error?.status) || error.statusCode || 502;
  const label = provider === 'minimax' ? 'MiniMax' : 'OpenRouter';
  const message = error instanceof ValidationError || error.statusCode < 500 ? error.message
    : status === 401 || status === 403 ? `${label} API key không hợp lệ hoặc không có quyền dùng model`
    : status === 402 ? `${label} account không đủ credit cho model đã chọn`
    : status === 429 ? `${label} đang giới hạn yêu cầu. Vui lòng thử lại sau.`
    : status === 400 ? `${label} từ chối tham số hoặc Model ID không hợp lệ. Vui lòng kiểm tra lại tên model.`
    : `${label} không trả về phản hồi hợp lệ. Vui lòng kiểm tra model và thử lại.`;
  res.status(status >= 400 && status < 600 ? status : 502).json({ success: false, message, code: `${provider.toUpperCase()}_${action}_FAILED` });
}
export async function getAiProvider(req, res) {
  try {
    const cfg = (await currentConfig()) || {};
    const [status, miniMaxQuota] = await Promise.all([
      getAiProviderStatus(cfg),
      fetchMiniMaxCodingPlanQuota(cfg),
    ]);
    const runtime = getAiRuntimeSnapshot().filter((row) => /^(openrouter|minimax)-/.test(row.service));
    const counters = await prisma.aiUsageCounter.findMany({ where: { guildId: guildIdOrThrow() }, orderBy: { updatedAt: 'desc' } });
    res.json({ success: true, data: { ...status, miniMaxQuota, runtime, tokenUsage: counters.map(row => ({ ...row, totalTokens: row.inputTokens + row.outputTokens })), sessionTokenUsage: getAiUsageSnapshot() } });
  } catch (error) { res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Không đọc được cấu hình AI provider' }); }
}
async function saveKey(req, res, legacy = false) {
  let provider = 'openrouter';
  try {
    provider = requestedProvider(req, legacy);
    const guildId = guildIdOrThrow();
    const apiKey = validatedKey(req.body?.apiKey, provider);
    const meta = providerKeyMeta(apiKey, provider);
    const apiKeyCiphertext = encryptSecret(apiKey);
    await prisma.aiProviderCredential.upsert({
      where: { guildId_provider: { guildId, provider } },
      update: { apiKeyCiphertext, ...meta, lastTestedAt: null, lastTestStatus: null },
      create: { guildId, provider, apiKeyCiphertext, ...meta },
    });
    clearAiProviderCredentialCache(provider, guildId);
    await logAudit({ action: `config.ai.${provider}_key.update`, actorId: req.user.discordId, actorName: req.user.username, metadata: { provider, keyHint: meta.keyHint, fingerprint: meta.keyFingerprint } });
    res.json({ success: true, data: await getAiProviderStatus((await currentConfig()) || {}) });
  } catch (error) { sendSafeError(res, error, provider, 'KEY_UPDATE'); }
}
async function removeKey(req, res, legacy = false) {
  let provider = 'openrouter';
  try {
    provider = requestedProvider(req, legacy);
    const guildId = guildIdOrThrow();
    const removed = await prisma.aiProviderCredential.deleteMany({ where: { guildId, provider } });
    clearAiProviderCredentialCache(provider, guildId);
    await logAudit({ action: `config.ai.${provider}_key.delete`, actorId: req.user.discordId, actorName: req.user.username, metadata: { provider, removed: removed.count } });
    res.json({ success: true, data: await getAiProviderStatus((await currentConfig()) || {}) });
  } catch (error) { sendSafeError(res, error, provider, 'KEY_DELETE'); }
}
async function runCompletion(req, res, { legacy = false, playground = false } = {}) {
  let provider = 'openrouter';
  let runtime = null;
  const guildId = String(process.env.GUILD_ID || '').trim();
  try {
    provider = requestedProvider(req, legacy);
    const selectedConfig = candidateConfig((await currentConfig()) || {}, req, provider);
    const isVerifiedBotTest = !playground && req.authKind === 'bot' && req.user?.claimedAdmin === true;
    if (selectedConfig.aiAdminOnly !== false && !isVerifiedBotTest && (req.user?.role !== 'ADMIN' || req.user?.authKind === 'bot')) throw Object.assign(new Error('AI chỉ dành cho tài khoản ADMIN'), { statusCode: 403 });
    const config = playground ? economicalConfig(selectedConfig) : selectedConfig;
    const overrideApiKey = req.body?.apiKey ? validatedKey(req.body.apiKey, provider) : '';
    let messages = [];
    if (playground && Array.isArray(req.body?.messages) && req.body.messages.length > 0) {
      messages = req.body.messages.slice(-6).filter(m => m && ['user', 'assistant'].includes(m.role)).map((m) => ({
        role: m.role,
        content: String(m.content || '').trim().slice(0, 2000),
      })).filter((m) => m.content.length > 0);
    }
    const lastUserMessage = messages.filter((m) => m.role === 'user').pop();
    const prompt = playground ? String(req.body?.prompt ?? lastUserMessage?.content ?? '').trim() : 'Return exactly the word OK.';
    if (!prompt) throw new ValidationError('Hãy nhập nội dung để thử AI');
    if (prompt.length > 2000) throw new ValidationError('AI Playground giới hạn 2.000 ký tự mỗi lần thử');
    runtime = await resolveAiProviderRuntime(config, { purpose: 'test', overrideApiKey });
    if (!runtime) throw new ValidationError(`Chưa có ${provider === 'minimax' ? 'MiniMax' : 'OpenRouter'} API key`);
    let input = { instructions: '', messages: [{ role: 'user', content: prompt }] };
    let tokenStats = { contextType: 'DEFAULT' };
    if (playground) {
      const details = await getSystemLiveContextDetails({ prompt, user: req.user, guildId });
      input = prepareAssistanceInput({ prompt, messages, instructions: req.body?.instructions, context: details.context });
      tokenStats = { contextType: details.contextType, inputBytes: input.inputBytes, estimatedInputTokens: input.estimatedInputTokens, outputTokenLimit: ASSISTANCE_LIMITS.outputTokens, historyMessages: input.historyMessages, contextBytes: details.contextBytes };
    }
    const execute = () => requestAiCompletion({
      config, purpose: playground ? 'admin-assistance' : 'test', adminInitiated: true, overrideApiKey, disableReasoning: playground,
      instructions: input.instructions, messages: input.messages,
      maxTokens: playground ? ASSISTANCE_LIMITS.outputTokens : (runtime.reasoningEnabled ? 2048 : 500),
      temperature: playground && req.body?.temperature !== undefined ? Math.max(0.01, Math.min(1.0, Number(req.body.temperature))) : 0.4,
      timeoutMs: 30000, retries: 0,
    });
    const result = playground ? await runAssistance({
      actorKey: `${guildId}:${req.user.discordId}`,
      cacheKey: digest({ identity: aiCacheIdentity(runtime, 'admin-assistance'), actor: req.user, input, temperature: req.body?.temperature }), execute,
    }) : await execute();
    if (playground) tokenStats.cacheHit = result.cacheHit;
    if (!playground && !/^ok[.!]*$/i.test(result.text.trim())) throw new Error('AI connectivity test không trả về OK');
    if (!playground && runtime.apiKeySource === 'dashboard' && !overrideApiKey) {
      await prisma.aiProviderCredential.updateMany({ where: { guildId, provider }, data: { lastTestedAt: new Date(), lastTestStatus: 'ok' } });
      clearAiProviderCredentialCache(provider, guildId);
    }
    await logAudit({ action: `config.ai.${provider}.${playground ? 'playground' : 'test'}`, actorId: req.user.discordId, actorName: req.user.username, metadata: { provider, requestedModel: result.requestedModel, modelUsed: result.modelUsed, source: runtime.apiKeySource, ok: true, promptLength: prompt.length, latencyMs: result.latencyMs, attempts: result.attempts, fallbackUsed: result.fallbackUsed, ...result.usage } });
    res.json({ success: true, data: { ok: true, provider, model: result.requestedModel, requestedModel: result.requestedModel, modelUsed: result.modelUsed, fallbackUsed: result.fallbackUsed, keySource: runtime.apiKeySource, response: result.text.slice(0, playground ? 10000 : 80), requestId: result.requestId, attempts: result.attempts, latencyMs: result.latencyMs, usage: result.usage, tokenStats } });
  } catch (error) {
    if (!playground && runtime?.apiKeySource === 'dashboard' && guildId && !req.body?.apiKey) {
      await prisma.aiProviderCredential.updateMany({ where: { guildId, provider }, data: { lastTestedAt: new Date(), lastTestStatus: 'error' } }).catch(() => {});
      clearAiProviderCredentialCache(provider, guildId);
    }
    sendSafeError(res, error, provider, playground ? 'PLAYGROUND' : 'TEST');
  }
}
export const setOpenRouterKey = (req, res) => saveKey(req, res, true);
export const deleteOpenRouterKey = (req, res) => removeKey(req, res, true);
export const testOpenRouter = (req, res) => runCompletion(req, res, { legacy: true });
export const playgroundOpenRouter = (req, res) => runCompletion(req, res, { legacy: true, playground: true });
export const setProviderKey = (req, res) => saveKey(req, res);
export const deleteProviderKey = (req, res) => removeKey(req, res);
export const testProvider = (req, res) => runCompletion(req, res);
export const playgroundProvider = (req, res) => runCompletion(req, res, { playground: true });
export async function getSystemDiagnostics(req, res) {
  try {
    const audit = await performSystemAudit({ user: req.user });
    res.json({ success: true, data: audit });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Lỗi kiểm tra chẩn đoán hệ thống' });
  }
}

export async function getTicketDiagnostics(req, res) {
  try {
    const ticketNum = Number(req.params.ticketNum);
    if (!Number.isSafeInteger(ticketNum) || ticketNum < 1) {
      return res.status(400).json({ success: false, message: 'Số ticket không hợp lệ' });
    }
    const diag = await diagnoseSingleTicket(ticketNum, { user: req.user });
    if (!diag) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy ticket #' + ticketNum });
    }
    res.json({ success: true, data: diag });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Lỗi chẩn đoán ticket' });
  }
}

export async function getDatabaseStats(req, res) {
  try {
    const stats = await getFullDatabaseOverview({ user: req.user, guildId: guildIdOrThrow() });
    res.json({ success: true, data: stats });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Lỗi đọc thống kê database' });
  }
}

export async function getTableData(req, res) {
  try {
    const { tableName } = req.params;
    const limit = parseInt(req.query.limit || 5, 10);
    const data = await getTableSampleData(tableName, limit, { user: req.user, guildId: guildIdOrThrow() });
    res.json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Lỗi đọc bảng dữ liệu' });
  }
}
