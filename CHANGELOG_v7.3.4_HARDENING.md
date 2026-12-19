# Changelog v7.3.4 — Security & Operational Hardening

## Overview
Phiên bản v7.3.4 tập trung vào việc củng cố kiến trúc bảo mật toàn diện, cơ chế sao lưu dự phòng thảm họa (Disaster Recovery), đồng bộ an toàn giữa Discord Guild và Bot SQLite Database, cùng hệ thống lá chắn chống phá hoại (Anti-Nuke Protection).

## Chi tiết Cải tiến & Tính năng

### 1. Kiến trúc Sao lưu & Khôi phục Thảm họa (Guild + Bot + SQLite)
- **Hệ thống Snapshot đa tầng**: Hỗ trợ sao lưu độc lập hoặc kết hợp cả 3 thành phần: Cấu hình Discord Guild, Dữ liệu Bot SQLite và File Database Snapshot.
- **Tự động Remap ID**: Khi khôi phục Guild bị phá hủy sang các ID mới được tạo, hệ thống tự động ánh xạ lại toàn bộ Roles, Categories và Channels vào cấu hình Bot.
- **Bảo vệ Kênh Ticket Đang Mở**: Đảm bảo các kênh ticket đang hoạt động không bao giờ bị xóa hoặc ghi đè quyền trong quá trình Full Sync.
- **Kiểm tra Toàn vẹn Checksum SHA-256**: Mọi bản sao lưu xuất/nhập JSON đều được xác thực tính toàn vẹn chữ ký dữ liệu trước khi khôi phục.

### 2. Lá chắn Anti-Nuke (Anti-Nuke Shield)
- Tự động phát hiện hành vi xóa kênh hoặc role hàng loạt bởi tài khoản nhân sự bị chiếm quyền.
- Kích hoạt chế độ cách ly khẩn cấp, tự động ghim bản sao lưu sạch gần nhất và thông báo cho Owner máy chủ.

### 3. Kiểm soát Phiên làm việc & Bảo vệ Tài khoản Cục bộ
- Triển khai cơ chế khóa tạm thời (Lockout Policy) sau 5 lần đăng nhập thất bại liên tiếp.
- Cơ chế refresh token an toàn theo cookie HTTP-Only, ngăn chặn rò rỉ token qua JavaScript DOM/localStorage.

### 4. Nâng cấp Chat Leveling & ChatGames
- Chuẩn hóa định dạng thẻ xếp hạng Minecraft, tối ưu hóa bộ nhớ đệm canvas và xử lý lỗi giao vận an toàn qua Outbox Pattern.
