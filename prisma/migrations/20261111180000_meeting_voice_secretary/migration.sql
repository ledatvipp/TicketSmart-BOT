-- AlterTable: Mở rộng bảng Meeting cho Thư ký AI Voice & tách cờ chốt phạt điểm danh
ALTER TABLE "Meeting" ADD COLUMN "recordVoice" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Meeting" ADD COLUMN "penaltiesFinalized" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Meeting" ADD COLUMN "recordingStatus" TEXT NOT NULL DEFAULT 'IDLE';
ALTER TABLE "Meeting" ADD COLUMN "startedAt" DATETIME;
ALTER TABLE "Meeting" ADD COLUMN "endedAt" DATETIME;
ALTER TABLE "Meeting" ADD COLUMN "summaryMessageId" TEXT;
ALTER TABLE "Meeting" ADD COLUMN "transcriptText" TEXT;

-- CreateTable: Từng lượt lời thoại (Speech-to-Text) trong phòng họp Voice
CREATE TABLE IF NOT EXISTS "MeetingTranscriptSegment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "meetingId" TEXT NOT NULL,
    "speakerId" TEXT NOT NULL,
    "speakerName" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MeetingTranscriptSegment_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MeetingTranscriptSegment_meetingId_startedAt_idx" ON "MeetingTranscriptSegment"("meetingId", "startedAt");
