# meal-split · 费用分摊 / Chia chi phí

| 页面 / Trang | 功能 / Chức năng |
| --- | --- |
| [`/`](https://meal-split.meal-split.workers.dev) | 第一阶段：快速分摊计算器 / Giai đoạn 1: chia nhanh một hóa đơn |
| [`/team`](https://meal-split.meal-split.workers.dev/team) | 第二阶段：团队报销与分摊 / Giai đoạn 2: hoàn ứng và chia chi phí nhóm |

## 第二阶段：团队报销与分摊 / Giai đoạn 2: hoàn ứng và chia chi phí nhóm

![结算 / Thanh toán](docs/team-settlement.png)

**角色 / Vai trò**

| | 管理员 / Quản trị viên | 活动成员 / Thành viên | 外人 / Người ngoài |
| --- | --- | --- | --- |
| 建活动、管成员、建账号 / Tạo hoạt động, quản lý thành viên, tài khoản | ✓ | – | – |
| 批准、驳回 / Duyệt, từ chối | ✓ | – | – |
| 查看、筛选、导出 / Xem, lọc, xuất CSV | 全部 / Tất cả | 所在活动 / Hoạt động của mình | – |
| 提交自己垫付的费用 / Khai khoản mình đã ứng | – | ✓ | – |
| 登记还款；收款人确认 / Ghi đã trả; người nhận xác nhận | – | ✓ | – |

权限全部由服务器检查，不依赖页面是否显示按钮。/ Mọi quyền đều được kiểm tra ở máy chủ, không dựa vào việc trang có hiện nút hay không.

**规则 / Quy tắc**

- 金额按整数分计算；均分的余数从第一人起每人加 1 分，指定金额的合计必须精确相等。/ Tiền tính bằng xu nguyên; phần dư khi chia đều cộng 1 xu từ người đầu tiên, chia theo từng người phải khớp chính xác.
- 费用状态：待审批 → 已批准，或 已驳回（必填原因）→ 修改重提 → 待审批。已批准的费用不能修改。/ Trạng thái: chờ duyệt → đã duyệt, hoặc bị từ chối (bắt buộc có lý do) → sửa, gửi lại → chờ duyệt. Khoản đã duyệt không sửa được.
- 余额 = 已垫付 − 应分摊 + 已还 − 已收，只计已批准的费用和已确认的还款。/ Số dư = đã ứng − phần phải chịu + đã trả − đã nhận, chỉ tính khoản đã duyệt và lần trả đã xác nhận.
- 还款仅记账。收款人确认后才更新余额；重复确认不会重复扣减；待确认的金额也计入上限，因此不能超额。/ Trả tiền chỉ là ghi sổ. Số dư đổi sau khi người nhận xác nhận; xác nhận lại không trừ thêm; khoản đang chờ cũng tính vào giới hạn nên không trả vượt được.
- 已有账目的成员不能移出活动。/ Không thể xóa thành viên đã có trong sổ.

**实现 / Cách làm**

- 数据存于一个 SQLite Durable Object。每次记账操作在一个事务内同步完成，因此两个请求不会同时改同一笔账。/ Dữ liệu nằm trong một Durable Object dùng SQLite. Mỗi thao tác ghi sổ chạy trọn trong một giao dịch, nên hai yêu cầu không thể cùng sửa một khoản.
- 表结构按版本升级（`src/ledger.js` 的 `MIGRATIONS`），部署更新不影响历史数据。/ Cấu trúc bảng nâng cấp theo phiên bản, triển khai bản mới không ảnh hưởng dữ liệu cũ.
- 密码由成员通过一次性邀请链接自行设置，只保存 PBKDF2 哈希；会话 Cookie 为 `HttpOnly`、`SameSite=Strict`；登录失败次数有限制。/ Thành viên tự đặt mật khẩu qua link mời dùng một lần, máy chủ chỉ lưu bản băm PBKDF2; cookie đăng nhập là `HttpOnly`, `SameSite=Strict`; giới hạn số lần đăng nhập sai.
- 仓库只含虚拟数据，不含密码或密钥。/ Repo chỉ có dữ liệu giả, không có mật khẩu hay khóa.

**首次设置 / Thiết lập lần đầu**

```bash
npx wrangler secret put SETUP_CODE   # 自定一个随机长字符串 / một chuỗi dài ngẫu nhiên
npx wrangler deploy
```

打开 `/team`，用该初始化码创建管理员（只能创建一次），再创建成员账号并私下发送邀请链接。本地运行时把 `SETUP_CODE=...` 写入 `.dev.vars`（已被 Git 忽略）。/ Mở `/team`, dùng mã khởi tạo để tạo quản trị viên (chỉ một lần), rồi tạo tài khoản thành viên và gửi riêng link mời. Khi chạy ở máy, ghi `SETUP_CODE=...` vào `.dev.vars` (Git đã bỏ qua file này).

**验证 / Kiểm chứng**

`npx vitest run` 运行 64 项测试，其中 `test/ledger.spec.js` 逐条对应验收标准①–④。另用真实 Chrome 以管理员、成员 A/B/C 和外人 D 五个身份走完整流程。/ `npx vitest run` chạy 64 test, trong đó `test/ledger.spec.js` bám theo từng tiêu chí nghiệm thu ①–④. Ngoài ra đã chạy trọn quy trình trên Chrome thật với 5 vai: quản trị viên, thành viên A/B/C và người ngoài D.

由 Claude Code 编写。/ Viết bằng Claude Code.

## 第一阶段：聚餐费用分摊计算器 / Giai đoạn 1: công cụ chia tiền ăn

输入总金额和人数，得到每人应付金额。金额按整数分计算，余数从第一个人起每人加 1 分，合计始终等于总金额。

Nhập tổng tiền và số người để xem mỗi người phải trả bao nhiêu. Tiền được tính bằng xu nguyên, phần dư cộng 1 xu cho từng người từ người đầu tiên, nên tổng luôn khớp.

**在线地址 / Link công khai:** https://meal-split.meal-split.workers.dev

| 更新前 / Trước (v1) | 更新后 / Sau (v2) |
| --- | --- |
| ![v1](docs/v1-100-chia-3.png) | ![v2](docs/v2-100-chia-3.png) |

## 环境版本 / Phiên bản môi trường

| 工具 / Công cụ | 版本 / Phiên bản |
| --- | --- |
| Git | 2.50.1 |
| Node.js (LTS) | 26.15.1 |
| npm | 11.21.3 |
| Wrangler | 4.176.0 |
| macOS | arm64 |

## 安装与运行 / Cài đặt và chạy

需要 Git 和 Node.js LTS。/ Cần có Git và Node.js LTS.

```bash
npm install
npx wrangler dev
```

打开终端显示的网址（默认 http://localhost:8787）。/ Mở URL hiện trong Terminal (mặc định http://localhost:8787).

## 测试 / Kiểm thử

```bash
npx vitest run
```

## 部署 / Triển khai

```bash
npx wrangler login
npx wrangler deploy
```

首次部署时按提示选择免费的 workers.dev 子域名。/ Lần đầu triển khai, chọn tên miền phụ workers.dev miễn phí khi được hỏi.

## API

`POST /api/split`

```bash
curl -X POST http://localhost:8787/api/split \
  -H "Content-Type: application/json" \
  -d '{"amount":"100","people":"3"}'
```

```json
{"total":"100.00","people":3,"shares":["33.34","33.33","33.33"]}
```

| 情况 / Trường hợp | 状态码 / Mã |
| --- | --- |
| 正常 / Hợp lệ | 200 |
| 金额不是正数、超过两位小数或超过 10 亿 / Tiền không dương, quá 2 chữ số thập phân hoặc quá 1 tỷ | 400 `INVALID_AMOUNT` |
| 人数不是 1–1000 的整数 / Số người không phải số nguyên từ 1 đến 1000 | 400 `INVALID_PEOPLE` |
| 请求不是 JSON 对象 / Nội dung không phải đối tượng JSON | 400 `INVALID_JSON` |
| 不是 POST / Không phải POST | 405 |

小数点可用 `.` 或 `,`；`1,000` 会被拒绝，避免误读。/ Dấu thập phân có thể là `.` hoặc `,`; `1,000` bị từ chối để tránh hiểu nhầm.

## 如何验证 Claude 的建议 / Cách kiểm chứng gợi ý của Claude

代码由 Claude（Claude Code）编写，未经验证的内容不直接采用。/ Mã do Claude (Claude Code) viết, và chỉ được dùng sau khi kiểm chứng:

1. **自动测试 / Test tự động**: 第一阶段 39 项 / giai đoạn 1 có 39 test，包括 100 ÷ 3、余数分配、合计等于总金额、各种无效输入。/ Gồm 100 ÷ 3, chia phần dư, tổng khớp và các đầu vào sai.
2. **真实浏览器 / Trình duyệt thật**: 100 ÷ 3 得到 33.34、33.33、33.33；人数为 0 时返回 400 并显示提示。/ 100 ÷ 3 ra 33.34, 33.33, 33.33; số người bằng 0 trả 400 và hiện thông báo.
3. **清空按钮 / Nút xóa**: 清空输入、结果和错误；请求进行中清空，旧结果不会再出现。/ Xóa ô nhập, kết quả và lỗi; xóa khi yêu cầu đang chạy thì kết quả cũ không hiện lại.
4. **发现并修正的问题 / Lỗi đã phát hiện và sửa**: Claude 最初写的一个首页测试失败，因为 `SELF.fetch` 直接调用 Worker，不经过静态文件；该测试已删除，首页改在浏览器中验证。/ Một test trang chủ Claude viết ban đầu bị hỏng vì `SELF.fetch` gọi thẳng Worker, không qua file tĩnh; test đó đã bỏ và trang chủ được kiểm tra bằng trình duyệt.
5. **线上复测 / Test lại trên link công khai**: 刚部署 v2 后约一分钟内，部分请求仍返回 v1 页面；等更新完成后重测，全部通过。/ Khoảng một phút đầu sau khi triển khai v2, một số lượt tải vẫn nhận trang v1; chờ cập nhật xong rồi test lại thì đạt hết.
