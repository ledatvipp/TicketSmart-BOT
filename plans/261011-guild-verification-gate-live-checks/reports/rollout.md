# Kiểm tra vận hành và quyền xác thực — 11/10/2026

Ba category đã cấu hình thật, delivery phản hồi AI đã được xác minh. OAuth và kiểm tra giao diện bằng tài khoản đăng nhập vẫn còn phụ thuộc phiên người dùng/callback.

## Quyền Discord

Guild `1390328557040828569`, role Xác thực `1543196526946291783`:

| Category | ID | Kênh con đã kiểm tra |
| --- | --- | --- |
| TRÒ CHUYỆN | `1390328557695143950` | 3 |
| Live Chat | `1391381175708418180` | 5 |
| Voicee | `1390342102163918960` | 3 |

Đã sửa đúng 14 category/kênh, chỉ bit View Channel: deny @everyone, allow Xác thực cho kênh cộng đồng, bỏ các allow role/cá nhân người thật khác có thể vượt cổng. Giữ các quyền gửi tin, voice, kiểm duyệt khác; giữ quyền xem hiện có của bot. Không đồng bộ toàn bộ overwrite vì kênh con có luật riêng. DEV giữ riêng tư: không cho role Xác thực xem chung, bỏ grant Support; chủ guild/Administrator và bot còn truy cập.

Đọc lại 3.159 thành viên lúc **06:31:58 ngày 11/10/2026**, kiểm tra 43.876 cặp quyền, không có người thật chưa xác thực và không phải admin còn xem được. 3.130 người thường chưa xác thực bị chặn; bốn chủ guild/Administrator vẫn được Discord cho phép vượt overwrite. Một người đã nhận lại role xác thực trước lượt kiểm tra; không gỡ lại role. Các overwrite ngoài ba category/kênh con và định nghĩa quyền role giữ nguyên. [Bằng chứng](guild-gate.json).

Snapshot trước/sau cùng journal fsync riêng tư tại `logs/upgrade/261011-guild-verification-gate/`. Khôi phục bằng đối chiếu từng bit View Channel đã sửa với snapshot/journal và dữ liệu hiện tại; không ghi đè toàn bộ overwrite qua các cập nhật mới. Cấu hình áp dụng cho kênh hiện có; kênh mới đồng bộ category kế thừa quyền, bot ngoài tạo overwrite riêng cần kiểm tra lại. Không thêm job cưỡng chế liên tục.

## Ticket, provider và session thật

Đã tạo **một** ticket thử riêng #768, không phải ticket người chơi, không ping. Discord lưu panel chỉ Gọi staff/Đóng. Provider thật OpenRouter / `anthropic/claude-haiku-5.5` tạo nháp từ chính dữ liệu thử, 1.130 token, reasoning 0, đầu vào 1.785 byte, 3.567 ms. Chỉnh nội dung thử cố định, duyệt qua API theo phạm vi kiểm thử được chủ guild yêu cầu.

Worker bot vận hành bình thường giao đúng một lần: draft **SENT**, outbox **delivered**, attempt 1; đọc lại Discord message `1558625918900240395` đúng nội dung/marker. Duyệt lại bị HTTP 409. Không gọi trực tiếp worker giả, không gọi provider bằng transcript người chơi. Đã đóng ticket thử im lặng qua API bot và xóa riêng kênh có marker sở hữu; giữ transcript/audit/usage. Có backup SQLite nhất quán trước lượt thử. [Bằng chứng](live-ticket.json).

API refresh cookie thật trả token/user, không trả refresh credential trong JSON, cookie HttpOnly; logout thu hồi đúng phiên thử được tạo và xoay. Không thử replay refresh trên tài khoản chủ guild vì cơ chế phát hiện reuse có thể thu hồi các phiên thật khác. OAuth state sai trả HTTP 400 trước exchange.

## Sửa phiên dashboard và xác minh

Backend đã dùng cookie HttpOnly nhưng frontend cũ chờ refreshToken trong JSON/sessionStorage, nên không gia hạn và bỏ qua revoke khi logout. Năm regression ban đầu thất bại trước sửa. Đã chuyển frontend sang cookie, cập nhật quyền từ kết quả refresh, chia sẻ một lượt refresh, luôn revoke khi logout. Review độc lập tái hiện hai race: /me cũ ghi đè người mới và 401 cũ replay request dưới tài khoản mới. Đã gắn request với phiên/revision/actor, loại response cũ; xếp tuần tự các request thay cookie để response refresh/logout cũ không thay cookie login mới trong cùng trang. Các tab vẫn chia sẻ cookie trình duyệt. [Review](auth-review.md).

Chín regression tập trung và **413/413 full isolated tests** qua, không skip/fail. 21 migration SQLite tạm, đủ 50 bảng, không lỗi khóa ngoại. Syntax 260 JS/34 Vue, security source scan và Vite build 169 module qua. API hiện phục vụ asset build mới `/assets/index-DBS_rbsh.js`, hash khớp file build. Health database `ok`, phiên bản 7.3.5. Chỉ sửa ba file frontend auth/API và thêm regression; không đổi schema, secret hoặc quyền backend. [Log suite/migration](verification.log).

## Phần chưa xác minh

Browser đã mở `/ai`, chuyển đúng tới login và tới trang OAuth của ứng dụng Discord, rồi cần người dùng đăng nhập. Phiên browser hiện chưa đăng nhập; đã yêu cầu người dùng tiếp quản. Callback đăng ký hiện là `http://103.216.126.10:25555/auth/callback`; origin này không trả health trong timeout 8 giây từ máy đang chạy, trong khi localhost:25555 tốt. Bắt đầu login ở localhost cũng không chia sẻ state cookie với callback khác origin. Không đổi secret/redirect hoặc Developer Portal ngoài phạm vi đã chốt.

Chưa chứng minh OAuth đầy đủ, Playground sau đăng nhập bằng browser, render/tương tác Discord bằng tài khoản người dùng, transcript/rating DM thực tế. Panel và delivery được chứng minh riêng bằng API/provider/worker/Discord read-back; không coi đó là bằng chứng visual hoặc OAuth. Cần bắt đầu login trên đúng origin callback khi origin đó truy cập được, rồi tiếp tục bằng tài khoản có quyền.
