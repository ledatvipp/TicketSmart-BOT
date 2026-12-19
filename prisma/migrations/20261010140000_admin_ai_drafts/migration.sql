ALTER TABLE "GuildConfig" ADD COLUMN "aiAdminOnly" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "AdminAiDraft" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ownerId" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "sourceHash" TEXT NOT NULL,
  "metadata" TEXT NOT NULL DEFAULT '{}',
  "result" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "expiresAt" DATETIME NOT NULL,
  "approvedAt" DATETIME,
  "appliedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);
CREATE INDEX "AdminAiDraft_guildId_ownerId_status_expiresAt_idx" ON "AdminAiDraft"("guildId", "ownerId", "status", "expiresAt");
CREATE INDEX "AdminAiDraft_guildId_kind_targetId_idx" ON "AdminAiDraft"("guildId", "kind", "targetId");
