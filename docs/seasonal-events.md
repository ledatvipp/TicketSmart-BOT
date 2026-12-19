# Sự kiện theo lịch IS7MC

Vào ngày trùng tháng, bot đăng ưu đãi +100% xu vào kênh thông báo IS7MC lúc 07:00 giờ Việt Nam, nhắc vai trò Cá Con và gắn nút **Ủng hộ** tới https://www.is7mc.net/napthe. Nếu bot vừa online lại sau giờ đăng, bài được gửi bù trong cùng ngày.

## Ảnh và nội dung

Bot tạo trước poster cho kỳ tiếp theo bằng MiniMax, rồi thử GPT Image qua OpenRouter nếu cần. Khóa được đọc từ cấu hình AI hiện có của guild hoặc môi trường. Bot thử lại trong 24 giờ trước sự kiện. Nếu thiếu ảnh lúc đăng, bot ghép logo, ngày và ưu đãi lên nền cá nóc dự phòng đã tạo bằng AI. Ảnh, dấu lần tạo trước và biên nhận nằm trong `backups/seasonal-discord/<guild-id>/`. Giữ thư mục này qua các lần triển khai.

Booster kinh nghiệm do LeDatBooster áp trong game. Nội dung Discord đang mô tả cấu hình mặc định x2 XP. Khi đổi loại hay hệ số của chiến dịch trong game, cập nhật nội dung trong `src/bot/jobs/seasonalEvents.js` tương ứng. Phần cộng xu thuộc hệ thống nạp của Lobby.

## Ảnh đại diện

Bot dùng bản lịch và bộ ảnh chụp từ MiniMOTD của Proxy ngày 20/11/2026. Hết sự kiện, guild trở về `logo.png`. Khi Proxy đổi lịch, cập nhật `src/bot/jobs/seasonalIconCalendar.js` và `src/bot/assets/seasonal-icons/`. Kiểm thử bao phủ lịch dương, âm lịch Việt Nam, ngày cuối sự kiện và các khoảng giao năm.

