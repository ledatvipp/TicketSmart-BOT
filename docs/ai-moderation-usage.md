# Hướng dẫn AI quản trị, SmartLearn và kiểm duyệt nhẹ

Cập nhật: 11/10/2026. Theo [kế hoạch AI quản trị và reset role xác minh](../plans/261010-2052-admin-ai-moderation-and-targeted-verification-role-reset/plan.md), đã sao lưu riêng source, encryption environment và SQLite nhất quán; migration `20261010140000_admin_ai_drafts` đã áp dụng. Supervisor đã mở API/bot, health tại `localhost:25555` báo database tốt, bot **IS7MC NETWORK#3833** ready và dashboard build được phục vụ. Test provider thật **OpenRouter / anthropic/claude-haiku-5.5** trả `OK`, 22 token, reasoning 0. Reset role thật hoàn tất: 216 người, không còn holder tại thời điểm reset và role khác giữ nguyên; xem [bằng chứng đọc lại](../plans/261010-2052-admin-ai-moderation-and-targeted-verification-role-reset/reports/role-final.json).

Ngày 11/10 đã kiểm tra thêm ticket thử riêng #768: panel hai nút được Discord lưu, tạo/sửa/duyệt nháp qua API, worker thật giao phản hồi **SENT**, đọc lại đúng nội dung/marker và chỉ một message, duyệt lần hai bị chặn HTTP 409. Model thật dùng 1.130 token, reasoning 0; không gửi dữ liệu ticket người chơi cho lượt thử này. Kênh thử đã xóa, ticket đã đóng, transcript/audit giữ lại. [Bằng chứng](../plans/261011-guild-verification-gate-live-checks/reports/live-ticket.json). OAuth và render/tương tác bằng tài khoản người dùng trên trình duyệt vẫn cần phiên đăng nhập và callback truy cập được.

Dashboard đã sửa gia hạn/đăng xuất bằng refresh cookie HttpOnly, cập nhật quyền mới sau gia hạn, chống phản hồi/request cũ lẫn sang tài khoản mới. Các request thay cookie trong cùng trang được xếp tuần tự; các tab vẫn chia sẻ cookie của trình duyệt. Không lưu refresh credential trong sessionStorage. API refresh/logout bằng cookie thật và từ chối OAuth state sai đã được xác minh; đây không phải bằng chứng hoàn tất OAuth. [Review](../plans/261011-guild-verification-gate-live-checks/reports/auth-review.md), [báo cáo vận hành](../plans/261011-guild-verification-gate-live-checks/reports/rollout.md).

## Chính sách đang áp dụng

`aiAdminOnly` mặc định **true**; giá trị thiếu hoặc không hợp lệ cũng chặn model cho người chơi. Chỉ tài khoản dashboard **ADMIN** còn `config.manage` được chủ động test provider, phân tích hoặc tạo bản nháp. Chat tag bot, AI trong ticket, moderation nền và học Q&A không gọi completion; embedding cũng bị chặn trong chế độ này. FAQ, học nguồn và chống spam dùng quy tắc. `aiAdminOnly:false` chỉ dành cho tương thích luồng cũ, không thuộc cấu hình IS7MC đã duyệt.

Guild IS7MC: `1390328557040828569`. Sáu kênh đã cấu hình cho thu thập Q&A và kiểm duyệt:

```text
1509925929722445864
1412018905399951431
1480113802761732187
1493617706010935457
1500489563477639208
1502994644450152551
```

Đây là các nguồn có cổng thành viên; chọn kênh không làm nội dung trở thành công khai. Bot và người duyệt phải còn quyền đọc nguồn. Q&A từ các nguồn này giữ **PRIVATE**, cần duyệt và xác nhận xuất bản rõ ràng trước khi dùng công khai. Không mở rộng sang staff, log, word game, ảnh, DM, private thread hoặc ticket riêng. FAQ hỗ trợ cả sáu kênh thành viên đã chọn, chỉ dùng bài Knowledge **PUBLIC / PUBLISHED** và kiểm tra quyền bot/người hỏi trước khi trả lời.

