-- Durable ChatGames rounds, attempts and fastest-answer leaderboard.
CREATE TABLE "ChatGameChannelState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "nextQuestionAt" DATETIME NOT NULL,
    "lastQuestionAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ChatGameChannelState_guildId_channelId_key" ON "ChatGameChannelState"("guildId", "channelId");
CREATE INDEX "ChatGameChannelState_nextQuestionAt_idx" ON "ChatGameChannelState"("nextQuestionAt");

CREATE TABLE "ChatGameRound" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "activeSlot" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "category" TEXT NOT NULL,
    "questionKey" TEXT NOT NULL,
    "questionText" TEXT NOT NULL,
    "answerSpec" TEXT NOT NULL,
    "questionMessageId" TEXT,
    "scheduledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openedAt" DATETIME,
    "expiresAt" DATETIME,
    "closedAt" DATETIME,
    "winnerUserId" TEXT,
    "winnerMessageId" TEXT,
    "winnerMessageCreatedAt" DATETIME,
    "winnerResponseMs" INTEGER,
    "bonusExperience" INTEGER NOT NULL,
    "presentationUpdatedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ChatGameRound_guildId_channelId_activeSlot_key" ON "ChatGameRound"("guildId", "channelId", "activeSlot");
CREATE UNIQUE INDEX "ChatGameRound_questionMessageId_key" ON "ChatGameRound"("questionMessageId");
CREATE INDEX "ChatGameRound_guildId_channelId_status_expiresAt_idx" ON "ChatGameRound"("guildId", "channelId", "status", "expiresAt");
CREATE INDEX "ChatGameRound_guildId_channelId_scheduledAt_idx" ON "ChatGameRound"("guildId", "channelId", "scheduledAt");
CREATE INDEX "ChatGameRound_guildId_channelId_questionKey_idx" ON "ChatGameRound"("guildId", "channelId", "questionKey");

CREATE TABLE "ChatGameAnswerAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roundId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "normalizedAnswer" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "messageCreatedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatGameAnswerAttempt_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "ChatGameRound" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ChatGameAnswerAttempt_guildId_messageId_key" ON "ChatGameAnswerAttempt"("guildId", "messageId");
CREATE INDEX "ChatGameAnswerAttempt_roundId_userId_createdAt_idx" ON "ChatGameAnswerAttempt"("roundId", "userId", "createdAt");
CREATE INDEX "ChatGameAnswerAttempt_roundId_messageCreatedAt_idx" ON "ChatGameAnswerAttempt"("roundId", "messageCreatedAt");

CREATE TABLE "ChatGameWin" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roundId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "responseMs" INTEGER NOT NULL,
    "bonusExperience" INTEGER NOT NULL,
    "answeredAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatGameWin_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "ChatGameRound" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ChatGameWin_roundId_key" ON "ChatGameWin"("roundId");
CREATE INDEX "ChatGameWin_guildId_responseMs_idx" ON "ChatGameWin"("guildId", "responseMs");
CREATE INDEX "ChatGameWin_guildId_userId_answeredAt_idx" ON "ChatGameWin"("guildId", "userId", "answeredAt");
CREATE INDEX "ChatGameWin_guildId_category_answeredAt_idx" ON "ChatGameWin"("guildId", "category", "answeredAt");

CREATE TABLE "ChatGamePlayerStat" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "totalResponseMs" INTEGER NOT NULL DEFAULT 0,
    "fastestResponseMs" INTEGER,
    "lastWinAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ChatGamePlayerStat_guildId_userId_key" ON "ChatGamePlayerStat"("guildId", "userId");
CREATE INDEX "ChatGamePlayerStat_guildId_fastestResponseMs_wins_idx" ON "ChatGamePlayerStat"("guildId", "fastestResponseMs", "wins");
