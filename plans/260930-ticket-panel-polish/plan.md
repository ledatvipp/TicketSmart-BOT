---
title: Ticket Discord gọn và dễ sử dụng
status: completed
priority: P2
effort: medium
branch: none (production folder without Git)
tags: [ticket, discord, ux]
created: 2026-09-30
---

# Mục tiêu

Nâng cấp panel ticket, trạng thái và thông báo Discord bằng tiếng Việt ngắn gọn; giảm thao tác trùng và lượt sửa tin nhắn không cần thiết.

## Phạm vi và hợp đồng

- Sửa `src/bot/handlers/ticketPanel.js`, `ticketInteractionHandler.js`, `ticketManager.js`, `ratingHandler.js`, `ticketSmartHandler.js` và helper `src/bot/ui/ticket-presentation.js`.
- Giữ handler custom ID cũ, quyền owner/staff, giới hạn ticket, cooldown gọi staff, định tuyến, transcript, schema/config và cơ chế đóng/đánh giá.
- Không triển khai lên server, không sửa .env/database hay dashboard web.
- Kết quả: nguồn đã sửa, test hồi quy, tài liệu vận hành và báo cáo kiểm chứng.

## Tiêu chí hoàn tất

- Panel bình thường có một hàng nút người chơi và một menu staff; chọn cụm chỉ xuất hiện khi cần.
- Các thao tác nhận/chuyển/đóng/AI/bổ sung/trạng thái tiếp tục đến handler có kiểm tra quyền hiện tại.
- Form dài nằm trong giới hạn Discord, không bị cắt giữa code fence; bản gốc vẫn lưu trong ticket.
- Trạng thái AI phản ánh config off, paused, thiếu cụm và ticket đóng.
- Cập nhật panel không ping lại; panel không đổi không gọi edit; refresh đồng thời tuần tự theo kênh, đọc dữ liệu mới khi có tranh chấp.
- Unit test tập trung, syntax, migration checks và web build được chạy; mọi lỗi thực tế được báo rõ.

## Các giai đoạn

1. [Triển khai](phase-01-ticket-presentation.md): khảo sát, review kế hoạch, chỉnh panel và thông báo.
2. [Kiểm chứng](phase-02-verification.md): test, review thay đổi, tài liệu và đồng bộ trạng thái.

Phụ thuộc: discord.js đang cài, Node/npm hiện có; không yêu cầu API hoặc bot live để kiểm chứng nguồn.

## Kết quả

Hoàn tất hai giai đoạn. Test hồi quy 23/23; toàn bộ unit 52/52; syntax 164 JavaScript + 28 Vue; 17 migrations, 37 bảng và FK check sạch; web build đạt sau `npm --prefix src/web ci` khôi phục dependencies theo lockfile. Review độc lập không còn finding cần sửa.

Xem [báo cáo kiểm chứng](reports/test-verification.md), [review](reports/code-review.md), [phạm vi](reports/source-scope.md) và [hướng dẫn](../../docs/ticket-usage.md). Chưa triển khai hoặc kiểm tra Discord thật.
