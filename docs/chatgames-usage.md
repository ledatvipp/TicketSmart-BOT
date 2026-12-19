# Hướng dẫn ChatGames

Cập nhật: 04/10/2026. Tài liệu mô tả mã nguồn hiện tại; chưa xác nhận triển khai hoặc kiểm tra trên Discord thật.

## Người chơi

Chờ câu hỏi trong kênh chơi, rồi gõ đáp án trực tiếp trong kênh. Người trả lời đúng đầu tiên được hệ thống ghi nhận sẽ nhận EXP thưởng của vòng đó. Mỗi vòng chỉ có một người thắng.

Mặc định: **25–35 phút** chờ giữa các vòng, **60 giây** trả lời, thưởng **+50–60 EXP**, tối đa **5 lượt/người/vòng**, cách nhau **1 giây**. ChatGames mặc định tắt; admin có thể thay đổi các giá trị này.

- Đáp án chữ hỗ trợ tiếng Việt có dấu hoặc không dấu, không phân biệt hoa/thường; vẫn cần khớp một đáp án được chấp nhận.
- Đáp án toán cần nhập số nguyên trực tiếp, chẳng hạn `16`. Nếu đáp án là `16`, các chuỗi `-16`, `1.6`, `1,6`, `+16`, `16.0`, `**-16**`, `(-16)` hoặc `–16` không được tự chuyển thành `16`.
- Khi yêu cầu xác minh được bật và danh sách role xác minh Level Chat có cấu hình, bạn cần ít nhất một role trong danh sách đó. Danh sách trống thì điều kiện này không chặn chơi.
- Tin nhắn gửi quá nhanh hoặc sau khi hết lượt không được xét thắng. Thời hạn tính từ thời điểm Discord tạo tin nhắn câu hỏi.

| Lệnh | Công dụng |
| --- | --- |
| `/chatgames help` | Xem riêng cách chơi, kênh, chủ đề và cấu hình hiện tại; chỉ đọc, không đổi cấu hình hay mở vòng chơi. |
| `/chatgames me` | Xem số lần thắng, tốc độ nhanh nhất/trung bình và 5 lần thắng gần nhất. |
| `/chatgames leaderboard [limit]` | Xem bảng tốc độ; `limit` từ 1–20, mặc định 10. Ưu tiên thời gian trả lời nhanh nhất, sau đó số lần thắng và các tiêu chí phụ. |

## Admin

`/chatgames config` yêu cầu **Administrator** hoặc một role trong `chatLevelConfig.adminRoleIds` của Level Chat. Không thêm tùy chọn thì chỉ xem cấu hình riêng; thêm tùy chọn để cập nhật phần tương ứng.

| Tùy chọn `/chatgames config` | Giá trị / ý nghĩa |
| --- | --- |
| `enabled` | Bật hoặc tắt; mặc định `false`. |
| `channel` | Chọn kênh văn bản chơi. Khi chưa có ID kênh, bot tìm đúng một kênh tên `chat-chung`; nếu không có hoặc trùng tên thì không đăng câu hỏi. |
| `category` | `all`, `minecraft`, `vietnam`, `arithmetic` (Toán nhanh); mặc định cả ba chủ đề. Chọn một chủ đề sẽ thay danh sách hiện tại bằng chủ đề đó. |
| `min-minutes`, `max-minutes` | Khoảng chờ 1–1440 phút; mặc định 25–35. Giá trị tối đa phải ≥ tối thiểu. |
| `answer-seconds` | 10–600 giây; mặc định 60. |
| `bonus-min`, `bonus-max` | 1–1000 EXP; mặc định 50–60. Giá trị tối đa phải ≥ tối thiểu. |
| `max-attempts` | 1–30 lượt/người/vòng; mặc định 5. |
| `cooldown-seconds` | 0–30 giây giữa lượt được xét; mặc định 1. |
| `no-repeat` | Tránh 0–100 câu gần nhất trong kênh; mặc định 10, đặt 0 để tắt chống lặp. |
| `verified-only` | Yêu cầu role xác minh đã cấu hình; mặc định `true`. Dùng danh sách `requiredVerifiedRoleIds` của Level Chat. |
| `show-answer` | Hiện đáp án khi có người thắng **và** khi hết giờ; mặc định `true`. Dùng khóa cấu hình hiện có `announceExpiredAnswer`. |

Ví dụ bật tại kênh đã chọn: `/chatgames config enabled:true channel:#chat-chung`. Đổi cả hai đầu khoảng trong cùng lệnh nếu cần: `/chatgames config min-minutes:25 max-minutes:35 bonus-min:50 bonus-max:60`.

Cấu hình số phải là số nguyên trong giới hạn. Bot và API dùng chung bộ kiểm tra; cấu hình không hợp lệ bị từ chối trước khi lưu.

