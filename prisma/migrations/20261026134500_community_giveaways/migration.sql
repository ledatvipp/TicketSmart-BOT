-- CreateTable: Giveaway
CREATE TABLE "Giveaway" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "guildId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "cluster" TEXT NOT NULL DEFAULT 'Toàn Server',
    "winnerCount" INTEGER NOT NULL DEFAULT 1,
    "entriesCount" INTEGER NOT NULL DEFAULT 0,
    "rewardExperience" INTEGER NOT NULL DEFAULT 0,
    "rewardSpins" INTEGER NOT NULL DEFAULT 0,
    "requiredRoleId" TEXT,
    "minChatLevel" INTEGER NOT NULL DEFAULT 0,
    "bannerUrl" TEXT,
    "endsAt" DATETIME NOT NULL,
    "endedAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "winnerIds" TEXT NOT NULL DEFAULT '[]',
    "winnerNames" TEXT NOT NULL DEFAULT '[]',
    "discordChannelId" TEXT,
    "discordMessageId" TEXT,
    "hostId" TEXT NOT NULL,
    "hostName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable: GiveawayEntry
CREATE TABLE "GiveawayEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "giveawayId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "isWinner" BOOLEAN NOT NULL DEFAULT false,
    "enteredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GiveawayEntry_giveawayId_fkey" FOREIGN KEY ("giveawayId") REFERENCES "Giveaway" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Giveaway_status_endsAt_idx" ON "Giveaway"("status", "endsAt");
CREATE INDEX "Giveaway_guildId_status_createdAt_idx" ON "Giveaway"("guildId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GiveawayEntry_giveawayId_userId_key" ON "GiveawayEntry"("giveawayId", "userId");
CREATE INDEX "GiveawayEntry_giveawayId_enteredAt_idx" ON "GiveawayEntry"("giveawayId", "enteredAt");
CREATE INDEX "GiveawayEntry_userId_idx" ON "GiveawayEntry"("userId");
