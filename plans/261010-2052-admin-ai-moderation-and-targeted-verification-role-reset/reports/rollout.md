# Triển khai IS7MC — 10/10/2026

Trạng thái: đã triển khai và hoàn tất reset; Discord xác nhận không còn thành viên giữ role Xác thực.

## Kết quả triển khai

- Sao lưu source, môi trường chứa encryption key và SQLite nhất quán tại `logs/upgrade/261010-2052-admin-ai/`, có ACL riêng tư. SQLite trước nâng cấp và trước dọn fixture đều qua integrity check.
- Đã áp migration bổ sung `20261010140000_admin_ai_drafts`. Giữ bảng và dữ liệu cũ; không dùng `db:push`.
- Supervisor `index.js` đang phục vụ API/web tại cổng 25555 và bot IS7MC NETWORK đã online. Health trả database `ok`. Nạp lại đúng tiến trình con của supervisor sau sửa cuối; không dừng tiến trình khác. Bằng chứng [runtime-health.json](runtime-health.json).
- Cấu hình đúng sáu kênh trong [runtime-config.json](runtime-config.json). Discord xác nhận bot có quyền đọc/gửi/xóa; `@everyone` không đọc được cả sáu. FAQ dùng kiến thức PUBLIC/PUBLISHED, kiểm tra bot/người hỏi hiện tại; Q&A từ nguồn này giữ PRIVATE trước khi duyệt xuất bản.
- OpenRouter thật trả OK với `anthropic/claude-haiku-5.5`,22 token,reasoning 0. Tạo nháp cấu hình thật thành công,DRAFT, chưa áp dụng,1.572 token. Bằng chứng tại [provider-smoke.json](provider-smoke.json),[admin-draft-smoke.json](admin-draft-smoke.json).
- Panel chỉ Gọi staff/Đóng; tóm tắt nội bộ không xuất hiện trong panel. Không tìm thấy panel Discord đang hoạt động để kiểm tra render:4 ticket còn mở đều trỏ kênh đã mất. Không gửi tin thử cho người chơi. Bằng chứng [ticket-panel-live.json](ticket-panel-live.json).

## Kiểm tra và sửa lỗi cô lập test

404/404 test trên runner đã cô lập SQLite/credential;72/72 test fixture tập trung;21 migration / 50 bảng/khóa ngoại hợp lệ;syntax259 JS / 34 Vue;security và Vite build169 module qua. [Báo cáo kiểm tra](261010-2111-verification.md),[review độc lập](independent-review.md).

Runner cũ đã nạp cấu hình vận hành trước khi fixture thay DATABASE_URL, tạo thêm25 meeting / 20 changelog thử và gọi provider thật cho tác vụ quản trị. Sau backup riêng, chỉ dọn ID mới không có trong snapshot trước nâng cấp, khớp tác giả fixture và danh sách tên fixture.44 meeting / 33 changelog / 67 attendee cũ còn nguyên; dữ liệu XP/ChatGames không đổi. Giữ audit và bộ đếm provider thật. [Đối chiếu dọn fixture](test-isolation-cleanup.json). Runner mới và các fixture liên quan chặn credential vận hành trước import; regression chứng minh checksum database kế thừa không đổi và lỗi test vẫn trả exit 1.

## Reset role

Chỉ role `1543196526946291783`, guild `1390328557040828569`, operator `877921590573166693`; không đổi role khác, XP hoặc dữ liệu xác minh bên ngoài. Không tìm thấy cơ chế local tự cấp lại role đích. ChatLevel/ChatGames đã tắt trước nâng cấp và giữ nguyên; khi bật vẫn yêu cầu role này.

Snapshot đầu dùng để apply: `logs/role-reset/f450ee78-a343-4bc7-a0e1-2e9c551a9d82.json`,216 người thật. Journal ghi119 hoàn tất,97 lỗi DNS. Snapshot trước đó chứa toàn guild không được apply. Không chạy lại snapshot đã apply.

Sau khi Discord nối lại, preview mới `logs/role-reset/2c8ba267-3ec1-4555-8f5b-3d2739818514.json` xác nhận97 người còn giữ role; apply mới gỡ thành công97/97. Mỗi dòng trong cả hai snapshot chỉ khác đúng role đích.

Đọc lại Discord lúc21:58:41 ngày10/10/2026 (Asia/Saigon), kiểm tra3.158 thành viên: tổng216 người thật gỡ thành công, gồm4 staff;0 trường hợp bỏ qua,0 lỗi tồn đọng,0 người thật và0 bot còn giữ role.97 lượt lỗi DNS ở phiên đầu đã được xử lý trong phiên mới. Đối chiếu role hiện tại với snapshot xác nhận các role khác của toàn bộ216 người không đổi. Bằng chứng [role-final.json](role-final.json).

Khôi phục khi cần dùng `--restore` với từng snapshot và journal tương ứng theo [hướng dẫn](../../../docs/role-reset-usage.md). Không rollback toàn database lên bản cũ qua các ghi mới của bot.

Chưa thử live gửi phản hồi AI đã duyệt vào ticket, render panel, hoặc đăng nhập OAuth trên trình duyệt. Không coi test/build hoặc provider OK là bằng chứng cho các luồng đó.
