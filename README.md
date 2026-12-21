# meal-split · 聚餐费用分摊计算器 / Công cụ chia tiền ăn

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

1. **自动测试 / Test tự động**: 39 项，包括 100 ÷ 3、余数分配、合计等于总金额、各种无效输入。/ 39 test, gồm 100 ÷ 3, chia phần dư, tổng khớp và các đầu vào sai.
2. **真实浏览器 / Trình duyệt thật**: 100 ÷ 3 得到 33.34、33.33、33.33；人数为 0 时返回 400 并显示提示。/ 100 ÷ 3 ra 33.34, 33.33, 33.33; số người bằng 0 trả 400 và hiện thông báo.
3. **清空按钮 / Nút xóa**: 清空输入、结果和错误；请求进行中清空，旧结果不会再出现。/ Xóa ô nhập, kết quả và lỗi; xóa khi yêu cầu đang chạy thì kết quả cũ không hiện lại.
4. **发现并修正的问题 / Lỗi đã phát hiện và sửa**: Claude 最初写的一个首页测试失败，因为 `SELF.fetch` 直接调用 Worker，不经过静态文件；该测试已删除，首页改在浏览器中验证。/ Một test trang chủ Claude viết ban đầu bị hỏng vì `SELF.fetch` gọi thẳng Worker, không qua file tĩnh; test đó đã bỏ và trang chủ được kiểm tra bằng trình duyệt.
5. **线上复测 / Test lại trên link công khai**: 刚部署 v2 后约一分钟内，部分请求仍返回 v1 页面；等更新完成后重测，全部通过。/ Khoảng một phút đầu sau khi triển khai v2, một số lượt tải vẫn nhận trang v1; chờ cập nhật xong rồi test lại thì đạt hết.
