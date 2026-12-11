# Tiến độ: tạo ảnh nhanh (task_453dbc276e29, Owner 11/12 tối)

Nhánh: feat/fast-image (worktree E:/fb-fastimg), đã đẩy lên main + deploy nail-sg.

Owner chốt:
1. GPT Image dùng API key OpenAI → không giãn cách, không hàng đợi Codex tuần tự; ≤4 request đồng thời, chỉ lùi khi 429. Codex (gói ChatGPT) chỉ là dự phòng.
2. Nano Banana (Flow): 1 người dùng tối đa 3 luồng song song, mỗi luồng 1 tài khoản Flow khác nhau (bỏ john.smith, ngocanh, tài khoản tắt / hết lượt / bị UNUSUAL_ACTIVITY). Trong từng tài khoản vẫn giãn ngẫu nhiên 30–60 s.
3. GPT và Flow chạy song song, không chờ nhau.

- [x] 1. Đọc code: processor.Worker khoá 1 job/user (asyncio.Lock) → 1 tài khoản/lúc; openai_image.run mặc định đi hàng đợi Codex; kanban_batch 2 làn mỗi làn 1 lệnh + giãn 30–60 s; kanban_theme ngủ 30–60 s trước khi tạo lại cả bản GPT.
- [x] 2. Flow 3 luồng: `processor._UserLanes` (tối đa `FLOWBOARD_FLOW_LANES_PER_USER`=3, lấy luồng số nhỏ nhất còn trống) + `account_pool.lane_slot` → balancer coi mỗi luồng là 1 user ("u5", "u5#1", "u5#2") nên 3 luồng tự vào 3 tài khoản khác nhau; khoá 1 job/tài khoản + `_pace_image_send` 30–60 s theo tài khoản giữ nguyên. `FLOWBOARD_FLOW_LANE_EXCLUDE` (mặc định john.smith,ngocanh); luồng 0 chỉ dùng chúng khi không còn tài khoản nào.
- [x] 3. Cờ tắt tài khoản: `account_pool.set_disabled/is_disabled` (lưu accounts.json "disabled"), `POST /api/accounts/disable {key, disabled, reason}` (admin); tắt thì bỏ luôn chọn cứng tài khoản đó. Đã tắt madison.martinpgc68 (7/7 BOQ_APP_NOT_READY), bỏ chọn cứng lebaongoc của admin.
- [x] 4. GPT: backend mặc định `api`; `openai_image.run` gọi API ngay, semaphore 4 (`FLOWBOARD_OPENAI_API_CONCURRENCY`), 429 → lùi chung Retry-After hoặc 5/10/20/40 s (`_post_paced`); API lỗi key/429/mạng/5xx → Codex dự phòng (`FLOWBOARD_OPENAI_CODEX_BACKUP=0` để tắt). `FLOWBOARD_OPENAI_IMAGE_BACKEND=codex` trả lại kiểu cũ.
- [x] 5. kanban_batch: làn GPT tới 4 lệnh, làn Flow tới 3 lệnh cùng lúc, chỉ so le 2–4 s; kanban_theme không ngủ 30–60 s với bản gpt. Nhãn thẻ GPT = "GPT Image (API OpenAI)".
- [x] 6. Test: tests/test_fast_image.py 8 test mới; toàn suite 187 fail = y hệt baseline main (lỗi có sẵn), không lỗi mới.
- [x] 7. Deploy 1e660c8 bằng deploy.sh (OK 20 s), API public OK.
- [x] 8. Đo thật Rebel Love (xem dưới). Deploy tiếp 58a022c (nhãn thẻ GPT = API OpenAI).

## Số đo
Trước (r2 Rebel Love 11/12 16:12–16:22 UTC, 6 SKU × gpt+nb3 + tạo lại sau QA): 10,0 phút; GPT gần như tuần tự ~40 s/ảnh qua hàng đợi Codex→API; NB3 dồn 1 tài khoản/lúc của user (chờ tới 140 s/lệnh), script client còn ngủ 30–60 s giữa từng SKU.
Sau (16:26:52–16:39:23 UTC, SKU 28/33/35 × gpt+nb3 gửi cùng lúc, không ngủ phía client; 29/31/32 đang được worker Rebel Love phân tích lại nên không đụng):
- Request ảnh hết xếp hàng: GPT 35–41 s/ảnh đi thẳng API (via=api), 2–3 ảnh chồng nhau; NB3 29–57 s/lệnh (trước: chờ tới 96–140 s, có lệnh 175–296 s).
- Flow 3 luồng thật: 16:27:50–51 gửi cùng lúc trên quocbao1772003 / quocbao441012 / daotouyen1601; trong mỗi tài khoản cách 31,7 s và 48,8 s (FLOW_PACE).
- 6 biến thể xong trong 754 s (12,6 phút) gồm AI tự chấm + tạo lại tối đa 2 lần; GPT xong ở 455–551 s.
- Nút cổ chai còn lại = AI tự chấm (vision qua hàng đợi LLM máy chính) + vòng tạo lại, không còn ở hàng đợi ảnh.
- NB3 vẫn "hết lượt → 2.1" trên quocbao1772003 (đánh dấu model_out) — vấn đề lượt NB3, không phải tốc độ.
