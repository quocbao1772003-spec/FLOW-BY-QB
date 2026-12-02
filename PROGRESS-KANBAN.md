# Kanban (task_4105c52fe460) — tiến độ
Worktree: E:/fb-kanban, nhánh feat/kanban (từ origin/main 3b7f28c)

- [x] B0 Đọc code: tab = view trong store/view + AppSidebar ITEMS; quyền board = services/access.py (owner_user_id); Request.node_id → Node.data.mediaId
- [x] B1 Mockup docs/design/kanban (index.html, shots/, build/shoot.cjs lint OK) → gửi Owner Tele msg 1250 tag dlib-kanban-v1 (02/12). Quyết định đọc ở Team-ý-tưởng-2/research/design_decisions.jsonl. CHỜ duyệt.
- [x] B1b Owner góp ý v1 (15:49): xem hết ảnh SP, từ chối từng ảnh + lý do → AI phân tích + tạo lại ảnh đó. Mockup v2 gửi Tele msg 1260 tag dlib-kanban-v2. CHỜ duyệt.
- [x] B1c Owner DUYỆT v2 (Tele 1260, 16:21 02/12). Bắt đầu code.
- [x] B2 Backend: models Kanban*, services/kanban.py, routes/kanban.py, tests/test_kanban.py 6 pass
- [x] B3 MCP: kanban_list_boards/get_board/create_board/upsert_card/get_card/move_card/comment/add_photo/review_photo (test roundtrip pass)
- [x] B4 Frontend KanbanPage (f1c8899 + fix cột mobile). test_kanban 8 pass, tsc không lỗi file kanban (lỗi cũ file khác, Dockerfile chỉ vite build).
- [x] B5 Test + deploy nail-sg + QA public + gửi Owner (Tele msg 1315 tag dlib-kanban-live, kèm HUONG-DAN-API.md)

## Kế hoạch kỹ thuật (đã đọc code)
- Model mới (create_all tự tạo): KanbanBoard(id,name,owner_user_id,created_at), KanbanList(id,board_id,name,pos,auto_status nullable: running|done|failed), KanbanCard(id,board_id,list_id,pos,code unique/board,title,description,labels JSON,assignees JSON,due,checklist JSON,images JSON(media ids),node_id nullable,request_id nullable,created_by,updated_at), KanbanComment(id,card_id,author,text,created_at).
- Quyền: board kanban theo owner_user_id, copy logic services/access.can_open (admin thấy hết).
- Tiến độ thật: card.node_id → Request mới nhất của node (status queued/running/done/failed + params variants), node.data.mediaId(s) → ảnh mới nhất. Auto-move: khi GET/sync, map status→list có auto_status; chỉ di chuyển khi status đổi (lưu card.last_sync_status) để không giật lại khi người kéo tay.
- Routes /api/kanban/boards, /boards/{id}, /lists, /cards (+ by code), /cards/{id}/move, /comments. MCP: kanban_list_boards, kanban_get_board, kanban_create_card (upsert theo code), kanban_update_card, kanban_move_card, kanban_comment — trong flowboard_mcp/server.py dùng fb.request.
- FE: AppView 'kanban', components/kanban/{KanbanPage.tsx,kanban.css,api.ts}, kéo thả HTML5 DnD native (không thêm lib), poll 5s.
- [x] B5a push main a4d1d81 + deploy nail-sg OK (healthy)
- [x] B5b API public OK: tạo board id=1 'LNY27 · Tết 2027', thẻ QB_LNY27_QA (thẻ thử)
- [x] B5c QA public shots-public (1920+390, 0 pageerror, 0 hscroll). Còn: hướng dẫn API + gửi Tele