FAQ, learning và moderation đã bật trong cấu hình sáu kênh; AI người chơi/embedding và timeout/slowmode tự động đã tắt. ChatLevel/ChatGames trước đó đang tắt và giữ nguyên. Khi bật, role yêu cầu vẫn là `1543196526946291783`; reset role không thay XP, cấu hình game hoặc dữ liệu xác minh bên ngoài.

## Chuẩn bị và nâng cấp

Theo [README](../README.md), giữ cấu hình hiện có, sao lưu SQLite nhất quán và encryption key vào kho riêng trước mỗi nâng cấp. Chạy `npm run db:generate`, `npm run db:deploy`, `npm run build`, rồi khởi động theo quy trình vận hành. Migration bổ sung gồm cấu hình AI/moderation và bảng `AdminAiDraft`; không dùng `db:push`. `npm start` chạy supervisor và chuẩn bị Prisma/migration trước khi mở API/bot.

Bot đăng ký intents `Guilds`, `GuildMessages`, `MessageContent`, `GuildMembers`, `GuildModeration`. Bật **Message Content Intent**, **Server Members Intent** trong Developer Portal và cấp quyền/hierarchy theo tính năng. Khi rollback runtime, giữ schema bổ sung và dữ liệu audit/outbox. Không chép database cũ đè các lượt ghi mới nếu chưa có quyết định phục hồi dữ liệu.

## Provider và dữ liệu gửi ra ngoài

ADMIN mở **AI & MiniMax**, chọn MiniMax trực tiếp hoặc OpenRouter, model, lưu key rồi bấm **Test model đã chọn**. Chỉ kết quả provider trả `OK` mới chứng minh test thành công. Key dashboard được mã hóa AES-256-GCM bằng `WEBHOOK_ENCRYPTION_KEY`; chỉ hiển thị hint. Key dashboard ưu tiên hơn key môi trường cùng provider; xóa key dashboard có thể khiến runtime dùng lại `MINIMAX_API_KEY` hoặc `OPENROUTER_API_KEY` hiện có.

MiniMax mặc định `MiniMax-M3`, dùng `https://api.minimax.io/v1/chat/completions`. `miniMaxMaxCompletionTokens` mặc định 4096, phạm vi 256–32768, gửi qua `max_completion_tokens`. Tác vụ hỗ trợ quản trị giới hạn output riêng **900 token**, tắt reasoning: MiniMax `thinking.type=disabled`, OpenRouter `reasoning.enabled=false`. Output rỗng, bị cắt hoặc sai schema bị từ chối. Không gửi reasoning ra Discord.

Bộ đếm completion/request/lỗi/token lưu theo guild/provider/model/mục đích, tồn tại qua restart; không lưu prompt hoặc câu trả lời trong bộ đếm. Embedding và request bị chặn trước runtime không nằm trong số liệu này; số liệu không thay báo cáo billing. Trạng thái có key chưa chứng minh model hoạt động.

## Playground ADMIN: chọn nguồn, sửa rồi duyệt

Trong **AI & MiniMax → Thử AI**, chọn tác vụ và đúng ticket, candidate Knowledge, cấu hình guild hoặc hồ sơ moderation có thật. Luồng này không tự quét toàn bộ database hoặc giữ lịch sử chat. Chọn nguồn quyết định dữ liệu được gửi; câu hỏi tự do không cấp quyền đọc thêm bảng. Dữ liệu đã lọc vẫn cần ADMIN đọc trước khi gửi provider.

| Tác vụ | Kết quả sau khi đọc, sửa và xác nhận |
| --- | --- |
| Tóm tắt ticket | Lưu `aiSummary` nội bộ; không gửi người chơi. |
| Soạn phản hồi ticket | Xếp một delivery bền vững, trạng thái **QUEUED**; chưa có nghĩa đã gửi. |
| Biên tập Knowledge | Tạo candidate **NEEDS_ADMIN / ADMIN_REQUIRED**, giữ provenance riêng và bài đích; không tự bỏ phiếu hay xuất bản. |
| Đề xuất cấu hình | Chỉ cập nhật các trường FAQ, SmartLearn và moderation được cho phép; không sửa provider/key, không bật AI công khai, timeout hoặc slowmode tự động. |
| Phân tích moderation | Chỉ đọc bằng chứng và đưa gợi ý; không tạo quyết định phạt hoặc tác vụ Discord. |

