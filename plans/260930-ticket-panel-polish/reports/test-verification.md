# Kiểm chứng ticket panel — 2026-09-30

## Kết quả

Đã thêm `tests/ticket-panel.test.js` với 23 test chạy trực tiếp logic production và builder/received-object của discord.js. HTTP dùng adapter cục bộ của axios; channel/message Discord là ranh giới cục bộ. Không gọi bot/API/Discord live, không đọc thủ công .env và không truy cập database production.

| Lệnh | Exit | Kết quả |
|---|---:|---|
| `node --test tests/ticket-panel.test.js` lần đầu | 1 | 22/23 đạt; một assertion chuỗi thông báo lỗi dùng wording khác mã thật. |
| `node --test tests/ticket-panel.test.js` sau sửa assertion và tăng độ thật của received objects | 0 | 23/23 đạt, 0 fail/skip/cancel; 758.523 ms. |
| `npm test` | 0 | 52/52 unit test đạt; 17 migration đạt; 37/37 bảng; `FK_CHECK []`. Unit duration 2560.512 ms. |
| `npm run check` | 0 | 164 JavaScript files, 28 Vue components hợp lệ. |
| `npm run build` lần đầu | 1 | `vite` không được nhận diện; package Vite tồn tại nhưng thiếu `.bin/vite.cmd` trong dependencies cục bộ. |
| `npm --prefix src/web ci` | 0 | Khôi phục dependencies theo lockfile: 69 packages; không chỉnh source, manifest hoặc lockfile. |
| `npm run build` sau khôi phục dependencies | 0 | Vite 5.4.21; 157 modules; web production build đạt trong 5.78 s, xuất `src/web/dist/`. |

## Hành vi được kiểm chứng

- Panel thường có hai hàng; thiếu cụm bắt buộc có ba hàng; cụm không bắt buộc và không chọn cụm không crash. Giữ custom ID player, `ticket_close` trực tiếp, claim và move trong staff menu.
- AI config off bỏ nút AI; paused/resolved/closed vô hiệu hóa AI; status embed phản ánh off/paused/thiếu cụm/closed. Mọi control của panel closed đều disabled.
- Năm câu trả lời dài giữ đủ nhãn, field ≤1024 ký tự, không có code fence bị cắt. Sáu câu trả lời có ghi chú thông tin đã lưu; JSON lỗi/array bỏ qua; form gốc không đổi.
- Timestamp lấy `openedAt` ổn định; ngày lỗi/thiếu không phát sinh timestamp hiện tại. Mention lần tạo được giới hạn đúng owner và tối đa ba role hợp lệ, không trùng.
- Payload đã nhận từ Discord có server row/component IDs, `disabled`, `min_values`/`max_values`, option `default`, và emoji JSON bỏ key undefined vẫn bỏ qua edit khi nội dung không đổi.
- Payload đổi chỉ edit một lần; refresh tiếp theo không edit; refresh create/edit đều suppress mention. Rediscover pinned panel AI-off và panel legacy; không tạo panel thay thế. Bỏ qua message của author khác hoặc saved message ID không còn tồn tại.
- Refresh cùng channel chỉ tạo một panel; caller chờ đọc ticket mới từ API thay cho supplied snapshot cũ. Channel khác vẫn xử lý song song khi một send đang chờ. Send lỗi giải phóng queue và caller tiếp theo phục hồi.
- Staff claim chuyển đúng handler hiện có; nonstaff bị chặn. Move dùng quyền theo option hiện tại, menu thật chỉ hiển thị mục phù hợp cụm; staff không được phân quyền option không thể chuyển.
- Action staff lạ bị chặn trước defer/update/refresh. Workflow action defer ephemeral, lưu rồi refresh. Update urgent lỗi không rename channel, không ping staff, không refresh panel; trả thông báo thất bại.

## Lỗi và giới hạn

- Lockfile sau `npm ci`: SHA256 root `3ECA47916756C0B9A818C153B01017141CA5E3AE6181A1F9A1E6FF3486BE0E5D`; web `F82BDEB0AD2199D32932815F9EA29856B730E75E1DCB5AFD84B55DA645DD1621`. `LastWriteTimeUtc` lần lượt vẫn là `2026-09-23T01:23:08.4458448Z` và `2026-09-02T04:36:31Z`, trước phiên này. Chưa có hash baseline trước install trong log agent để so byte-for-byte.
- Lỗi assertion đầu tiên: test mong `/Chưa cập nhật được/`, mã thật trả `⚠️ Chưa lưu được mức ưu tiên. Vui lòng thử lại.`. Sửa assertion khớp ý nghĩa thông báo thực tế; giữ nguyên kiểm chứng không rename/ping/refresh sau API fail.
- Hai WARN `Local Discord send unavailable` và `Local workflow unavailable` là lỗi ranh giới được chủ động tạo để test recovery; không phải lỗi live.
- `npm ci` báo 2 vulnerability trong dependencies theo lockfile (1 moderate, 1 high). Không chạy `npm audit fix`, không nâng version dependency ngoài scope ticket.
- Không đo coverage toàn repository; không kiểm chứng Discord client, mạng, rate limit, permission propagation hoặc hành vi live. Migration check chạy trên SQLite tạm riêng, không migrate database production. Không triển khai hoặc khởi động bot.

## Bàn giao

Các quality gate yêu cầu đã đạt sau khôi phục launcher Vite cục bộ. Khi triển khai riêng, kiểm tra thật ticket mới/panel legacy, đóng ticket, staff move và trạng thái AI trên Discord theo hướng dẫn vận hành.