Chống lặp ưu tiên câu ngoài cửa sổ gần đây trên các chủ đề đang bật. Khi chỉ dùng câu tĩnh và tất cả đều nằm trong cửa sổ, bot dùng lại câu lâu nhất trong cửa sổ trên các chủ đề đó. Toán nhanh thử tạo câu mới, rồi tìm một phép cộng chưa dùng nếu bộ ngẫu nhiên liên tục tạo câu trùng.

## Vận hành và khôi phục

- Lần đầu bật ở một kênh chưa có lịch, bot lên lịch chờ theo khoảng cấu hình; không đăng ngay. Scheduler kiểm tra khoảng mỗi 15 giây nên thời điểm thực tế có thể trễ hơn lịch một chút.
- Khi scheduler xử lý việc tắt ChatGames hoặc chuyển sang kênh hợp lệ khác, vòng đang chờ/đang mở ở kênh cũ được hủy và lịch chờ được cập nhật theo khoảng cấu hình, giải phóng lịch giữ vòng 24 giờ. Bật lại hoặc quay lại kênh cũ sẽ tiếp tục theo lịch đã cập nhật.
- Vòng chờ chỉ mở sau khi Discord xác nhận tin nhắn câu hỏi. Lỗi gửi chắc chắn thất bại hủy vòng chờ và lên lịch vòng tiếp theo. Timeout/lỗi chưa chắc đã gửi được giữ lại để đối chiếu lịch sử, **không gửi lại câu hỏi đó**.
- Khôi phục chỉ nhận tin nhắn của chính bot hiện tại, không phải webhook, có footer khớp chính xác marker vòng. Mỗi lần tìm đọc tối đa **5 trang × 100 tin nhắn** cho một vòng; nếu chưa đủ, giữ vị trí và đọc tiếp ở tick sau. Khởi động lại sẽ tìm từ tin mới nhất. Discord hỗ trợ tối đa 100 tin nhắn/trang và phân trang bằng `before`: [Get Channel Messages](https://docs.discord.com/developers/resources/message#get-channel-messages).
- Lỗi tải cấu hình/lịch sử tạm thời không chứng minh câu hỏi bị mất. Bot giữ trạng thái để thử lại. Vòng chờ chỉ bị hủy vì không tìm thấy sau khi đã duyệt đủ khoảng lịch sử liên quan và đã chờ hơn 2 phút.
- Tin nhắn câu hỏi được sửa thành kết quả, vẫn giữ nội dung câu hỏi; việc công bố đáp án theo `show-answer`. Lỗi sửa tin nhắn tạm thời được thử lại.

## Nạp bản cập nhật và kiểm tra

Khởi động lại bot theo quy trình vận hành hiện có để nạp mã mới. Luồng `ready` đăng ký các slash command đã tải, bao gồm `/chatgames help` và tùy chọn mới; kiểm tra log đăng ký thành công. Nạp lại tiến trình backend API nếu tiến trình đó đang chạy mã dịch vụ/API cũ.

Bản nâng cấp mã nguồn này **không thêm migration hoặc biến môi trường**. Cài đặt mới vẫn cần chạy migrations và tạo Prisma client theo quy trình dự án; schema ChatGames đã có trong migration `20261003000000_chat_games`. Cấu hình đã lưu tiếp tục được giữ.

Kiểm tra ở guild thử nghiệm: xem help/config, bật tại đúng kênh, trả lời đúng/sai/quá nhanh/hết lượt, kiểm tra EXP và bảng thành tích, thử tài khoản thiếu role xác minh, hết giờ và `show-answer:false`. Kiểm tra khôi phục sau gián đoạn gửi; không dùng thành công của kiểm tra mã nguồn để kết luận các thao tác Discord này đã chạy thật.

## Nguồn câu hỏi Việt Nam

Bốn câu được làm rõ đã đối chiếu với tài liệu du lịch:

- Bánh phở làm từ gạo: [A foodie guide to Vietnam's noodles](https://vietnam.travel/things-to-do/noodles-of-vietnam).
- Hội An có đèn lồng và Chùa Cầu: [10 essential things to do in Hoi An](https://vietnam.travel/things-to-do/top-things-to-do-hoi-an).
- Bánh pía Sóc Trăng có nhân sầu riêng, trứng muối: [Pia Cakes in Soc Trang](https://www.vietnamtourism.org.vn/vietnam-cuisine/cake/pia-cakes-in-soc-trang.html).
- Kẹo dừa nổi tiếng ở Bến Tre: [Dining in the Delta](https://vietnam.travel/things-to-do/dining-mekong-delta).

## Tham chiếu mã nguồn

- [Lệnh ChatGames](../src/bot/commands/chatgames.js), [scheduler và embed](../src/bot/jobs/chatGames.js).
- [Câu hỏi, lượt trả lời và EXP](../src/services/chatGameService.js), [mặc định và bộ kiểm tra cấu hình](../src/services/chatLevelService.js).
- [API cập nhật cấu hình](../src/api/controllers/chatGameController.js), [đăng ký lệnh khi bot ready](../src/bot/events/ready.js), [migration ChatGames](../prisma/migrations/20261003000000_chat_games/migration.sql).
