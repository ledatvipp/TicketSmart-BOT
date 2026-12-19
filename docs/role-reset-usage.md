# Reset role khi xây dựng lại Discord

Cập nhật: 11/10/2026. Công cụ độc lập, không có slash command và không chạy cùng bot. Reset đúng role xác minh IS7MC đã hoàn tất và đọc lại Discord lúc **21:58:41 ngày 10/10/2026** (Asia/Saigon).

## Category yêu cầu xác thực

Ngày 11/10/2026 đã cấu hình ba category và 11 kênh con hiện có:

| Category | ID |
| --- | --- |
| TRÒ CHUYỆN | `1390328557695143950` |
| Live Chat | `1391381175708418180` |
| Voicee | `1390342102163918960` |

`@everyone` bị từ chối View Channel; role Xác thực `1543196526946291783` được xem các kênh cộng đồng. Các role thường/staff không còn quyền View Channel riêng để vượt qua xác thực. Chỉ thay bit View Channel, giữ các bit gửi tin/kết nối/kiểm duyệt khác và quyền xem hiện có của bot. Kênh DEV tiếp tục riêng tư, không mở cho mọi người đã xác thực; quyền xem riêng của Support đã gỡ, chủ guild/Administrator và bot còn truy cập.

Đọc lại 3.159 thành viên và 43.876 cặp quyền thành viên/kênh: không có thành viên người thật chưa xác thực, không phải admin còn xem được. Bốn tài khoản chủ guild/Administrator vẫn vượt qua mọi overwrite theo [cơ chế Discord](https://docs.discord.com/developers/topics/permissions); không thu hồi quyền quản trị của họ. Một người đã nhận lại role xác thực trước lượt kiểm tra này; không reset thêm role.

[Bằng chứng](../plans/261011-guild-verification-gate-live-checks/reports/guild-gate.json). Snapshot trước/sau và journal nằm trong kho riêng `logs/upgrade/261011-guild-verification-gate/`, có ACL hạn chế. Khi cần khôi phục, đối chiếu snapshot/journal và quyền hiện tại, chỉ khôi phục bit View Channel đã sửa; không chép đè toàn bộ overwrite lên các thay đổi mới. Kênh mới đồng bộ category nhận quyền category; kênh do bot khác tạo với overwrite riêng cần được kiểm tra riêng. Đây là cấu hình Discord cho các kênh hiện có, không thêm job cưỡng chế quyền liên tục.

## Gỡ đúng role xác minh IS7MC

Đợt này chỉ gỡ role `1543196526946291783` trong guild `1390328557040828569`, operator `877921590573166693`. Dùng chế độ **`--remove-role`**, không dùng full reset bên dưới. Chế độ này gồm mọi người thật đang giữ role, kể cả staff, owner và operator; bot được bỏ qua. Chỉ role đích bị gỡ, giữ mọi role khác, XP/level và dữ liệu xác minh bên ngoài.

Kết quả thật: đọc lại **3.158 thành viên**, gỡ thành công **216 người thật** gồm **4 staff**, không skip và không lỗi chưa xử lý; còn **0 người / 0 bot** giữ role đích. Phiên đầu hoàn tất 119 người, 97 lượt lỗi tạm thời; sau preview mới cho đúng 97 người còn lại, phiên hai hoàn tất 97/97. Journal chỉ ghi thao tác gỡ role đích; các role khác của cả 216 người được kiểm tra giữ nguyên. Không chạy lại hai snapshot đã apply; giữ cả hai snapshot/journal nếu cần restore. [Bằng chứng kết quả](../plans/261010-2052-admin-ai-moderation-and-targeted-verification-role-reset/reports/role-final.json).

Chạy từ gốc dự án với `GUILD_ID` đúng guild trên:

```powershell
node scripts/reset-member-roles.js --operator 877921590573166693 --remove-role 1543196526946291783
```

Preview mặc định không đổi role. Công cụ tải tất cả thành viên để đếm, nhưng snapshot targeted chỉ lưu người thật cần gỡ role. Kiểm tra `policyMode: "remove-role"`, `removeRoleId`, `counts` và từng cặp `beforeRoleIds`/`afterRoleIds`: chênh lệch duy nhất phải là role đích. Không dùng chung `--remove-role` với `--default-role` hoặc `--keep-role`.

Giữ snapshot/journal trong kho riêng. Sau khi kiểm tra snapshot mới, thay `SNAPSHOT_ID` bằng đúng file được preview tạo:

```powershell
node scripts/reset-member-roles.js --apply --snapshot "logs/role-reset/SNAPSHOT_ID.json" --operator 877921590573166693 --confirm-guild 1390328557040828569
```

Apply lấy policy từ snapshot, không truyền lại `--remove-role`. Bot/operator cần Manage Roles hiện tại; role đích phải tồn tại, không managed và thấp hơn bot. Công cụ lấy lại trạng thái trước mỗi thao tác, ghi/fsync intent rồi gỡ riêng role đích bằng request idempotent. Role không liên quan được thêm/gỡ đồng thời vẫn giữ nguyên. Role đích đổi quyền/hierarchy, thành viên rời guild hoặc trạng thái đích drift thì bỏ qua/dừng theo báo cáo. Apply một snapshot chỉ chạy một lần; khi hoàn tất phải đọc journal và đếm lại người thật còn giữ role trên Discord.

Khôi phục đúng các intent gỡ role đích đã ghi:

```powershell
node scripts/reset-member-roles.js --restore --snapshot "logs/role-reset/SNAPSHOT_ID.json" --operator 877921590573166693 --confirm-guild 1390328557040828569
```

Restore cần journal apply khớp SHA-256; chỉ thêm lại role đích cho người có intent, kể cả request mất ACK. Không thay các role khác hoặc tự cấp cho người chưa bị thao tác; quyền/hierarchy vẫn kiểm tra lại. Restore có thể chạy lại sau lỗi một phần. Không sửa snapshot/journal để vượt kiểm tra. Discord không có transaction/CAS cho role: tạm dừng hệ thống cấp lại **role đích** trong cửa sổ thao tác và kiểm tra Discord trước khi xử lý lỗi.

## Full reset tương thích cũ

Có thể gỡ các role thành viên mà bot được phép sửa, sau đó cấp một role mặc định. Discord giữ `@everyone`; role managed của integration/boost và role ngang hoặc cao hơn role cao nhất của bot không thể gỡ bằng công cụ này. Xem [quyền và hierarchy của Discord](https://docs.discord.com/developers/topics/permissions).

### Chuẩn bị full reset

- Cài dependency gốc dự án. Đặt `BOT_TOKEN` và `GUILD_ID` trong môi trường hoặc `.env` hiện có; không đặt token vào lệnh hay bản sao lưu. Chạy từ gốc dự án để dotenv tìm đúng `.env`.
- Bật **Server Members Intent** trong Developer Portal. Bot cần **Manage Roles**, role của bot cao hơn các role cần sửa và role mặc định.
- Chọn Discord user ID của người vận hành bằng `--operator`. Người này phải có **Manage Roles** hoặc là owner, phải là thành viên người thật. **Full reset** giữ nguyên role của operator; targeted `--remove-role` vẫn gỡ role đích khỏi operator nếu đang giữ.
- Chọn role mặc định không managed, thấp hơn bot và không có quyền quản trị/kiểm duyệt. Công cụ từ chối Administrator, Manage Roles/Guild/Channels/Webhooks/Messages/Threads/Events/Nicknames/Expressions, Kick/Ban/Moderate Members, Mention Everyone, View Audit Log và Pin Messages. Quyền kênh ghi đè vẫn cần quản trị viên kiểm tra riêng.
- Quyết định các role staff/VIP cần miễn. Không có miễn staff ngầm: `--keep-role` **miễn toàn bộ thành viên đang giữ role đó**, không chỉ giữ riêng một role.
- Tạm dừng auto-role, self-role, reaction-role hoặc job cấp role theo level của các bot liên quan trong thời gian thao tác. Reset role không xóa XP, level hay dữ liệu cấu hình; các hệ thống đó có thể cấp lại role sau reset.

### 1. Xem trước và lưu bản sao

Thay các chữ in hoa dưới đây bằng ID thật; chưa chạy ví dụ nguyên văn:

```powershell
node scripts/reset-member-roles.js --operator OPERATOR_ID --default-role DEFAULT_ROLE_ID --keep-role STAFF_ROLE_ID,VIP_ROLE_ID
```

`--keep-role` có thể lặp. Không cần `--preview` vì đây là mặc định. Muốn chỉ còn `@everyone` và các role không thể sửa, dùng `--default-role everyone`.

Preview tải **tất cả thành viên** bằng Guild Members Intent, lưu snapshot gồm role hiện tại và role dự kiến cho từng ID, metadata các role, guild/bot/operator và tổng số thành viên thay đổi/miễn. Không thay role. Bot, owner, operator, người có keep-role và người không cần đổi có lý do riêng trong báo cáo. Các role managed/vượt hierarchy được giữ và liệt kê trong snapshot.

Snapshot nằm tại `logs/role-reset/<snapshot-id>.json`, đã được `.gitignore` loại trừ. Không ghi tên thành viên, nội dung chat hoặc token; ID thành viên và các role vẫn là dữ liệu riêng tư. Công cụ đặt directory mode `0700`, file `0600` trên POSIX; trên Windows đặt ACL directory cho tài khoản chạy, SYSTEM và nhóm Administrators, tắt kế thừa ACL rộng từ cha. Chỉ chạy bằng tài khoản vận hành đã được phép; sao lưu ngoài máy cũng phải dùng kho riêng. Snapshot được ghi đầy đủ trước khi công bố bằng hard link exclusive, không ghi đè; filesystem cần hỗ trợ hard link.

Mở snapshot, kiểm tra `counts`, `keepRoleIds`, từng `beforeRoleIds`/`afterRoleIds`, role mặc định và các role được giữ. Giữ nguyên snapshot và journal đi kèm để khôi phục.

### 2. Áp dụng snapshot đã kiểm tra

```powershell
node scripts/reset-member-roles.js --apply --snapshot "logs/role-reset/SNAPSHOT_ID.json" --operator OPERATOR_ID --confirm-guild GUILD_ID
```

`GUILD_ID` trong môi trường, `--confirm-guild` và guild của snapshot phải khớp chính xác; operator và bot phải khớp snapshot. Apply không nhận policy mới: cần preview khác nếu đổi default/keep-role. Snapshot phải ở directory backup của chính dự án.

Trước mỗi thành viên và mỗi thao tác, công cụ lấy lại guild, roles, bot, operator và thành viên. Role thành viên khác snapshot thì bỏ qua; không gỡ role mới được cấp. Role đổi quyền, bị xóa hoặc vượt quyền sửa sẽ bị bỏ qua. Nếu role mặc định trở nên nguy hiểm hoặc bot/operator mất quyền, phiên dừng. Role mặc định được thêm trước khi gỡ role cũ; thất bại thêm default không làm mất role cũ.

Mỗi request chỉ thêm/gỡ **một role**, dùng PUT/DELETE idempotent theo [discord.js GuildMemberRoleManager](https://discord.js.org/docs/packages/discord.js/14.20.0/GuildMemberRoleManager:Class). Không thay toàn bộ mảng role bằng PATCH. Các thao tác tuần tự và discord.js xử lý rate limit; guild lớn có thể mất thời gian do các lần đọc lại quyền. Discord không cung cấp transaction/CAS cho việc reset: thay đổi đúng role giữa request đọc và request ghi vẫn có thể tranh chấp. Giữ các hệ thống cấp role ở trạng thái tạm dừng trong cửa sổ vận hành.

`<snapshot>.apply.jsonl` ghi intent và fsync **trước** request, ghi done sau request, cùng skip/error và kết quả cuối. Không chứa token hay payload lỗi Discord. Một snapshot chỉ apply một lần; kể cả lỗi giữa phiên cũng không chạy lại apply trên snapshot đó. Dùng restore hoặc tạo preview mới sau khi xử lý tình trạng hiện tại.

### 3. Khôi phục sau apply hoặc lỗi một phần

```powershell
node scripts/reset-member-roles.js --restore --snapshot "logs/role-reset/SNAPSHOT_ID.json" --operator OPERATOR_ID --confirm-guild GUILD_ID
```

Restore cần snapshot **và** journal apply khớp SHA-256 của snapshot. Chỉ đảo những role đã có intent thao tác: thêm lại role gốc đã gỡ, gỡ default đã thêm nếu ban đầu chưa có. Trường hợp request thành công nhưng mất kết nối trước khi ghi done được kiểm tra theo hai trạng thái trước/sau intent. Thành viên chưa bị thao tác không được đổi.

Restore giữ các role mới nằm ngoài tập role của snapshot. Nếu tập role liên quan bị đổi theo cách khác, người vận hành mất quyền, thành viên được miễn, hoặc role gốc đổi quyền/hierarchy, công cụ bỏ qua hoặc dừng; không tự tạo lại role đã xóa. Những lỗi này cần quản trị viên đọc journal và xử lý từng thành viên. Restore không khôi phục tên/quyền/position role, cấu hình auto-role, database hoặc channel overrides.

Journal restore ghi tại `<snapshot>.restore.jsonl`; có thể chạy lại restore sau lỗi một phần. Các bước đã hoàn tất không được lặp khi role đã đúng trạng thái gốc. Không sửa snapshot hoặc journal bằng tay để vượt kiểm tra. Nếu journal bị đứt dòng do máy tắt hoặc storage lỗi, công cụ dừng và cần người vận hành kiểm tra bản sao cùng trạng thái Discord trước khi tiếp tục.

## Lỗi và khóa phiên

- Exit `0`: phiên hoàn tất hoặc chỉ có miễn theo policy. Exit `2`: có thành viên thất bại/drift/cần xử lý riêng. Exit `1`: lỗi cấu hình, lock, snapshot/journal hoặc phiên dừng vì lỗi nghiêm trọng. Luôn đọc báo cáo và journal; exit `0` không có nghĩa mọi role vượt hierarchy đã được gỡ.
- Lỗi authentication/access/permission dừng phiên ngay; những role đã đổi trước đó giữ nguyên và có thể restore theo journal. Lỗi thành viên khác được ghi mã an toàn và tiếp tục theo tuần tự.
- `logs/role-reset/GUILD_ID.lock` ngăn preview/apply/restore chạy chồng trong cùng checkout. Nếu tiến trình chết đột ngột, lock có thể còn lại. Chỉ xóa lock sau khi kiểm tra PID ghi trong lock và xác nhận không còn phiên hoạt động. Khóa không điều phối nhiều máy/checkouts; chỉ dùng một máy vận hành trong cửa sổ reset.
- Thử trước trên guild sandbox bằng các role thông thường. Test cục bộ không chứng minh token/intents/quyền thật hoặc kết quả trên Discord.
