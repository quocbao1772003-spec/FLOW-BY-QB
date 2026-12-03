import { useEffect, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, type AsJob } from "./api";
import { openScale } from "./openScale";
import { CloneExtDialog } from "./CloneExtDialog";
import "./ads-scale.css";

const ST: Record<string, [string, string]> = {
  draft: ["Nháp", ""],
  queued: ["Đang chờ máy", "as-chip--ind"],
  running: ["Máy đang chạy", "as-chip--warn"],
  review: ["Chờ duyệt", "as-chip--warn"],
  done: ["Xong", "as-chip--ok"],
  failed: ["Lỗi", "as-chip--bad"],
  cancelled: ["Đã huỷ", ""],
};
const fmt = (s: string) => {
  const d = new Date(/Z|\+/.test(s) ? s : s + "Z");
  return isNaN(+d) ? s : d.toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};

/** Tab "Scale": danh sách job gần đây để mở lại. */
export function ScaleJobs() {
  const [jobs, setJobs] = useState<AsJob[] | null>(null);
  const [err, setErr] = useState("");
  const [dlg, setDlg] = useState(false);
  useEffect(() => {
    let off = false;
    const load = () => asApi.jobs().then((r) => !off && setJobs(r.items.filter((j: any) => !j.params_json?.test))).catch((e) => !off && setErr(String(e?.message || e)));
    load();
    const t = setInterval(load, 5000);
    return () => { off = true; clearInterval(t); };
  }, []);
  return (
    <div className="as-root as-page">
      <div className="as-sech"><div><h2 className="as-h2">Job Scale / Clone gần đây</h2><p className="as-sub">Mở lại để tiếp tục duyệt hoặc xem kết quả. Handora chỉ tạo creative và copy, không bật ads.</p></div><span className="as-sp" /><button type="button" className="as-btn as-btn--pri" onClick={() => setDlg(true)}><AsIcon n="upload" />Clone mẫu ngoài</button></div>
      {dlg && <CloneExtDialog onClose={() => setDlg(false)} />}
      {err && <div className="as-err">{err}</div>}
      <div className="as-card2">
        <div className="as-jl as-jl--head"><span /><span>Nguồn</span><span className="as-c3">Loại</span><span className="as-c4">Creative</span><span>Trạng thái</span></div>
        {jobs === null && !err && <div className="as-empty">Đang tải…</div>}
        {jobs?.length === 0 && <div className="as-empty">Chưa có job nào. Bấm “Scale” trên creative win hoặc “Clone” ở Feed đối thủ.</div>}
        {jobs?.map((j) => {
          const s = ST[j.status] || [j.status, ""];
          const src = j.params_json?.src;
          const ext = j.source_key.startsWith("ext:");
          const th = ext ? j.params_json?.thumb : src?.thumb;
          return (
            <button key={j.id} type="button" className="as-jl" onClick={() => openScale(j.id)}>
              <span className="as-th">{th ? <img src={asMedia(th)} alt="" /> : null}</span>
              <span className="as-pn"><b>{src?.name || (ext ? "Mẫu ngoài" : j.source_key)}</b><span>{fmt(j.created_at)} · {j.id}</span></span>
              <span className="as-c3"><span className="as-chip">{ext ? "Mẫu ngoài" : j.kind === "clone" ? "Clone đối thủ" : "Scale win"}</span></span>
              <span className="as-c4 as-sub" style={{ margin: 0 }}>{j.has_product ? "Có SP" : "Đồ hoạ"}{j.cost_usd ? ` · $${j.cost_usd.toFixed(2)}` : ""}</span>
              <span><span className={`as-chip ${s[1]}`}>{j.status === "done" ? <AsIcon n="check" /> : null}{s[0]}</span></span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
