// Aggregate operational counters only: no prompts, answers or user identities.
export async function recordPersistentAiUsage(runtime, usage = {}, error = null) {
  if (!runtime?.guildId) return;
  const count = value => Math.max(0, Math.min(2147483647, Math.floor(Number(value) || 0)));
  const inputTokens = count(usage.input_tokens ?? usage.prompt_tokens);
  const outputTokens = count(usage.output_tokens ?? usage.completion_tokens);
  const reasoningTokens = count(usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens);
  const lastError = error ? (error.status ? `HTTP_${count(error.status)}` : /^[A-Z_]{1,64}$/.test(error.code || '') ? error.code : 'AI_ERROR') : null;
  try {
    const { prisma } = await import('../lib/db.js');
    const identity = { guildId: runtime.guildId, provider: runtime.provider, model: runtime.model, purpose: runtime.purpose };
    await prisma.aiUsageCounter.upsert({
      where: { guildId_provider_model_purpose: identity },
      create: { ...identity, requests: 1, failures: error ? 1 : 0, inputTokens, outputTokens, reasoningTokens, lastError, lastRequestAt: new Date() },
      update: { requests: { increment: 1 }, failures: { increment: error ? 1 : 0 }, inputTokens: { increment: inputTokens }, outputTokens: { increment: outputTokens }, reasoningTokens: { increment: reasoningTokens }, lastError, lastRequestAt: new Date() },
    });
  } catch { console.warn('[AI USAGE] Không lưu được bộ đếm AI'); }
}