Bản nháp lưu trong SQLite, gắn người tạo, guild, nguồn đích, fingerprint và revision. Có thể tải lại sau restart, chỉnh nội dung rồi duyệt trong **10 phút** từ lúc tạo; chỉnh sửa không kéo dài hạn. Đọc/sửa/duyệt đều lấy lại ADMIN và quyền nguồn. Nguồn hoặc quyền thay đổi thì tải lại/tạo bản nháp mới. Khi đang tạo, hệ thống kiểm tra nguồn/quyền lần nữa sau khi provider hoàn tất.

Duyệt cần xác nhận rõ ràng và đúng revision. Backend dùng cập nhật có điều kiện theo trạng thái/revision/hạn (**CAS**) để chỉ áp dụng một lần; ghi dữ liệu hoặc outbox cùng audit trong transaction. Lỗi audit hủy thao tác. Bản nháp cấu hình không được hạ ngưỡng FAQ dưới **0.85** hoặc độ chênh dưới **0.15**. Bản nháp Knowledge vẫn phải qua SmartLearn review.

Giao diện hiển thị model thực tế, token, byte đầu vào, thời gian xử lý và phạm vi nguồn/guild có giới hạn (`elapsedMs`, `dataScope`). Đã tạo bản nháp cấu hình thật trạng thái **DRAFT** bằng OpenRouter / `anthropic/claude-haiku-5.5`: 1.572 token, reasoning 0, đầu vào 2.841 byte, gắn guild/nguồn. Chưa duyệt/applied bản nháp thử này; kết quả tạo không chứng minh delivery Discord.

### Trạng thái phản hồi ticket

Worker kiểm tra lại ticket còn mở, fingerprint, người duyệt và quyền đọc/gửi trước lượt gửi đầu tiên. Chỉ gửi nội dung đã sửa và duyệt, hiện danh tính staff, tắt mentions, dùng nonce và marker cố định.

| Trạng thái | Cách xử lý |
| --- | --- |
| **QUEUED** | Đã duyệt và chờ worker; chưa xác nhận giao Discord. |
| **SENT** | Có bằng chứng gửi hoặc tìm lại đúng tin bot cùng Discord message ID. |
| **CANCELLED** | Hết hạn, nguồn/quyền/ticket không còn phù hợp; đọc lý do trước khi tạo lại. |
| **UNCERTAIN** | Không xác minh được kết quả lần gửi trước; worker không gửi lại mù quáng. |
| **FAILED** | Delivery hết lượt thử; kiểm tra lỗi và trạng thái Discord. |

Sau mất ACK, worker tìm marker của đúng bot trong 100 tin gần nhất; không thấy thì kết thúc với **UNCERTAIN**, không suy ra chắc chắn chưa gửi. Staff phải mở kênh ticket trên Discord, kiểm tra nội dung/marker và audit/outbox trước khi tạo bản nháp thay thế. Không bấm tạo/gửi lại liên tục vì có thể làm trùng phản hồi.

### Ngân sách và bảo vệ ngữ cảnh

| Giới hạn | Hành vi |
| --- | --- |
| Đầu vào | Tối đa 16.000 byte UTF-8 sau serialize instructions/messages; yêu cầu tối đa 2.000 ký tự. |
| Ngữ cảnh | Tối đa 6.500 byte JSON hợp lệ, mẫu có giới hạn; giữ bằng chứng đầu/mới nhất khi cần rút gọn. |
| Output | Tối đa 900 completion token; không tự bật reasoning để vượt ngân sách. |
| Yêu cầu | Theo actor/guild: cách nhau 10 giây, tối đa 30 yêu cầu/giờ; một công việc provider cùng lúc. |
| Cache | 2 phút, gắn actor/ACL/provider/model/key/nguồn/tác vụ; đọc lại quyền trước khi dùng. |

