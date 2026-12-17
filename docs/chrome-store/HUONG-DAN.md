# Hướng dẫn đăng Flowboard Bridge lên Chrome Web Store (Unlisted)

Tài khoản: quocbao1772003@gmail.com — trang: https://chrome.google.com/webstore/devconsole
Mọi file nằm trong thư mục này (`docs/chrome-store/`). Text cần dán: `listing.md` và `privacy.md`.

```
docs/chrome-store/
├─ flowboard-bridge-0.2.16.zip   ← gói tải lên
├─ listing.md                    ← tên, mô tả, danh mục
├─ privacy.md                    ← single purpose, lý do quyền, data usage
└─ assets/  icon-128.png · screenshot-1/2/3 (1280×800) · promo-small-440x280.png
```

## Bước 0 — Trước khi bắt đầu
1. Tài khoản developer đã trả phí đăng ký $5 và xác minh email (nếu devconsole còn banner "Verify your email" / "Pay registration fee" thì làm trước).
2. Tab **Account** (menu trái): điền **Contact email**, bấm **Verify** trong mail gửi về. Không xác minh thì nút Submit bị khoá.
3. Mở https://flowboard.flowytb.app/privacy xem trang chính sách hiện được.

## Bước 1 — Tạo item + tải gói
1. Bấm **+ New item** (bản tiếng Việt: **+ Mục mới**) góc trên phải.
2. Kéo thả hoặc chọn `flowboard-bridge-0.2.16.zip` → chờ tải xong, trang chuyển sang item mới.
3. Ghi lại **Item ID** (chuỗi 32 chữ a–p trên URL / đầu trang) → gửi lại để cập nhật Flowboard.

## Bước 2 — Tab "Store listing"
Dán theo bảng trong `listing.md`:
1. **Description**: dán khối "Description" (tiếng Anh).
2. **Category**: Workflow & Planning. **Language**: English.
3. **Store icon**: tải `assets/icon-128.png`.
4. **Screenshots**: tải lần lượt 3 file `screenshot-1-connected.png`, `screenshot-2-pairing.png`, `screenshot-3-how.png`.

   ![Ảnh 1](assets/screenshot-1-connected.png)
5. **Small promo tile**: `assets/promo-small-440x280.png`. Marquee bỏ trống.
6. **Homepage URL**: `https://flowboard.flowytb.app` — **Support URL**: `https://flowboard.flowytb.app/privacy`.
7. **Mature content**: No → bấm **Save draft**.

## Bước 3 — Tab "Privacy"
Dán theo `privacy.md`:
1. **Single purpose description**: dán khối Single purpose.
2. **Permission justification**: mỗi quyền 1 ô (storage, alarms, tabs, webRequest, scripting, declarativeNetRequest, debugger, downloads, Host permission) — dán đúng câu trong bảng.
3. **Are you using remote code?** → **No, I am not using Remote code**.
4. **Data usage**: tick Authentication information, Personally identifiable information, Website content; tick đủ 3 ô cam kết.
5. **Privacy policy URL**: `https://flowboard.flowytb.app/privacy` → **Save draft**.

## Bước 4 — Tab "Distribution"
1. **Payments**: Free.
2. **Visibility**: chọn **Unlisted**.
3. **Distribution**: All regions.
4. Trader declaration (có thể nằm ở tab Account/Store listing): chọn **Non-trader** → Save draft.

## Bước 5 — Nộp
1. Bấm **Submit for review** (góc trên phải). Nếu nút xám: rê chuột vào "Why can't I submit?" → sửa ô báo đỏ.
2. Hộp thoại hỏi "Publish automatically after review" → để **bật** (duyệt xong tự lên Unlisted).
3. Trạng thái chuyển **Pending review**. Thường 1–3 ngày; quyền debugger/webRequest có thể lâu hơn.

## Sau khi được duyệt
- Link cài: `https://chromewebstore.google.com/detail/<ITEM_ID>`.
- Máy đang dùng bản Load unpacked: **Remove** bản unpacked trước, rồi cài từ link Web Store (2 bản cùng chạy sẽ tranh nhau tab Flow). Ghép nối lại bằng mã mới (extension Web Store có ID khác, dữ liệu popup không mang sang).
- Từ đó Chrome tự cập nhật (vài giờ sau mỗi lần bản mới được duyệt).

## Phát hành bản mới
Xem `docs/extension-release.md`.
