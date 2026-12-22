# HR1 Repost and Meme Studio

Công cụ thiết kế ảnh repost (Holdings, Jobs, Tech) và đóng khung meme (Jobs, Tech).

Mở: https://mydieuhoang.github.io/hr1-studio/

Lưu ý: phần Claude tự thiết kế ảnh và viết caption chỉ chạy khi mở web trong claude.ai.

## Claude trên bản GitHub

Thư mục `proxy/` là máy chủ trung gian (Cloudflare Worker) giữ khoá API Claude.
Trang gọi nó khi không chạy trong claude.ai; cần mã truy cập. Khoá và mã đặt bằng
`npx wrangler secret put ANTHROPIC_API_KEY` và `npx wrangler secret put ACCESS_CODE`.