Cache/rate limit hỗ trợ nằm trong tiến trình API, mất khi restart, không điều phối nhiều API. `estimatedInputTokens` là ước lượng byte; `usage` do provider trả. Cache/chung công việc báo 0 token mới cho lần đó. Bấm **Dừng lại** chỉ ngừng chờ ở giao diện; request đã gửi vẫn có thể hoàn tất/tính phí. Giao diện xóa trạng thái riêng và bỏ kết quả async khi danh tính/quyền đổi.

Bộ lọc che credential JSON, token/key, email, ID dài và private key thường gặp, nhưng không bảo đảm xóa mọi dữ liệu cá nhân tự do. Dữ liệu nguồn là tham khảo không đáng tin, không phải chỉ dẫn thực thi. Ticket vẫn cần `ticket.view`, `ticket.viewInternal`, phạm vi option; nguồn Knowledge/moderation cần quyền đọc mọi kênh bằng chứng.

Luồng kiểm tra database cũ chỉ đọc catalog cho phép với mẫu tối đa 25 dòng/bảng; `Staff`, bảng credential/authentication, SQL tùy ý và filesystem bị từ chối. Ticket schema chưa có `guildId`, nên phạm vi ticket là bản cài đặt/option và được gắn guild cấu hình. Không tự sửa database, chạy console hoặc gửi phản hồi khi chưa duyệt.

## Tóm tắt AI trong sidebar ticket

Sidebar **Tóm tắt AI · nội bộ** là luồng preview riêng. Với `aiAdminOnly:true`, tạo preview cần ADMIN; vẫn kiểm tra quyền ticket/option. Ngữ cảnh dùng form đã lọc, metadata, tin đầu và tối đa 12 tin mới nhất, không gửi toàn bộ transcript.

**Duyệt và lưu** cần `ticket.workflow`, xác nhận, cùng actor/guild/ticket và fingerprint còn nguyên. Preview không ghi database; chữ ký hết hạn 10 phút và mất hiệu lực khi API restart. Luồng này khác bản nháp bền vững trong Playground. Backend lưu summary/audit cùng transaction; nội dung nội bộ không xuất hiện trong response/realtime công khai. Không dùng tóm tắt thay bằng chứng hoặc hứa bồi thường khi chưa kiểm tra nguồn.

## FAQ theo quy tắc

Bật `smartSupportEnabled`, `smartKnowledgeEnabled`, chọn `smartSupportChannelIds` và ánh xạ cụm. Danh sách rỗng vô hiệu hóa FAQ. Chỉ trả nguyên nội dung bài **PUBLIC / PUBLISHED**, đúng cụm, điểm đầu **≥0.85**, chênh với bài thứ hai **≥0.15**. Tìm kiếm từ khóa với `embeddings:false`; không gọi model viết hoặc phân loại câu trả lời. Thiếu/không rõ bằng chứng thì im lặng để staff tiếp tục hỗ trợ.

Cooldown FAQ: **60 giây/người trong guild**, **30 giây/kênh**. Trước khi trả lời, lấy lại cấu hình, roles, bot, người hỏi và kênh: bot cần View Channel, Read Message History, Send Messages, Embed Links; người hỏi cần View Channel và Read Message History. Tắt mentions. Tag bot không mở chat AI trong chế độ ADMIN-only. Kênh thành viên được chọn nhận FAQ đã duyệt mà không làm nguồn Q&A riêng thành công khai.

## SmartLearn: Q&A trực tiếp và duyệt nguồn riêng

Bật cả `smartLearnEnabled` và `conversationLearningConfig.enabled`, chọn sáu kênh nguồn/helper role. Chỉ thu cặp câu hỏi thật của người chơi và **staff trả lời trực tiếp bằng Reply** trong cùng kênh. Không gom chat ngẫu nhiên để AI tự tìm đáp án. Bộ trích xuất dùng quy tắc, lọc nội dung, lấy lại hai tin/quyền helper trước khi ghi candidate. Chờ idle mặc định 30 giây, buffer tối đa 50 tin liên quan.

