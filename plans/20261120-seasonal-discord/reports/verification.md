# Kiểm chứng ngày 20/11/2026

Ngày 21/11/2026, [poster hồ đóng băng và rừng thông phủ tuyết](demo-12-12-production-winter.png) đã thay bản 12/12 chờ đăng. Prompt 12 tháng dùng cảnh quan theo mùa. [Biên nhận SFTP bổ sung](seasonal-poster-sftp-readback.json) xác nhận ảnh, mã nguồn và test đã được đọc lại. 14/14 bài kiểm thử liên quan đạt. Ảnh 12/12 có hiệu lực ngay. Prompt mới có hiệu lực sau lần restart bot kế tiếp.

[Poster 12/12 đã chỉnh](demo-12-12-production-v2.png) hiện là ảnh bot sẽ đọc khi đăng. Đã xác nhận qua SFTP mã SHA-256 `6e3dc3d274f756a547e4da864575fa211d1d0845b1e77aff12658861eab2e40c` và đã sao lưu ảnh trước khi thay. Bot đọc ảnh lúc đăng nên bản mới có hiệu lực ngay.

Sau khi DISCORD BOT restart, bộ lập lịch ghi dấu chuẩn bị lúc 12:31:16 và lưu [poster production 12/12](demo-12-12-production.png) lúc 12:31:36 theo giờ Việt Nam. Đã đọc lại PNG 1.185.852 byte qua SFTP, mở kiểm tra bố cục và đối chiếu icon Nhà giáo trực tiếp với Discord. Poster đã được lưu cho kỳ 07:00 ngày 12/12/2026. Trạng thái chưa có biên nhận đăng bài. Lần đọc lại chưa xác định nhà cung cấp nào đã trả ảnh.

- SFTP Discord BOT đã đọc lại và xác nhận SHA-256 của [26 file](bot-sftp-readback.json). File ready.js cũ ở `backups/seasonal-20261120/src/bot/events/ready.js` trên SFTP.
- API Discord xác nhận kênh thông báo và role Cá Con, quyền Manage Guild, Send Messages, Read Message History, Mention Everyone, Embed Links, Attach Files. Guild IS7MC đã đổi sang icon Nhà giáo có hash `feba9e713269c1e6ce5fba4fd0c30051`. Lần đổi đầu được gọi trực tiếp qua Discord API để kiểm chứng. Bộ lập lịch dùng cùng ảnh và biên nhận để tránh cập nhật trùng.
- Bộ lịch icon khớp kết quả MiniMOTD trong 36.890 ngày (2000–2100). Lịch và icon là bản chụp từ Proxy.
- Node 22.21.1 đạt 14/14 test chuyên biệt cho lịch, gửi bài và poster. Gate cú pháp đạt, 30 migration trên 66 bảng đạt. Suite tổng có 925/948 đạt, 10 lỗi và 13 bị hủy ngoài nhóm seasonal. Chưa có bản baseline Git cho thư mục bot.
- [Bản demo 12/12](demo-12-12.png) là ảnh 1200 × 800 do renderer production ghép logo thật, chữ tiếng Việt và nền cá nóc AI dự phòng. Ở môi trường local, MiniMax thiếu key và OpenRouter chưa cho phép OpenAI. Đã xác minh các nhánh retry, fallback, chống gửi lặp và biên giờ trong test. Demo không phát tin lên kênh thật.
- LeDatTopup Lobby production bật chương trình double-day với default-multiplier 2.0. Chưa thực hiện giao dịch nạp.
- LeDatBooster đạt 17/17 test. JAR 291.348 byte, SHA-256 `b6fed659b27ce107bc5e5b702a91c720c799f6d09c57c444c96a68b999860a33`. [Biên nhận bốn cụm](booster-sftp-readback.json) xác minh JAR trong plugins/update và JAR đang chạy vẫn nguyên vẹn. Hiệu lực khi từng cụm restart. Ngày thử gameplay thật chưa được ấn định.

