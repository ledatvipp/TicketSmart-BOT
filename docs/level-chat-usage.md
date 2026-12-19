# Level Chat: hình ảnh, role và setup

Cập nhật: 23/10/2026.

Level Chat giữ cơ chế XP/anti-farm hiện có: danh sách kênh được phép, role xác thực, độ dài nội dung, cooldown, kiểm tra lặp và sổ cái chống replay. Cấu hình mặc định XP20 là giá trị trước hệ số/bonus streak. Mỗi người chỉ được đồng bộ role mốc cao nhất khi lên cấp; setup không cấp role hàng loạt hoặc sửa XP cũ.

## Card và hiệu năng

`/level`, `/rank`, `!level`, `!rank` và thông báo lên cấp dùng ảnh Minecraft1000x360 hoặc1000x420. Tên dài được co cỡ chữ/ghi dấu lửng trong vùng hữu hạn, số cấp lớn được co cỡ, huy hiệu dùng màu bậc và các nhãn chính dùng tiếng Việt. Khi sự kiện không có grant lượt quay, card hiển thị danh hiệu; không giả vờ đã mở khóa phần thưởng.

Chỉ ảnh PNG nhỏ từ CDN Discord được tải, với timeout, giới hạn byte và kích thước. Các caller cùng avatar dùng chung kết quả kể cả khi CDN lỗi; lỗi trả fallback và lần sau được thử lại. Renderer giữ trần hai worker, gộp/cache rank card trùng nhau và fallback embed khi quá tải; level-up không bị cache/gộp. Cấu hình chat đã chuẩn hóa từ cache API được đóng băng và nhận diện bằng WeakSet để các service dùng lại không serialize cả JSON mỗi tin; object đầu vào chưa chuẩn hóa vẫn được kiểm tra bình thường.

## Setup bằng CLI

Dùng checkout và `.env` của bot đích. CLI kiểm tra guild/bot/role/kênh bằng REST, không mở Gateway hoặc gửi tin nhắn. Mặc định chỉ dry-run:

```powershell
node scripts/setup-chat-levels.js --channel-id CHANNEL_ID --verified-role-id VERIFIED_ROLE_ID --report-dir plans/20261023-level-polish/reports
```

Review JSON report trước khi áp dụng trong phạm vi đã được chủ guild cho phép:

```powershell
node scripts/setup-chat-levels.js --channel-id CHANNEL_ID --verified-role-id VERIFIED_ROLE_ID --report-dir plans/20261023-level-polish/reports --apply --confirm-guild GUILD_ID
```

CLI lấy đúng đường dẫn SQLite từ `PRAGMA database_list`, tạo backup nhất quán và bản config trước thay đổi trong `backups/chat-level-setup/`. File này là dữ liệu vận hành riêng, không đưa vào Git/release. Trước khi ghi, CLI kiểm tra fingerprint config; với config đã tồn tại chỉ cập nhật trường `chatLevelConfig` bằng compare-and-swap. Các thiết lập ticket/AI và dữ liệu XP/grant không bị thay đổi.

Các mốc theo catalog hiện có: Đồng1, Bạc5, Vàng15, Bạch Kim30, Kim Cương50, Huyền Thoại75. CLI tái sử dụng role cùng tên chỉ khi không managed, permissions0, không có overwrite cấp quyền ở bất kỳ kênh nào và thấp hơn role cao nhất của bot; role mốc đã cấu hình cũng bị từ chối nếu có overwrite cấp quyền. Tên trùng mơ hồ/role không an toàn làm dừng setup. Role mới có permissions0, không hoist/mentionable; tạo từ bậc cao xuống thấp mà không gọi API đổi vị trí role. Thứ tự tương đối của các role cũ được giữ. Role xác thực/staff cao hơn vẫn có thể quyết định màu tên thành viên.

Cấu hình mới chỉ bật trong kênh chat đã xác minh. Lượt quay tài chính mặc định0 và rewardMilestones rỗng đến khi dịch vụ Minecraft/HMAC được cấu hình và kiểm chứng; có secret chưa chứng minh delivery. Cấu hình reward có sẵn được giữ nguyên. CLI không tạo grant, cấp tiền, reset XP, thay role thành viên hoặc gửi thông báo. Khi lỗi tạo role giữa chừng, xem `created-roles.json` trong backup rồi đối chiếu role thực trước khi chạy lại; không tự xóa role hay khôi phục toàn database qua dữ liệu mới.

API Discord hiện khuyến nghị trường `colors` cho màu role; CLI dùng màu chính đơn và permissions0 theo [tài liệu Guild](https://github.com/discord/discord-api-docs/blob/main/developers/resources/guild.mdx).

## Giới hạn kiểm chứng

PNG mẫu do renderer thật tạo nằm trong thư mục reports/samples của kế hoạch; số liệu là ví dụ minh họa, không phải thống kê guild. Unit tests dùng SQLite tạm đã migrate và môi trường tách credential vận hành. Test/build và REST read-back chưa chứng minh bot đang chạy, slash/prefix delivery, role sync khi lên cấp, hiển thị trên Discord di động/desktop hoặc reward Minecraft. Bot/API cần được chủ vận hành khởi động theo quy trình sau khi review, tránh chạy hai tiến trình bot.
