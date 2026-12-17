When modifying this extension, increment the version in manifest.json for each delivered change batch. The user uses the version displayed in chrome://extensions to verify which update is loaded.

## 0.2.4 — Flow Video qua tab Flow (`video_ui_call`)

- `video-ui.js` + `cdp-input.js` (FB_CDP, chrome.debugger) are loaded by `importScripts` in `background.js`; dispatch `msg.method === 'video_ui_call'`. New permissions: `debugger`, `downloads`.
- 8 steps reported as `video_ui_progress`: open_tab, manual_mode (Flow Agent toggle off), upload (Frames > Start slot), ingredient (only with `ref_images`), submit (reads "Generating will use N credits", `max_credits` -> OVER_BUDGET before Start), approve (5 s, real mouse only if the button appears), generating, download (More options > Download > 1080p Upscaled, fallback 720p Original, then plain Download; file sent as `video_ui_chunk` 8 MB base64).
- A DOM `.click()` makes Flow Agent cancel itself: every approve/download click is `FB_CDP.clickAt`. Detach in `finally`.
- All selectors/regex: `VU_DEFAULT` in `video-ui.js`, overridden by `params.selectors` (server: `GET/PUT /api/video-ui/selectors`, `storage/video_ui_selectors.json`).
- `probe` opens the Settings popover and returns `models:[{label,leaving}]` + cost line. Server flag `VIDEO_VIA_TAB=1` switches MCP `generate_video` and board video nodes to `gen_video_ui`.
- Tests: `node extension/test/video-ui.test.js` (vm stubs, no real Flow).

## 0.2.15 — 1 tab Flow + 1 tab Flow Music mỗi profile (Owner 11/12)

- `tab-guard.js` (importScripts trước `music-api.js`): `fbProjectTab` dùng lại tab đang ở project, không thì chờ tab Flow hết job (`fbTabUse`, hàng đợi FIFO `fbSerial`) rồi điều hướng tab đó sang project; chỉ mở tab khi profile chưa có tab Flow nào (`fbOpenOnce` single-flight). Tab discarded/unloaded được reload, không mở tab mới.
- Mọi job agent chạy qua `fbRunJob(msg, fn, ui)` để giữ/nhả tab; `video_ui_call` khoá mọi tab Flow (`fbUiJobs`).
- `fbDedupeAll`: lúc init + mỗi 3 phút đóng tab Flow/Flow Music trùng (giữ tab có job / đang active).
- Server: project "Flowboard Session" lưu ở `storage/image_session_projects.json` theo tài khoản, dùng lại qua các lần restart.
- Test: `node extension/test/project-tab.test.js`.

## 0.2.20 — ảnh lh3 asb tải bản gốc (Owner 17/12)
- `boqFetchAsbBytes` thử hậu tố kích thước (`=s0`, `=s2048`, `=d`, `=w2048-h2048`) trên URL asb và chọn bản lớn nhất; URL trần chỉ cho bản xem trước 512px nhiễu. `fetchProbe`/`fetchPicked` ghi vào kết quả.
