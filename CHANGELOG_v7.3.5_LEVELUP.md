# v7.3.5 — Level Up Card & Level Chat Polish

Bản này tiếp tục trên nền hardening v7.3.4, không thay đổi công thức XP, reward outbox, chữ ký Minecraft HMAC hoặc Prisma schema.

## Level Up Card v2

- Tách Level Up thành layout SVG riêng 1000×420 thay vì chỉ đổi tiêu đề/màu của rank card 1000×360.
- Card hiển thị rõ **level cũ → level mới**, XP vừa nhận, số cấp tăng khi nhảy nhiều level, reward/spin Minecraft và tiến độ cấp tiếp theo.
- Giữ phong cách voxel/Minecraft-inspired tự vẽ, không tải texture/game asset bên ngoài.
- Toàn bộ username/guild text vẫn được escape trước khi đưa vào SVG; avatar vẫn chỉ nhận PNG từ Discord CDN với giới hạn kích thước/timeout hiện có.
- Attachment Level Up dùng tên riêng `level-up-card.png` và accessibility description mô tả cột mốc.
- Khi không có reward, card không còn nói reward đã vào queue; thay bằng trạng thái milestone trung tính.

## Level Chat polish

- `/rank` dùng vị trí xếp hạng chính xác từ DB thay vì tải top 100 rồi suy luận; người ngoài top 100 vẫn nhận đúng hạng.
- Leaderboard và exact-rank dùng chung một policy sắp xếp deterministic: level giảm dần → total XP giảm dần → `updatedAt` tăng dần → `id` tăng dần.
- Leaderboard Discord được format lại với podium top 3 và number formatting tiếng Việt.
- `/level admin add-xp` và `/level admin set-level` tự đồng bộ role level ngay sau khi cập nhật; lỗi Discord role không rollback XP/level đã ghi.
- Avatar card có cache LRU nhỏ, TTL 5 phút và dedupe request đang chạy để giảm fetch Discord CDN khi nhiều lệnh rank/level xuất hiện cùng lúc.

## Dashboard

- Preview Level Chat có switch **Level Up / Rank / Level**.
- Preview Level Up mô phỏng level transition, XP vừa nhận và reward thay vì chỉ hiển thị card thường.

## Tests

- Bổ sung test cho Level Up metadata, SVG escaping, profile-vs-level-up layout, avatar URL boundary, avatar cache burst dedupe và shared exact-rank policy.
- Unit tests: 17/17 PASS trong môi trường review.
- Syntax scan, security source scan và toàn bộ 17 migration đều PASS.

## Migration

Không có migration mới ở v7.3.5. Khi nâng từ bản cũ hơn v7.3.4 vẫn phải chạy `npm run db:deploy` để áp dụng các migration còn thiếu, gồm outbox v7.3.4 nếu chưa có.
