# Review mã ticket

Ngày: 2026-09-30

Status: DONE

Summary: Mã hiện tại đáp ứng phạm vi trình bày và refresh đã duyệt. Một lỗi so sánh ActionRow được xác minh trong review, đã sửa và kiểm tra lại; không còn finding cần sửa trong phần mã được review.

## Phạm vi

Đối chiếu bản hiện tại và bản sao trước sửa tại `C:/Users/hp/.codex/tmp/ticket-polish-260930`: `ticketPanel.js`, `ticketInteractionHandler.js`, `ticketManager.js`, `ratingHandler.js`, `ticketSmartHandler.js`; đọc helper mới `src/bot/ui/ticket-presentation.js`, kế hoạch, router, close handler và nguồn thư viện Discord đang cài.

## Finding đã sửa và kiểm chứng

`src/bot/handlers/ticketPanel.js:155`: bản đầu của `normalizedRows` giữ các khóa `undefined` của emoji builder và `id` do Discord thêm. Thử nghiệm bằng `buildTicketPanelPayload`, `ActionRow` thật và `isDeepStrictEqual` trả về false cho panel không đổi. Ví dụ builder emoji có `id: undefined`, còn JSON nhận lại không có khóa `id`.

Bản hiện tại loại khóa undefined bằng JSON roundtrip; bỏ ID ở row/component; chuẩn hóa disabled, min/max, option default và emoji animated. Kiểm tra lại API-shaped hydration với ID row/component, bỏ emoji animated và option default: bằng nhau trong cả bốn tổ hợp AI bật/tắt và cụm có/thiếu. Trường custom emoji ID vẫn được giữ vì chỉ bỏ ID ở row/component.

## Kết quả đối chiếu yêu cầu

| Yêu cầu | Kết quả | Bằng chứng |
| --- | --- | --- |
| Hai hàng panel, chọn cụm khi cần | PASS | Một hàng player tối đa 5 nút và `ticket_staff_actions`; chọn cụm thêm một hàng |
| Route và quyền hiện tại | PASS | ID player cũ; `ticket_close` vẫn đến close handler; staff `move` gọi handler hiện có với `canMoveCurrentTicket` |
| Không lỗi reply sau defer | PASS | Staff action có whitelist; claim/move rẽ nhánh trước defer; nhánh update/refresh sau defer dùng `editReply` |
| Không thông báo update thành công khi API update thất bại | PASS | Null response trả lời lỗi trước rename priority hoặc ping urgent |
| Form nằm trong giới hạn | PASS | Budget mỗi mục trước khi ghép; giới hạn nhãn; thay triple backtick; không sửa dữ liệu lưu |
| AI state dựa config/trạng thái | PASS | Status helper xử lý closed/resolved, config off, paused, thiếu cụm; panel nút phản ánh khả dụng |
| Tìm panel cũ và mới | PASS | Predicate giữ ID cũ và bổ sung staff menu/details; ID trực tiếp kiểm tra bot author |
| Timestamp ổn định | PASS | Chỉ dùng openedAt hợp lệ; không tạo thời gian mới mỗi refresh |
| Không ping lại khi refresh | PASS | Payload refresh dùng parse/users/roles rỗng và repliedUser false; initial create vẫn có allowed IDs |
| Refresh tuần tự và phục hồi | PASS cục bộ | Queue theo channel; caller phải chờ đọc lại ticket; finally chỉ xóa operation cuối; catch lỗi trả null |
| Lifecycle/data/contracts giữ nguyên | PASS qua diff | Không đổi schema, config, quyền hoặc DB patch của AI; đổi AI score chỉ xóa khỏi embed, vẫn lưu backend |

## Kiểm chứng cục bộ trong review

- Thư viện đã cài: discord.js 14.27.0. Đọc `Embed.equals` và `ActionRow.toJSON` trực tiếp; `Embed.equals(payloadBuilder.toJSON())` đúng với embed nhận lại có `type: rich`.
- Form 1 đến 6 mục, nhãn 500 ký tự và giá trị 5000 ký tự: đầu ra tối đa 1024 ký tự, không còn triple backtick. Không đọc hoặc ghi dữ liệu cá nhân.
- Harness trong bộ nhớ dùng nguyên hàm normalize/queue/refresh từ mã nguồn, API callbacks cục bộ và Message chứa Embed/ActionRow thật: hai refresh đồng thời gửi đúng một panel; caller queued đọc ticket mới và hiển thị priority mới; lần kế tiếp không edit; fetch lỗi trả null, lần sau hoạt động lại.
- Kiểm tra diff: manager/rating thay copy/nút trình bày; Smart handler vẫn giữ evidence/triage/priority/tag patch, log và luồng escalation.

## Giới hạn

Không gọi API thực, Discord, database hoặc khởi động bot. Harness chỉ xác minh hàm trong bộ nhớ, không chứng minh Discord live hoặc nhiều process đồng thời. Unit suite, syntax, migration checks và web build thuộc bước kiểm chứng của controller/test agent; review này không tự nhận các kết quả đó đã chạy.
