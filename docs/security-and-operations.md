# Bảo mật & vận hành dashboard

Tài liệu ngắn cho quản trị viên: các lớp bảo vệ đã bật, biến môi trường điều khiển chúng và cách đọc Trung tâm bảo mật.

## Các lớp bảo vệ

| Lớp | Hành vi | Cấu hình |
| --- | --- | --- |
| Security headers | CSP, X-Frame-Options, nosniff, Referrer-Policy… luôn bật. HSTS/COOP chỉ khi kết nối HTTPS (hoặc `NODE_ENV=production`). | — |
| Host header guard | Từ chối `Host` lạ (421) để chặn DNS rebinding/host spoofing. Bot có secret hợp lệ được miễn. | Bật khi `WEB_ORIGIN` được đặt. `HOST_CHECK=false` để tắt, `ALLOWED_HOSTS=a.com,b.com` để thêm host. |
| Origin guard | Request ghi (POST/PUT/PATCH/DELETE) từ Origin ngoài `WEB_ORIGIN` bị 403 và ghi sự kiện. | `WEB_ORIGIN` |
| Bot secret guard | Secret sai bị 401; vượt `BOT_AUTH_MAX_FAILURES` (mặc định 10 / 10 phút) thì chặn IP 15 phút. Bot thật (secret đúng) không bao giờ bị khoá oan. | `BOT_AUTH_MAX_FAILURES` |
| Allowlist IP của bot | Chỉ IP/CIDR trong danh sách mới dùng được `BOT_API_SECRET`; secret đúng từ IP lạ sinh cảnh báo nghiêm trọng. | `BOT_API_ALLOWED_IPS=127.0.0.1,::1` (bot cùng máy) |
| Quyền admin cho thao tác staff | Bot chỉ được thêm/sửa/xoá staff khi người ra lệnh là Administrator Discord. | — |
| Khoá đăng nhập | Đăng nhập mật khẩu sai 5 lần/15 phút (theo tài khoản + IP) bị khoá, bền qua restart; phản hồi đồng nhất để không dò được username. | — |
| Phiên đăng nhập | Mỗi refresh token là một phiên (IP, thiết bị, lần dùng cuối). Phát hiện reuse token thì thu hồi toàn bộ. Cookie refresh `SameSite=Strict`. | — |
| Socket.IO | Kiểm tra Origin, giới hạn kết nối theo IP, throttle handshake lỗi. | `SOCKET_MAX_CONNECTIONS_PER_IP` |
| Rate limit | Ghi sự kiện `rate_limit.exceeded` khi vượt giới hạn. | `API_RATE_LIMIT`, `AUTH_RATE_LIMIT`, `EXPENSIVE_RATE_LIMIT` |

## Khuyến nghị triển khai

1. Đặt reverse proxy HTTPS (Caddy/Nginx/Cloudflare) trước API, rồi đặt `WEB_ORIGIN`/`PUBLIC_BASE_URL` dạng `https://…`, `TRUST_PROXY=1`, `NODE_ENV=production`.
2. Nếu bot chạy cùng máy với API: `BOT_API_ALLOWED_IPS=127.0.0.1,::1`. Khi dùng proxy, đảm bảo bot gọi API trực tiếp (không qua proxy công khai).
3. Tắt `LOCAL_LOGIN_ENABLED` nếu không cần đăng nhập mật khẩu; nếu cần, dùng mật khẩu dài và ngẫu nhiên.
4. Đổi `JWT_SECRET`, `BOT_API_SECRET` nếu nghi ngờ đã lộ (chúng phải khác nhau, ≥ 32 ký tự).

## Trung tâm bảo mật (`/security`, chỉ ADMIN)

- **Tổng quan:** điểm cấu hình (đạt/cảnh báo/lỗi kèm cách sửa), thống kê 24 giờ, IP đáng ngờ nhất.
- **Nhật ký bảo mật:** lọc theo mức độ, loại, IP, thời gian; cập nhật realtime. Metadata nhạy cảm (token, mật khẩu, secret…) không bao giờ được lưu.
- **Phiên đăng nhập:** xem và thu hồi phiên của mọi staff.

Sự kiện nghiêm trọng (khoá đăng nhập, dò bot secret, reuse token, secret dùng từ IP lạ) tự tạo **thông báo** cho ADMIN trong Hộp thông báo (chuông trên thanh trên cùng).

## Trạng thái hệ thống (`/system`, chỉ ADMIN)

Bot gửi heartbeat mỗi 30 giây tới `POST /api/system/heartbeat` (xác thực bằng `X-Bot-Secret`). Trang hiển thị bot online/offline, ping Discord, DB, CPU, RAM, ổ đĩa, event loop và biểu đồ 1 giờ gần nhất. Bot mất heartbeat > 90 giây → thông báo cho ADMIN.

## Dọn dữ liệu

Mỗi 30 phút API tự xoá: refresh token hết hạn/thu hồi quá 7 ngày, bucket khoá đăng nhập hết hạn, sự kiện bảo mật (`SECURITY_EVENT_RETENTION_DAYS`, mặc định 90), thông báo (`NOTIFICATION_RETENTION_DAYS`, mặc định 60) và sổ cái chống replay của Level Chat (`CHAT_LEVEL_LEDGER_RETENTION_DAYS`, mặc định 30; xoá theo lô 1000 dòng).

## Server IP (`/server-ip`, quyền `config.manage`)
- Bot tự trả lời địa chỉ IP Minecraft khi tin nhắn ngắn khớp từ khóa (không phân biệt dấu/hoa thường, khớp theo ranh giới từ).
- Mặc định **tắt**; cần nhập nội dung trả lời trước khi bật. Có thể giới hạn theo kênh, cooldown theo từng kênh (5–600 giây).
- Câu trả lời luôn gửi với `allowedMentions` rỗng nên không thể ping `@everyone`/role/người dùng.

## Auto Cleanup kênh ticket đã đóng (`Cấu hình → DM & Ticket`)
- `closedTicketRetentionHours` = 0 (mặc định): giữ hành vi cũ, kênh bị xóa sau 5 giây khi đóng ticket.
- Giá trị 1–720: kênh được lưu trữ (khóa quyền chat của người tạo) và tự xóa sau số giờ đã cấu hình.
- Việc xóa đi qua outbox bền vững (`delete-channel`, idempotent, tự retry khi bot offline); bot kiểm tra lại ticket vẫn đóng trước khi xóa.
- Migration backfill đánh dấu ticket đã đóng trước khi nâng cấp là "đã xử lý" để không bị dọn hàng loạt.
