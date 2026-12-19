ALTER TABLE "GuildConfig" ADD COLUMN "miniMaxModel" TEXT NOT NULL DEFAULT 'MiniMax-M3';
ALTER TABLE "GuildConfig" ADD COLUMN "miniMaxThinkingEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GuildConfig" ADD COLUMN "miniMaxMaxCompletionTokens" INTEGER NOT NULL DEFAULT 4096;
ALTER TABLE "GuildConfig" ADD COLUMN "aiChatConfig" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "GuildConfig" ADD COLUMN "conversationLearningConfig" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "GuildConfig" ADD COLUMN "moderationConfig" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "SmartConversation" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'support';
DROP INDEX "SmartConversation_guildId_channelId_userId_key";
CREATE UNIQUE INDEX "SmartConversation_guildId_channelId_userId_purpose_key" ON "SmartConversation"("guildId", "channelId", "userId", "purpose");
ALTER TABLE "KnowledgeReview" ADD COLUMN "publicationConfirmed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "KnowledgeReview" ADD COLUMN "candidateFingerprint" TEXT NOT NULL DEFAULT '';

CREATE TABLE "AiUsageCounter" (
 "id" TEXT NOT NULL PRIMARY KEY, "guildId" TEXT NOT NULL, "provider" TEXT NOT NULL,
 "model" TEXT NOT NULL, "purpose" TEXT NOT NULL, "requests" INTEGER NOT NULL DEFAULT 0,
 "failures" INTEGER NOT NULL DEFAULT 0, "inputTokens" INTEGER NOT NULL DEFAULT 0,
 "outputTokens" INTEGER NOT NULL DEFAULT 0, "reasoningTokens" INTEGER NOT NULL DEFAULT 0,
 "lastError" TEXT, "lastRequestAt" DATETIME, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "AiUsageCounter_guildId_provider_model_purpose_key" ON "AiUsageCounter"("guildId", "provider", "model", "purpose");

CREATE TABLE "ModerationCase" (
 "id" TEXT NOT NULL PRIMARY KEY, "dedupeKey" TEXT NOT NULL, "guildId" TEXT NOT NULL,
 "channelId" TEXT NOT NULL, "userId" TEXT NOT NULL, "sourceMessageId" TEXT,
 "origin" TEXT NOT NULL DEFAULT 'AUTOMATIC', "category" TEXT NOT NULL,
 "confidence" REAL NOT NULL DEFAULT 0, "status" TEXT NOT NULL DEFAULT 'PENDING',
 "evidence" TEXT NOT NULL DEFAULT '[]', "messageIds" TEXT NOT NULL DEFAULT '[]', "reason" TEXT NOT NULL DEFAULT '',
 "provider" TEXT, "model" TEXT, "actorId" TEXT, "reviewerId" TEXT, "reviewReason" TEXT,
 "policyVersion" INTEGER NOT NULL DEFAULT 1, "lastObservedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL,
 "reminderDeliveredAt" DATETIME, "timeoutUntil" DATETIME, "expiresAt" DATETIME
);
CREATE UNIQUE INDEX "ModerationCase_dedupeKey_key" ON "ModerationCase"("dedupeKey");
CREATE INDEX "ModerationCase_guildId_userId_status_createdAt_idx" ON "ModerationCase"("guildId", "userId", "status", "createdAt");
CREATE INDEX "ModerationCase_guildId_channelId_createdAt_idx" ON "ModerationCase"("guildId", "channelId", "createdAt");
CREATE INDEX "ModerationCase_createdAt_idx" ON "ModerationCase"("createdAt");
CREATE TABLE "ModerationSlowmodeState" (
 "id" TEXT NOT NULL PRIMARY KEY, "guildId" TEXT NOT NULL, "channelId" TEXT NOT NULL,
 "originalDelay" INTEGER NOT NULL, "appliedDelay" INTEGER NOT NULL, "expiresAt" DATETIME NOT NULL,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ModerationSlowmodeState_guildId_channelId_key" ON "ModerationSlowmodeState"("guildId", "channelId");
CREATE INDEX "ModerationSlowmodeState_expiresAt_idx" ON "ModerationSlowmodeState"("expiresAt");
