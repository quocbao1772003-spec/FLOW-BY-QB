# PROGRESS - Mail dash (MLDASH-1218-HD, Owner duyet mockup 18/12)

## Da lam
- `companies/handora/email/library/milled/tools/sync_klaviyo_dash.py <data_dir> [--fe <frontend>]` (repo ai-company-os): dung dash.json.
  - Khong key / loi mang: chay build_dash_mock.py (them env DASH_NO_RENDER, DASH_OUT) -> cung schema mock + `source:"local"`, `pulled`, `note`.
  - Co key (secrets/klaviyo.env): CHI DOC Klaviyo (GET + POST *-values-reports, revision 2026-10-15), ghi de stat/subject/preheader/status cua flow + campaign, avg, period.
  - Trang thai mail suy tu Klaviyo status + KEEP.txt + push_log + decisions.jsonl. Ghi atomic, khong in/ghi key.
- Backend `GET /api/ml/dash` doc `ML_DIR/dash.json` (404 neu chua co) + test.
- Frontend: `useDash()` fetch `/api/ml/dash`, loi/404 -> mock/dash.json; dong nguon + ngay dong bo o `<Mock/>`.

## Con cho
- Key Klaviyo read-only (scopes campaigns:read, flows:read, metrics:read, templates:read) -> secrets/klaviyo.env. Nhanh `klaviyo` cua sync CHUA chay thu that (chua co key): kiem lai shape response (campaign-messages included, flow-actions, group_by) khi co key.
- Mail flow moi (khong co trong inventory local) chua tu them, thieu anh render; campaign moi them voi img null.
- Deploy: chep dash.json vao STORAGE_DIR/mail_library/ tren server (chua deploy).
