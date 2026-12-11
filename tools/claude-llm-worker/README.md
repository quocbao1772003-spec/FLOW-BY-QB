# Claude LLM worker (máy chính) — Owner 11/12/2026

Bản cài: `C:\ProgramData\handora-claude-llm\` (worker.py + run_worker.cmd). Task Windows **Handora Claude LLM Worker**
(5 phút/lần, `wscript run-hidden.vbs run_worker.cmd`, khoá 1 bản chạy).

- Server Flowboard (`FLOWBOARD_CLAUDE_VIA=main_pc` trong .env) đẩy mọi lệnh Claude vào `/api/llm-queue`.
- Worker chạy `claude -p --model <model>` bằng profile Claude Orca đang chọn (`C:\ProgramData\handora-claude\claude_env.py`),
  vision = `claude-opus-5-5`, còn lại `claude-sonnet-5-5`. Không copy credential lên server.
- Dự phòng: worker không thấy > 2 phút / job không ai nhận 2 phút / lỗi → server tự chạy qua 9router (env cũ trong .env),
  vision thử Opus rồi Sonnet. Thẻ Redesign ghi nguồn: "Orca sub · …" hoặc "9router dự phòng · …".
- Log: `C:\ProgramData\handora-claude-llm\worker.log`; trạng thái: `GET /api/llm-queue` (admin).
