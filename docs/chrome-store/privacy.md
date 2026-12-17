# Privacy practices — Flowboard Bridge (tab "Privacy" trên devconsole)

Privacy policy URL (public): **https://flowboard.flowytb.app/privacy**
(nguồn: `frontend/public/privacy.html`, phục vụ bởi `agent/flowboard/main.py`)

## Single purpose (ô "Single purpose description")

```
Flowboard Bridge connects the user's own Flowboard workspace to the Google Flow tab they are signed in to in the same Chrome profile, so jobs started in Flowboard (image, video and music generation) run in that Flow session.
```
> Dịch: Kết nối Flowboard của người dùng với tab Google Flow họ đã đăng nhập trong cùng profile, để job tạo ảnh/video/nhạc từ Flowboard chạy trong phiên Flow đó.

## Permission justification (dán từng ô)

| Quyền | Dán vào ô |
|---|---|
| storage | `Stores the Flowboard server address, the pairing code, an install ID and connection counters locally so the connection survives browser restarts.` |
| alarms | `Keeps the connection to the user's Flowboard server alive and schedules reconnect attempts after the service worker is suspended.` |
| tabs | `Finds, reuses and reloads the single Google Flow / Flow Music tab of this profile that jobs run in, and opens one only when none exists.` |
| webRequest | `Reads the Authorization header of requests the Google Flow page itself sends to the Flow API (aisandbox-pa.googleapis.com) so the paired Flowboard server can run jobs for the same signed-in account. It does not block or modify these requests.` |
| scripting | `Runs the extension's own bundled functions in the user's Google Flow tab to submit Flowboard jobs and read their results. No remote code is executed.` |
| declarativeNetRequest | `Sets the Origin and Referer headers on the extension's own requests to the Flow API so they are accepted the same way as requests from the Flow page (one static rule in rules.json).` |
| debugger | `Sends real mouse clicks to the Google Flow tab for the video workflow (approve and download buttons), because Flow ignores synthetic DOM clicks. Attached only to the extension's working Flow tab during a job and detached right after.` |
| downloads | `Captures the video file that Google Flow downloads at the end of a video job so it can be sent to the user's Flowboard workspace, then removes the download entry.` |
| Host permissions | `flow.google.com, labs.google, flow-content.google, aisandbox-pa.googleapis.com, googleusercontent.com and lh3.google.com: the Google Flow pages, API and media the jobs run against. flowmusic.app: Flow Music jobs. flowboard.flowytb.app, 127.0.0.1:8101 and localhost:8101: the user's Flowboard server (hosted or on the same computer). Other servers are optional permissions requested only when the user enters a custom server address.` |
| Remote code | Chọn **No, I am not using remote code**. Lý do (nếu hỏi): `All JavaScript is packaged in the extension. Data exchanged with the Flowboard server is JSON only and is never evaluated as code.` |

## Data usage (tick đúng các ô)

Tick **có thu thập**:
- [x] **Authentication information** — token phiên Google Flow + email tài khoản Google (gửi về server Flowboard của người dùng).
- [x] **Personally identifiable information** — email tài khoản Google (hiện tài khoản nào đang dùng).
- [x] **Website content** — prompt, ảnh tham chiếu, ảnh/video/nhạc kết quả của job.

KHÔNG tick: Health, Financial and payment, Personal communications, Location, Web history, User activity.

Tick cả 3 cam kết:
- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

## Rủi ro review (Owner nên biết)

- Quyền `debugger` + `webRequest` đọc token + host rộng là combo hay bị review lâu (vài ngày → 2–3 tuần) hoặc hỏi thêm. Mô tả trên đã khai trung thực; nếu bị từ chối vì "đọc token Google", phương án là giữ bản zip (Load unpacked) cho máy nội bộ.
- Không ghi "reCAPTCHA" trong listing/description (nghe như lách captcha); mô tả bám đúng việc: chạy job trong tab Flow của chính người dùng.
