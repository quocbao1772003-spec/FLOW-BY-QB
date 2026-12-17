# Phát hành bản mới Flowboard Bridge (Chrome Web Store, Unlisted)

Item trên Web Store: xem `docs/chrome-store/HUONG-DAN.md` (Item ID + link). Zip trên Flowboard
(`/api/accounts/extension.zip`) vẫn giữ làm dự phòng cho máy chưa cài từ Web Store.

## 1. Đóng gói
```powershell
Set-Location E:\FLOW-BY-QB-main
node extension\test\connection.test.js; node extension\test\project-tab.test.js   # test nhanh
python tools\pack-extension.py --bump        # +1 patch trong manifest, xuất docs\chrome-store\flowboard-bridge-<ver>.zip
```
Script tự lấy đúng file runtime (manifest, service worker + importScripts, content scripts, popup, rules, icons),
bỏ test/, _metadata/, AGENTS.md, README.md, tool dev; dừng (ABORT) nếu thấy `eval(`, `new Function(` hoặc
importScripts từ URL (MV3 cấm remote code).

## 2. Checklist trước khi upload
- [ ] Version trong manifest > version đang trên Web Store (Web Store từ chối version bằng/nhỏ hơn).
- [ ] Ghi thay đổi vào `extension/AGENTS.md` (mục theo version).
- [ ] Thêm quyền/host mới? → phải thêm câu giải thích ở tab Privacy (xem `docs/chrome-store/privacy.md`)
      và cập nhật `frontend/public/privacy.html` nếu thu thập dữ liệu mới. Thêm quyền làm máy người dùng
      bị tắt extension tới khi họ bấm chấp nhận quyền mới → tránh nếu được.
- [ ] Không thêm code tải từ server rồi chạy (eval / script URL ngoài).
- [ ] Mở zip kiểm danh sách file (script in ra), thử Load unpacked thư mục giải nén trên 1 profile.

## 3. Upload
1. https://chrome.google.com/webstore/devconsole (tài khoản quocbao1772003@gmail.com) → chọn **Flowboard Bridge**.
2. Tab **Package** → **Upload new package** → chọn zip vừa tạo.
3. Nếu đổi quyền: cập nhật tab Privacy. Listing không cần sửa nếu không đổi tính năng.
4. **Submit for review** (để bật "Publish automatically"). Bản cập nhật thường duyệt vài giờ → 3 ngày.
5. Sau khi lên: máy người dùng tự cập nhật trong vài giờ; muốn ngay thì `chrome://extensions` → bật
   Developer mode → **Update**.

## 4. Server Flowboard
- Deploy server như thường (`ssh -p 2222 root@178.105.179.209 /opt/flowboard/deploy/deploy.sh`) để
  `/api/accounts/extension-info` báo version mới (UI so version để nhắc "cần cập nhật").
- Commit `extension/manifest.json` + code cùng lúc với deploy để zip dự phòng khớp bản Web Store.

## 5. Ghi chú
- Bản Web Store có ID khác bản Load unpacked: máy chuyển sang Web Store phải Remove bản unpacked và
  ghép nối lại bằng mã mới.
- Bị từ chối: đọc email lý do, sửa đúng mục (thường là giải thích quyền), nộp lại; trong lúc đó vẫn dùng zip.
