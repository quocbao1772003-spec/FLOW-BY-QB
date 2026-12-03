# Quy định lề và khoảng cách: module Thư viện Ads (Flowboard)

Owner góp ý 03/12: chữ và khối lệch nhau, chưa có quy định về lề. File này là nguồn chuẩn duy nhất, áp cho mọi tab Thư viện Ads: Thư viện, Template win, Insight, Chân dung KH, Cấu trúc camp, Feed đối thủ, Scale, màn job Scale/Clone, popup Clone mẫu ngoài, popup chi tiết, lightbox.
Token nằm ở `frontend/src/components/ads-shared/ads-tokens.css`, chỉ khai báo trong `.al-page / .as-root / .as-wiz / .as-lbx` nên không ảnh hưởng trang khác.
Căn cứ: skill ui-ux-pro-max (spacing 4/8, line-height 1.5, touch ≥ 40–44px, token ngữ nghĩa, không hard-code) và chuẩn Handora (1 cỡ control 40px, bo 10/14/20, `align-items:center`, CONTENT-RULES).

## 1. Thang khoảng cách
`4 · 8 · 12 · 16 · 24 · 32` (`--sp-1` … `--sp-6`). Mọi padding, margin và gap chỉ dùng các giá trị này.
Không dùng 5/6/7/9/10/14/18/20px. Ngoại lệ duy nhất là `--ctl-py-ta: 10px`, padding dọc của textarea, để dòng đầu textarea thẳng với chữ trong input 40px.

## 2. Control (input, select, textarea, search, nút)
| Thứ | Quy định |
|---|---|
| Chiều cao | 40px (`--ctl-h`). 32px (`--ctl-h-sm`) chỉ cho chip, tab và segmented |
| Padding trái/phải ô nhập | **12px** (`--ctl-px`) cho mọi input, select, textarea và search, để chữ của mọi ô trong cùng form nằm trên **1 trục dọc** |
| Textarea | padding `10px 12px`, line-height 1.5, `display:block`, `resize:vertical`. Không được để rule padding `0 12px` của input đè lên |
| Search có icon | icon cách viền trái 12px, chữ cách icon 8px |
| Nút | padding ngang 16px (nhỏ 12px), icon ↔ chữ 8px, `align-items:center`, `white-space:nowrap` |
| Bo góc | control 10 · thẻ/khối 14 · modal 20 |
| Chữ | 13px, line-height 1.5 trong ô. Placeholder cùng padding với chữ thật |

## 3. Nhãn và form
- Nhãn đặt trên ô, cách ô 8px (`--field-gap`). Các trường cách nhau 16px (`--form-gap`).
- Nhãn, ô và chú thích dưới ô có **cùng mép trái**. Chú thích không được thụt vào.
- Ô trong cùng 1 form có cùng chiều rộng hoặc nằm trên cùng lưới cột.

## 4. Thẻ, khối, modal
| Thứ | Lề trong |
|---|---|
| Khối/panel/card | 16px (`--card-p`) |
| Thân thẻ nhỏ trong lưới (dưới ảnh) | 12px (`--card-p-sm`) |
| Modal | 24px desktop, 16px mobile (`--modal-p`). Header, body và footer của modal dùng **cùng lề trái** |
| Trang | 24px desktop, 16px mobile (`--page-px`) |
- Giữa các phần tử trong 1 khối: 12px (`--stack-gap`). Giữa các khối/section: 24px desktop, 16px mobile (`--block-gap`).
- Lưới thẻ: gap 16px desktop, 12px mobile (`--grid-gap`).
- Khối cùng hàng: cùng mép trên, cùng chiều cao nếu là thẻ cùng loại, `align-items:center` cho hàng có nút/badge.

## 5. Chữ
11.5 chú thích · 12.5 phụ/nhãn · 13 nội dung · 14 tiêu đề thẻ · 16 tiêu đề khối. Line-height 1.3 cho tiêu đề, 1.5 cho đoạn văn.
Chữ dài dùng `text-overflow: ellipsis` hoặc line-clamp đúng số dòng của vai đó (CONTENT-RULES). Không để chữ chạm viền: tối thiểu 8px tới mép khối.

## 6. Kiểm tra tự động
`docs/design/ads-ui-lint/lint.cjs` chạy ở 390/768/1280/1920:
- padding trái của các ô cùng form bằng nhau;
- chữ không chạm viền (≥ 6px);
- khối cùng hàng cùng mép trên;
- không tràn, không chữ đè chữ, không cuộn ngang.

Mọi thay đổi UI module này phải đạt lint với 0 lỗi, sau đó xem ảnh bằng mắt ít nhất ở 1280 và 390.