Ticket đã đóng dùng `extractResolvedTicketKnowledge` theo quy tắc và quyền staff/option hiện tại. Đóng ticket/enqueue trích xuất cùng transaction; worker giữ lease/retry qua restart. Không gọi provider trích xuất, không giữ ticket mở khi trích xuất lỗi.

Nguồn có cổng thành viên hoặc ticket riêng giữ **PRIVATE**, kể cả nguồn sau đó mở công khai. Reviewer đọc mọi nguồn/provenance rồi duyệt. Nguồn riêng cần xác nhận **đồng ý xuất bản công khai câu trả lời**; nội dung riêng chỉ gửi DM tới reviewer có quyền. Số phiếu vẫn theo cấu hình: mặc định ứng viên đủ chất lượng cần 2 phiếu hợp lệ hoặc 1 admin; ứng viên cần admin phải có phiếu admin. Bản biên tập từ Playground luôn tạo ứng viên cần admin, chưa có phiếu.

Mỗi lần xem/duyệt/xuất bản kiểm tra quyền reviewer, role hiện tại, `View Channel` và `Read Message History` trên mọi nguồn. Phiếu gắn fingerprint; đổi nội dung/nguồn hoặc mất quyền làm phiếu cũ không hợp lệ. Ticket đã xóa kênh chỉ dùng transcript đúng ticket/tin khi Discord xác nhận kênh đã xóa và reviewer có quyền ticket/option; không fallback cho lỗi quyền, rate limit hoặc kết nối.

## Moderation theo quy tắc

Trong **Kiểm duyệt nhẹ → Cấu hình**, chọn sáu kênh, role miễn và kênh log staff. Bot bỏ qua DM, ticket, webhook, bot, owner, Administrator, staff/role miễn. Kênh có cổng thành viên chỉ được quan sát khi bot còn quyền đọc. Với `aiAdminOnly:true`, legacy `aiEnabled`, `autoTimeoutSpam`, `slowmodeEnabled` bị vô hiệu hóa khi xử lý.

| Trường hợp | Điều kiện và phản hồi |
| --- | --- |
| Spam | Cùng người gửi có ≥5 tin tương tự ≥90% trong 15 giây, hoặc cùng nội dung ở ≥3 kênh chọn trong 30 giây. Tạo bằng chứng, nhắc; xóa nếu `autoDeleteSpam` bật. |
| Domain bị chặn | Khớp đúng domain/domain con trong `blockedDomains`; tạo hồ sơ/xóa link theo policy. Một link/attachment bình thường không tự là spam. |
| Invite Discord | Mã trong `allowedInviteCodes` hoặc xác minh thuộc guild hiện tại được phép. Invite ngoài guild đã xác minh bị chặn khi `blockExternalInvites` bật. |
| Invite không xác minh được | Giữ **REVIEW**, staff kiểm tra; không tự xóa/nhắc do lỗi resolve hoặc chưa biết guild đích. |

Không gọi AI nền, tự timeout, slowmode, kick hoặc ban. Nhắc nhở có cooldown chung **60 giây/người**, kể cả đổi kênh/loại hồ sơ. Đợt liên tục được gộp; tin trùng/edited không nhân bằng chứng. Công kích/tranh cãi và nghi vấn ngoài quy tắc cần staff đọc, có thể dùng phân tích ADMIN chỉ đọc trong Playground.

### Lệnh thủ công

| Lệnh | Tham số chính | Quyền Discord |
| --- | --- | --- |
| `/warn`, `/warnings` | user, reason với warn | Moderate Members |
| `/mute`, `/unmute` | user, reason; mute có minutes 1–40320 | Moderate Members |
| `/kick` | user, reason; cần xác nhận | Kick Members |
| `/ban`, `/unban` | ban: user, reason, xác nhận; unban: userid, reason | Ban Members |
| `/clear` | count 1–100, reason, channel tùy chọn | Manage Messages |
| `/deletemessage` | user, count 1–500, reason, channel tùy chọn | Manage Messages |

