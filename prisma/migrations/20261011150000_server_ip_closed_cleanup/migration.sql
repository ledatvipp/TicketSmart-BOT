-- Server IP (cấu hình JSON) + Auto Cleanup kênh ticket đã đóng.
ALTER TABLE "GuildConfig" ADD COLUMN "serverIpConfig" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "GuildConfig" ADD COLUMN "closedTicketRetentionHours" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Ticket" ADD COLUMN "channelCleanupQueuedAt" DATETIME;

-- Ticket đã đóng trước khi có tính năng này đã được xử lý bởi luồng xóa kênh cũ:
-- đánh dấu "đã xếp lịch" để job dọn dẹp không quét lại toàn bộ lịch sử.
UPDATE "Ticket" SET "channelCleanupQueuedAt" = COALESCE("closedAt", "openedAt") WHERE "status" = 'closed';

CREATE INDEX "Ticket_status_closedAt_idx" ON "Ticket"("status", "closedAt");
