# Kanban Flowboard — hướng dẫn API / MCP cho agent

Domain: https://flowboard.flowytb.app · Header: `Authorization: Bearer fbt_<token>` (Python urllib nhớ set `User-Agent: curl/8.5.0`, không thì Cloudflare 403).
Board LNY27 đã tạo sẵn: **id = 1 "LNY27 · Tết 2027"**. Cột mặc định: Ý tưởng · Đang tạo ảnh (tự: running) · Chờ duyệt (tự: done) · Đã duyệt · Ảnh sản phẩm · Hoàn thành (tự: đủ ảnh đạt).

## MCP (link /mcp/fbt_… của từng người)
| Tool | Dùng để |
|---|---|
| `kanban_list_boards` / `kanban_get_board(board_id)` | xem board, cột, thẻ + tiến độ tạo ảnh |
| `kanban_create_board(name, lists?)` | tạo board mới |
| `kanban_upsert_card(board_id, code, title, list, labels, assignees, due, checklist, node_id, description)` | tạo hoặc cập nhật thẻ theo **mã** (vd QB_LNY27_11) — gọi lại cùng mã là cập nhật, không tạo trùng |
| `kanban_get_card(card)` | chi tiết thẻ: ảnh, lý do từ chối, AI phân tích, bình luận |
| `kanban_move_card(card, list, index?)` | chuyển cột (tên hoặc id) |
| `kanban_comment(card, text, author="Phòng Ý tưởng")` | bình luận |
| `kanban_add_photo(card, label, media_id \| node_id)` | thêm ảnh SP để Owner duyệt |
| `kanban_review_photo(photo_id, approve\|reject, reason)` | duyệt / từ chối (reject → AI tạo lại ảnh đó) |

## REST
```
GET    /api/kanban/boards
POST   /api/kanban/boards                {"name": "..."}
GET    /api/kanban/boards/{id}
POST   /api/kanban/cards                 {"board_id":1,"code":"QB_LNY27_11","title":"Golden Ingot","list":"Ý tưởng",
                                          "labels":["Tết 2027"],"assignees":["QB"],"due":"2026-12-06",
                                          "checklist":["Đủ 8 ảnh","Up Shopify"],"node_id":1234}
GET    /api/kanban/cards/{code|id}
PATCH  /api/kanban/cards/{code|id}       (trường bất kỳ như trên)
POST   /api/kanban/cards/{code|id}/move  {"list":"Chờ duyệt","index":0}
POST   /api/kanban/cards/{code|id}/comments {"text":"...","author":"Phòng Ý tưởng","is_agent":true}
POST   /api/kanban/cards/{code|id}/photos   {"label":"Tay · Tết 1","node_id":1234}
POST   /api/kanban/photos/{id}/approve
POST   /api/kanban/photos/{id}/reject    {"reason":"Ngón cái ngược design","regenerate":true}
```

## Gắn luồng tạo ảnh tự động
Đặt `node_id` = node ảnh trên board Flowboard. Thẻ tự hiện ảnh mới nhất của node, thanh tiến độ theo request thật, và tự chuyển cột: đang chạy → "Đang tạo ảnh", xong → "Chờ duyệt". Chỉ chuyển khi trạng thái đổi, nên người kéo tay sẽ không bị giật lại.

## Ghi chú
- Gửi JSON tiếng Việt bằng file/UTF-8 (`--data-binary @file.json`); Git Bash gõ thẳng chữ có dấu trong `-d` bị lỗi parse.
- Thẻ thử `QB_LNY27_QA` có thể xoá: `DELETE /api/kanban/cards/QB_LNY27_QA?board_id=1`.
