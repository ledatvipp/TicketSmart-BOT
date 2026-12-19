# Hướng dẫn sử dụng ticket Discord

Cập nhật: 11/10/2026. API/bot ready. Ticket thử riêng #768 đã có panel **Gọi staff / Đóng** trên Discord, phản hồi ADMIN đã chỉnh/duyệt được worker gửi đúng một lần, trạng thái **SENT** và đọc lại message ID. Duyệt lần hai trả HTTP 409. Đã đóng ticket thử, xóa riêng kênh thử và giữ transcript/audit; [bằng chứng](../plans/261011-guild-verification-gate-live-checks/reports/live-ticket.json). Đây là kiểm tra API/worker/Discord thật; OAuth và kiểm tra render/tương tác bằng tài khoản người dùng trên trình duyệt vẫn chưa hoàn tất. Reset role đã hoàn tất riêng theo [hướng dẫn reset](role-reset-usage.md), giữ role khác và XP.

## Người chơi

Tạo ticket từ bảng hỗ trợ, chọn cụm rồi điền biểu mẫu. Panel hiển thị trạng thái, người phụ trách, ưu tiên và thông tin đã cung cấp. Gửi bổ sung mô tả, ảnh/video **trực tiếp trong chat ticket**; không gửi mật khẩu hoặc OTP.

| Nút | Cách dùng |
| --- | --- |
| **Gọi staff** | Yêu cầu staff tiếp tục hỗ trợ; có thời gian chờ 10 phút giữa các lần gọi. |
| **Đóng** | Chọn cách đóng và nhập kết quả nếu cách đóng yêu cầu. |

Nếu ticket chưa có cụm và cấu hình yêu cầu chọn cụm, menu chọn cụm vẫn xuất hiện. Form dài được rút gọn khi hiển thị; dữ liệu gốc vẫn được giữ. Panel mới không có Hỏi AI, Bổ sung, Trạng thái hoặc menu staff. Với chính sách `aiAdminOnly:true` mặc định, người chơi không gọi model qua chat/tag hoặc nút/modal AI cũ.

## Staff

Quản lý ticket trên **dashboard** theo quyền ticket/option hiện tại: nhận/chuyển ticket, cập nhật ưu tiên/trạng thái chờ và xem thông tin. Các nút/menu bổ sung, trạng thái và staff trên panel cũ vẫn kiểm tra chủ ticket/quyền staff rồi hướng sang chat hoặc dashboard. Nút AI cũ thông báo AI người chơi đã tắt; không tự gọi provider. Legacy ID không cấp quyền vượt chủ ticket hoặc staff được phép.

ADMIN có thể dùng **AI & MiniMax → Thử AI** để chọn ticket, tạo bản nháp tóm tắt nội bộ hoặc phản hồi. Đọc, sửa và xác nhận trong 10 phút. Tóm tắt được lưu nội bộ và không hiện trên panel Discord; phản hồi được xếp **QUEUED**, chỉ **SENT** kèm message ID mới chứng minh đã giao. Nếu **UNCERTAIN**, staff kiểm tra kênh Discord và audit/outbox trước khi tạo thay thế; hệ thống không gửi lại mù quáng. Xem [hướng dẫn AI quản trị](ai-moderation-usage.md) để biết quyền, nguồn và các trạng thái giao.

## Đóng, transcript và đánh giá

Luồng đóng giữ các lựa chọn: hỗ trợ thành công, đã làm xong kèm bằng chứng, người chơi không phản hồi, từ chối yêu cầu và đóng im lặng. Lưu tin nhắn, gửi transcript vào kênh log và xóa kênh giữ hợp đồng hiện có.

Khi đóng có kết quả và DM đánh giá được bật, người chơi nhận kết quả cùng nút **1–5 sao**. **Đóng im lặng** không gửi DM/yêu cầu đánh giá. Trích xuất Knowledge từ ticket đóng dùng quy tắc, giữ nguồn riêng và chờ duyệt; không tự xuất bản hoặc gọi model nền.

## Nạp bản cập nhật và kiểm tra

- Bản cập nhật đầy đủ cần migration `AdminAiDraft`; làm theo [README](../README.md), sao lưu SQLite nhất quán/encryption key và áp migration trước khi khởi động mã mới. Riêng bố cục panel không thêm schema ticket.
- Ticket mới dùng panel hai nút. Ticket cũ chuyển bố cục ở lần refresh tiếp theo; legacy controls còn được nhận diện và hướng người có quyền sang thao tác phù hợp.
- Refresh không ping lại chủ ticket/staff; nội dung không đổi không sửa tin nhắn. Panel chưa được refresh có thể còn giao diện cũ.
- Nội dung tùy chỉnh qua `/setup` giữ nguyên: tiêu đề, mô tả, màu, ảnh và footer. Lệnh cần **Manage Channels** hoặc **Administrator**; chỉ đăng lại khi cần bảng hỗ trợ mới.
- Kiểm tra Discord thật: tạo ticket/chọn cụm, chat bổ sung, gọi staff/đóng, thao tác dashboard, transcript/rating, tài khoản thiếu quyền, panel cũ sau refresh và legacy AI không gọi model. Kiểm tra phản hồi ADMIN đã sửa/duyệt riêng với message ID.

Runtime ready/build thành công chưa chứng minh các thao tác/render/delivery Discord thật trên.

## Tham chiếu mã nguồn

- [Panel ticket](../src/bot/handlers/ticketPanel.js), [tương tác/legacy redirect](../src/bot/handlers/ticketInteractionHandler.js).
- [Nhận và đóng ticket](../src/bot/handlers/buttonHandler.js), [đánh giá](../src/bot/handlers/ratingHandler.js), [bảng hỗ trợ](../src/bot/commands/setup.js).
- [Bản nháp ADMIN](../src/services/admin-ai-drafts.js), [delivery phản hồi](../src/bot/jobs/admin-reply.js).
