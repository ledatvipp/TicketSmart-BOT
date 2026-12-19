CREATE TABLE "BotActionDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dedupeKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ticketId" TEXT,
    "channelId" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" DATETIME
);

CREATE UNIQUE INDEX "BotActionDelivery_dedupeKey_key" ON "BotActionDelivery"("dedupeKey");
CREATE INDEX "BotActionDelivery_status_nextAttemptAt_idx" ON "BotActionDelivery"("status", "nextAttemptAt");
CREATE INDEX "BotActionDelivery_ticketId_createdAt_idx" ON "BotActionDelivery"("ticketId", "createdAt");
