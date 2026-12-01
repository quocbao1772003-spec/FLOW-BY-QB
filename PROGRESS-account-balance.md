# Tiến độ: chia đều người dùng ra các tài khoản Flow (task_e459c1cec89f, 01/12/2026)

Nhánh: fb-account-balance (worktree C:/Users/ADMIN/orca/workspaces/FLOW-BY-QB-main/fb-account-balance)

- [x] 1. Đọc code: account_pool._select() luôn trả tài khoản đầu tiên còn quota (admin trước) → mọi user chạy song song (worker khoá theo user) dồn vào 1 tài khoản. Server: 3 tài khoản Flow, 5 user.
- [x] 2. Bộ phân phối trong account_pool + worker (khoá tuần tự theo tài khoản)
- [x] 3. API/UI trang Tài khoản: đang phục vụ ai, bao nhiêu việc
- [x] 4. Unit test
- [ ] 5. Deploy + test thật 2–3 user
- Test: 14 test mới pass; toàn bộ suite 31 fail = y hệt baseline HEAD (lỗi có sẵn), không lỗi mới. vite build OK.
