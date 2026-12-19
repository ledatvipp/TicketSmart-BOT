-- CreateTable: Suggestion
CREATE TABLE "Suggestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'SUGGESTION',
    "cluster" TEXT NOT NULL DEFAULT 'Toàn Server',
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorAvatar" TEXT,
    "minecraftName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "upvotes" INTEGER NOT NULL DEFAULT 0,
    "downvotes" INTEGER NOT NULL DEFAULT 0,
    "rewardExperience" INTEGER NOT NULL DEFAULT 0,
    "rewardSpins" INTEGER NOT NULL DEFAULT 0,
    "rewardNote" TEXT,
    "adminNote" TEXT,
    "reviewerId" TEXT,
    "reviewerName" TEXT,
    "reviewedAt" DATETIME,
    "discordChannelId" TEXT,
    "discordMessageId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable: SuggestionVote
CREATE TABLE "SuggestionVote" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suggestionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" TEXT,
    "voteType" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SuggestionVote_suggestionId_fkey" FOREIGN KEY ("suggestionId") REFERENCES "Suggestion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable: Giftcode
CREATE TABLE "Giftcode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "cluster" TEXT NOT NULL DEFAULT 'Toàn Server',
    "maxUses" INTEGER NOT NULL DEFAULT 50,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "rewardExperience" INTEGER NOT NULL DEFAULT 100,
    "rewardSpins" INTEGER NOT NULL DEFAULT 0,
    "rewardCommand" TEXT,
    "requiredRoleId" TEXT,
    "minChatLevel" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "discordChannelId" TEXT,
    "discordMessageId" TEXT,
    "creatorId" TEXT NOT NULL,
    "creatorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable: GiftcodeRedemption
CREATE TABLE "GiftcodeRedemption" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "giftcodeId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "minecraftName" TEXT NOT NULL,
    "awardedExperience" INTEGER NOT NULL DEFAULT 0,
    "awardedSpins" INTEGER NOT NULL DEFAULT 0,
    "redeemedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GiftcodeRedemption_giftcodeId_fkey" FOREIGN KEY ("giftcodeId") REFERENCES "Giftcode" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Suggestion_guildId_status_createdAt_idx" ON "Suggestion"("guildId", "status", "createdAt");
CREATE INDEX "Suggestion_guildId_type_status_idx" ON "Suggestion"("guildId", "type", "status");
CREATE INDEX "Suggestion_authorId_createdAt_idx" ON "Suggestion"("authorId", "createdAt");
CREATE INDEX "Suggestion_upvotes_createdAt_idx" ON "Suggestion"("upvotes", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SuggestionVote_suggestionId_userId_key" ON "SuggestionVote"("suggestionId", "userId");
CREATE INDEX "SuggestionVote_suggestionId_voteType_idx" ON "SuggestionVote"("suggestionId", "voteType");
CREATE INDEX "SuggestionVote_userId_idx" ON "SuggestionVote"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Giftcode_code_key" ON "Giftcode"("code");
CREATE INDEX "Giftcode_guildId_status_createdAt_idx" ON "Giftcode"("guildId", "status", "createdAt");
CREATE INDEX "Giftcode_code_idx" ON "Giftcode"("code");
CREATE INDEX "Giftcode_expiresAt_idx" ON "Giftcode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "GiftcodeRedemption_giftcodeId_userId_key" ON "GiftcodeRedemption"("giftcodeId", "userId");
CREATE INDEX "GiftcodeRedemption_giftcodeId_redeemedAt_idx" ON "GiftcodeRedemption"("giftcodeId", "redeemedAt");
CREATE INDEX "GiftcodeRedemption_guildId_userId_redeemedAt_idx" ON "GiftcodeRedemption"("guildId", "userId", "redeemedAt");
