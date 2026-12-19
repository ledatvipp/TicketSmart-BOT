-- Level Chat: index thời gian để job dọn sổ cái (ledger) tin nhắn cũ không phải quét toàn bảng.
CREATE INDEX "ChatLevelMessage_createdAt_idx" ON "ChatLevelMessage"("createdAt");
