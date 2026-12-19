# Changelog v7.3.5 — Level Up Production Platform Upgrade

## Overview
Phiên bản v7.3.5 hoàn thiện nâng cấp nền tảng vận hành Production cho `discord-smart-ticket-system`, bao gồm các phân hệ SLA, điều phối công việc nhân sự (Staff Operations), công cụ năng suất (Macro, Internal Notes), SmartLearn Quality Gates nâng cao, khả năng phục hồi Discord REST và bộ giám sát vận hành an toàn.

## Chi tiết Thay đổi theo Milestone

### Milestone 1: Database Schema & Migration Foundation
- Cập nhật mô hình Prisma SQLite bổ sung `slaResolutionMinutes` cho `Option` và `GuildConfig`.
- Bổ sung SQLite forward migration `20261016090000_production_upgrade/migration.sql` tuân thủ nguyên tắc khóa ngoại và tương thích tiến.
- Xác thực thành công với `npm run test:migrations` và `npm run db:validate`.

### Milestone 2: Advanced SLA & Staff Operations
- **Core SLA Service (`src/services/slaService.js`)**: Tính toán thời hạn phản hồi/giải quyết, trạng thái vi phạm, độ khẩn cấp và phân tích tuân thủ SLA (`GET /api/stats/sla`).
- **Discord Live Countdown**: Hiển thị pill đếm ngược động `<t:${unix}:R>` trên Embed `ticketPanel.js` kèm cảnh báo quá hạn.
- **Ticket Handoff & Transfer**: Bổ sung `PATCH /api/tickets/:id/move` cho Web Command Center và nút Handoff tương tác trên Discord Bot.
- **Staff Workload & Performance**: Endpoint `GET /api/staff/metrics` và giao diện Web `StaffView.vue` cho phép theo dõi tải công việc, scorecard hiệu suất và ca trực.

### Milestone 3: Productivity & Collaboration Tools
- **Dynamic Macro Engine (`src/services/macroInterpolator.js`)**: Hỗ trợ nội suy biến động an toàn `{user}`, `{staff}`, `{ticketNum}`, `{cluster}`, `{option}`, `{serverIp}`, `{form.*}`.
- **Unified Internal Staff Notes**: Ghi chú nội bộ đồng bộ giữa Web và Discord Bot (`Message.isInternal = true`), bảo vệ dữ liệu nhạy cảm trước quyền xem của người chơi.
- **Filterable Audit Logs & Inspector**: Bổ sung bộ lọc đa tiêu chí (ngày, tác tử, danh mục, từ khóa) và phân trang cho API `auditController.js` và UI `AuditView.vue`.

### Milestone 4: SmartLearn Quality Gates & Anti-Hallucination
- **Multi-Stage Quality Gate (`src/smartlearn/smartLearnQualityGate.js`)**:
  - Stage 1: `scrubSecretsAndPII` làm sạch mật khẩu, token, SSH/PEM keys, thẻ tín dụng (Luhn test), OTP, Discord snowflakes.
  - Stage 2: `checkCompleteness` loại trừ câu hỏi/giải pháp sơ sài hoặc trì hoãn.
  - Stage 3: `detectDuplicatesAndConflicts` phát hiện mâu thuẫn phủ định (`hasNegationMismatch`) và tự động gắn cờ kiểm duyệt.
- **Hybrid Retrieval (`src/smartlearn/knowledgeRetrieval.js`)**: Kết hợp BM25 và Vector cosine similarity, cô lập theo cụm máy chủ cluster và tăng cường ngữ cảnh form fields.
- **Strict Grounding Guardrails (`src/intelligence/groundedAnswer.js`)**: Chấm điểm bằng chứng tất định, tự động kích hoạt `aiNeedsHuman = true` khi độ tin cậy bằng chứng thấp.

### Milestone 5: Production Reliability, Security & Safe Telemetry
- **Discord REST Resilience (`src/lib/discord.js`)**: Xây dựng `resilientDiscordRequest` có bounded retries, exponential backoff, xử lý Discord 429 Retry-After header và circuit breaker.
- **Anti-Raid & Multi-Level Rate Limiting (`src/bot/security/botGuard.js`)**: Chống spam nút bấm, giới hạn số ticket mở đồng thời và phát hiện đột biến interaction.
- **Structured Health & Telemetry API (`src/api/index.js`)**: Endpoint `/health` chi tiết đa thành phần và `GET /api/system/telemetry` không để lộ bí mật/token.
