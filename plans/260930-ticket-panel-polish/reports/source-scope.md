# Phạm vi nguồn và bàn giao ticket

Ngày kiểm tra: 2026-09-30.

Status: DONE

Summary: Đã đối chiếu năm handler với bản sao trước sửa. Thay đổi nằm trong giao diện ticket và các điều chỉnh làm mới panel/xử lý phản hồi staff đã duyệt; không phát hiện thay đổi hợp đồng quyền, giới hạn hoặc nghiệp vụ trong các diff này.

## Cơ sở đối chiếu

- Thư mục làm việc: `C:/Users/hp/IdeaProjects/Discord/discord-bot-production`.
- Bản sao trước sửa: `C:/Users/hp/.codex/tmp/ticket-polish-260930`, gồm `ticketPanel.js`, `ticketInteractionHandler.js`, `ticketManager.js`, `ratingHandler.js`, `ticketSmartHandler.js`.
- Dùng `git diff --no-index` cho từng bản sao và file tương ứng trong `src/bot/handlers/`; exit code 1 biểu thị có khác biệt. `git rev-parse --is-inside-work-tree` xác nhận thư mục hiện tại không phải Git repository.
- Chỉ đọc nguồn/tài liệu liên quan; không khởi tạo Git, commit, push, gọi mạng, đọc `.env`, bí mật hoặc database.

## Kết quả phạm vi

| File | Thay đổi đã xác minh |
| --- | --- |
| `ticketPanel.js` | Rút gọn embed và biểu mẫu; một hàng nút người chơi, một menu staff; chọn cụm khi cần; khóa điều khiển ticket đóng/AI không khả dụng. Giữ custom IDs cũ trong tìm panel, bổ sung IDs mới và kiểm tra tác giả bot. Timestamp dùng `openedAt` ổn định. |
| `ticketPanel.js` — làm mới | So sánh content/embed/component đã chuẩn hóa để bỏ edit không cần thiết; refresh không ping; hàng đợi theo kênh, caller phải chờ đọc lại dữ liệu hiện tại; cleanup queue và lỗi trả null. Đây là thay đổi hành vi làm mới đã nằm trong kế hoạch. |
| `ticketInteractionHandler.js` | Dùng helper trình bày trạng thái chung; thông báo tiếng Việt gọn. Staff chọn chuyển gọi handler chuyển hiện có; claim/move rẽ nhánh trước defer. Nhánh update/refresh có whitelist, defer rồi `editReply`; API update trả null báo lỗi trước rename/ping/refresh, refresh thất bại không báo thành công. |
| `ticketManager.js` | Chỉ đổi nội dung xác nhận tạo ticket, nhãn/emoji nút mở ticket. Luồng tạo, cấu hình, quyền kênh và giới hạn không đổi trong diff. |
| `ratingHandler.js` | Chỉ đổi tiêu đề, mô tả, footer, nhãn/emoji số sao và lời cảm ơn. Custom ID `rate`, API lưu điểm, điều kiện gửi và điểm 1–5 giữ nguyên. |
| `ticketSmartHandler.js` | Chỉ rút gọn lời nhắn/embed, bỏ điểm confidence khỏi giao diện và đổi tên nguồn tham khảo. Evidence gate, triage, escalation, priority/tag patch, giá trị lưu backend và log giữ nguyên. |

Các hàm kiểm tra owner/staff, quyền chuyển theo mục/cụm và đồng bộ permission overwrites không đổi trong diff `ticketInteractionHandler.js`. Cooldown gọi staff 10 phút và giới hạn modal cũng không đổi. Router hiện có vẫn nhận `ticket_quick_actions`, `ticket_claim`, `ticket_move`, `ticket_close` và các nút quick action.

Helper `src/bot/ui/ticket-presentation.js` chỉ tạo nội dung hiển thị: giới hạn biểu mẫu trong 1024 ký tự, bỏ code fence khỏi phần rút gọn, lấy trạng thái AI từ cấu hình/tình trạng ticket; không ghi lại biểu mẫu gốc. Năm diff không thêm schema, migration, biến môi trường hoặc hợp đồng cấu hình mới. Báo cáo này đối chiếu năm bản sao nguồn, không có snapshot đầy đủ để chứng minh lịch sử của mọi file ngoài phạm vi.

## File mới đã có

- `src/bot/ui/ticket-presentation.js`.
- `tests/ticket-panel.test.js`: đã có các case payload, AI/form, legacy panel, queue, quyền và thao tác staff; test agent/controller chịu trách nhiệm chạy và ghi kết quả.
- `docs/ticket-usage.md`.
- `plans/260930-ticket-panel-polish/plan.md`, `phase-01-ticket-presentation.md`, `phase-02-verification.md`.
- Báo cáo `reports/plan-review.md`, `reports/code-review.md` và báo cáo phạm vi này trong cùng thư mục kế hoạch.

## Bàn giao và giới hạn

Không triển khai hoặc chạy bot trong bước này; không thao tác Discord thật. Nạp mã cần khởi động lại bot bằng quy trình đang dùng; ticket cũ nhận bố cục mới khi panel được làm mới. Không yêu cầu migration hoặc env mới cho phạm vi nguồn đã đối chiếu.

Trước khi sử dụng trên máy chủ chính, kiểm tra guild thử nghiệm với tạo ticket, nhận/chuyển, đóng, transcript và đánh giá thật; xác nhận thêm quyền tài khoản, ticket cũ và AI tắt/tạm dừng. Báo cáo phạm vi không tự nhận unit suite, build hoặc Discord live đã đạt.
