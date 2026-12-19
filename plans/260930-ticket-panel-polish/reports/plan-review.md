# Review kế hoạch ticket

Ngày: 2026-09-30

Status: DONE_WITH_CONCERNS

Summary: Kế hoạch và bố cục hai hàng phù hợp phạm vi cải thiện UX; có thể triển khai với các điều kiện dưới đây. Không cần đổi event router, schema/config, quyền owner/staff hoặc vòng đời ticket.

## Nguồn đối chiếu

- `plan.md` và hai phase trong cùng thư mục.
- `src/bot/handlers/ticketPanel.js`.
- `src/bot/handlers/ticketInteractionHandler.js`.
- `src/bot/events/interactionCreate.js`.
- Đọc bổ sung `src/bot/handlers/buttonHandler.js`, `src/clusters/clusterCatalog.js`, trường `openedAt` trong `prisma/schema.prisma`.

## Điều kiện triển khai

1. Cập nhật fallback `findTicketPanelMessage`: hiện chỉ nhận `ticket_cluster_select`, `ticket_quick_actions`, `ticket_quick_ai`, `ticket_claim`. Panel mới với AI tắt và cụm đã chọn không chứa ID nào trong danh sách này. Nếu `panelMessageId` thiếu/hỏng, refresh sẽ tạo thêm panel thay vì tìm panel mới đã ghim. Thêm `ticket_staff_actions` hoặc các ID player hiện có; giữ nhận diện panel cũ.
2. Giá trị `move` trong menu staff phải gọi `handleTicketMoveButton`, giữ `canMoveCurrentTicket` và kiểm tra trạng thái mở/claimed. `isStaff` của menu chỉ là kiểm tra chung, không thay thế quyền theo mục của luồng move.
3. Nút player `ticket_close` có route hiện tại đến `handleCloseButton`; handler đã kiểm tra creator/staff/admin. Có thể dùng trực tiếp mà không đổi routing. Giữ các custom ID và handler cũ cho tin nhắn đang tồn tại.
4. Dùng `openedAt` ổn định cho timestamp hoặc bỏ timestamp khi thiếu/không hợp lệ; không dùng giờ hiện tại mỗi lần dựng panel, vì sẽ làm payload luôn thay đổi.
5. Tránh ping trong edit bằng `allowedMentions: { parse: [], users: [], roles: [] }`. Khi so sánh payload, chuẩn hóa builder/Message JSON và bỏ thuộc tính không do panel quản lý để không gây edit lặp. Chỉ ghi kết quả thành công; edit lỗi phải còn có thể thử lại.
6. Queue refresh theo channel cần bỏ supplied snapshot khi đã phải chờ và đọc ticket mới; giải phóng queue sau thành công/lỗi, không serialize các channel độc lập. Kiểm tra cả nhánh tạo panel để hai refresh đồng thời không gửi hai panel.
7. Formatter phải giới hạn từng đoạn form trước khi ghép, giữ code fence hoàn chỉnh và tổng embed trong giới hạn. Chỉ thay phần hiển thị; không cắt dữ liệu lưu.
8. Trạng thái AI cần cùng quyết định cho panel và status embed: closed, config off, paused, thiếu cụm bắt buộc, available. Kiểm tra trường hợp `ticketRequireCluster: false` và không có cụm để không truy cập `selectedCluster.name` khi null (nguồn hiện tại có đường này).

## Kiểm chứng tối thiểu

- Builder payload: hai hàng bình thường, thêm đúng một hàng khi thiếu cụm; tối đa năm button; staff menu có move; AI tắt/paused/closed; form dài có fence cân bằng.
- Compatibility: giữ route close/claim/quick action cũ; move qua staff menu vẫn đến kiểm tra quyền mục hiện tại.
- Refresh: không edit khi không đổi; có edit khi trạng thái đổi; không ping lại; legacy/new pinned discovery với AI tắt; queue cùng channel đọc snapshot mới; không tạo trùng; phục hồi sau fetch/edit lỗi; channel khác hoạt động độc lập.

Không gọi API, Discord hoặc database trong review này. Chưa có bằng chứng runtime/live; các kiểm tra ở trên là điều kiện của bước triển khai và kiểm chứng tiếp theo.