Xác nhận kick/ban/xóa tin chỉ dành người khởi tạo, hạn 30 giây. `warn` ghi cảnh cáo/xếp DM; chặn DM không xóa cảnh cáo, số cảnh cáo không tự nâng lên kick/ban. Lệnh xóa tin chỉ ở kênh chọn, trong 24 giờ, quét tối đa 500 tin, batch tối đa 100 ID; đọc lại tác giả/tuổi tin khi thực thi.

Quyền dashboard không thay quyền Discord. Bot/người chạy cần quyền nguồn và hierarchy hiện tại; không xử lý chính người chạy, bot, owner hoặc Administrator. Kênh log phải ẩn với `@everyone`, không mở cho role thường/cá nhân ngoài staff; sai ACL thì ghi lỗi thay vì lộ hồ sơ.

## Outbox, lỗi và kiểm tra vận hành

Hồ sơ/delivery lưu cùng transaction, có dedupe. Outbox có `pending`, `leased`, `retry`, `delivered`, `dead`, tách khỏi trạng thái hồ sơ/bản nháp. **Đã tiếp nhận** chỉ xác nhận xếp việc; `delivered` có thể là tác vụ kết thúc do hủy/hết hạn. Đọc outcome/audit/message ID để xác nhận Discord thật.

Worker kiểm tra lại cấu hình, quyền, hierarchy, nguồn/deadline. Outbox sống qua restart; lịch sử chống spam ngắn hạn trong bộ nhớ bắt đầu lại khi API restart. Nội dung/hash/lý do/payload moderation dọn sau 30 ngày, giữ ID nguồn cho ACL; metadata kết thúc dọn sau 90 ngày. Dọn moderation không xóa delivery ticket/AI quản trị.

| Hiện tượng | Kiểm tra |
| --- | --- |
| Provider có key nhưng lỗi | ADMIN, nguồn key, model/credit/rate limit, lỗi an toàn; không dán key vào log. |
| FAQ im lặng | Điểm/gap, cụm, bài PUBLIC/PUBLISHED, cooldown, allowlist và quyền đọc/gửi hiện tại của bot/người hỏi. |
| Không có Q&A | Hai công tắc, kênh/helper, Reply trực tiếp câu hỏi thật và quyền nguồn hiện tại. |
| Bản nháp không duyệt được | Actor/guild/revision, hạn 10 phút, fingerprint/quyền nguồn. |
| Phản hồi UNCERTAIN/FAILED | Mở Discord kiểm tra marker/nội dung trước khi tạo thay thế, đọc audit/outbox. |
| Không thấy slash command | Bot ready, đăng ký guild/application và mã runtime đã nạp. |

Kiểm tra cục bộ/migration SQLite tạm/build không chứng minh OAuth, ACL, render hoặc delivery thật. Sau rollout cần kiểm tra Discord: panel hai nút/legacy redirect, nguồn ngoài allowlist, helper/reviewer bị thu quyền, duyệt nguồn PRIVATE, spam/invite chưa resolve, và một phản hồi ADMIN đã sửa/duyệt có message ID. Reset role dùng [hướng dẫn riêng](role-reset-usage.md), không đổi XP hoặc dữ liệu xác minh bên ngoài.

## Tham chiếu mã nguồn

- [Policy AI](../src/intelligence/ai-policy.js), [provider](../src/intelligence/aiProvider.js), [ngân sách](../src/intelligence/assistance-budget.js).
- [Bản nháp ADMIN](../src/services/admin-ai-drafts.js), [delivery phản hồi](../src/bot/jobs/admin-reply.js), [ACK](../src/api/controllers/autoActionsController.js), [summary sidebar](../src/services/ticket-ai-summary.js).
- [FAQ](../src/bot/handlers/smartMessageHandler.js), [thu Q&A](../src/bot/handlers/ai-support-handler.js), [SmartLearn](../src/smartlearn/).
- [Moderation](../src/services/moderation-service.js), [policy](../src/moderation/policy.js), [invite](../src/moderation/invites.js), [quyền nguồn](../src/moderation/source-access.js), [lệnh](../src/bot/handlers/moderation-commands.js).
