# Trình bày và cập nhật panel

- [x] Đọc nguồn đang chạy, README, tests và kế hoạch ticket cũ; xác định thư mục không có Git.
- [x] Review kế hoạch với hợp đồng và phạm vi ở plan.md; xem reports/plan-review.md.
- [x] Gom nút/menu; embed gọn; giới hạn form theo từng mục và trạng thái AI chính xác.
- [x] Cập nhật thông báo tạo ticket, gọi staff, chuyển mục, AI và đánh giá.
- [x] Tuần tự refresh theo kênh, tránh edit không đổi và ping lại.

Kiểm chứng: payload Discord thực bằng builder, route action cũ/mới, refresh đồng thời và recover khi lỗi.

Rủi ro: menu staff đổi vị trí, refresh có thể nhận supplied snapshot cũ. Giữ handler cũ và đọc API mới khi refresh phải chờ; không cache quyền mới.

Rollback: bản sao nguồn trước sửa ngoài workspace; không có migration/config mới.
