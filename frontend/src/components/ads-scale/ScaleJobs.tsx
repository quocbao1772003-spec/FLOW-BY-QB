import { useEffect, useMemo, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, type AsCandidate, type AsJob } from "./api";
import { openScale } from "./openScale";
import { CloneExtDialog } from "./CloneExtDialog";
import { loadCandidates } from "./ScaleButton";
import { alThumb } from "../ads-library/api";
import { isRestartError, RESTART_MESSAGE } from "../../lib/fetchRetry";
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
/** Ảnh Shopify CDN: xin bản nhỏ cho thẻ. */
const small = (u: string) => (/cdn\.shopify\.com/.test(u) ? u + (u.includes("?") ? "&" : "?") + "width=360" : u);
/** Job test/lưu trữ của team: ẩn khỏi danh sách mặc định (không xoá dữ liệu). */
export const isTestJob = (j: AsJob) => { const p: any = j.params_json || {}; return !!(p.test || p.archived); };

function view(j: AsJob, cand: Map<string, AsCandidate>) {
  const p: any = j.params_json || {};
  const ext = j.source_key.startsWith("ext:");
  const c = cand.get(j.source_key);
  const prods = (j.products_json || []).filter((x: any) => x.picked !== false);
  const own = ext ? p.thumb : p.src?.thumb;
  const lib = !own && c?.thumb ? alThumb(c.thumb, 480) : "";
  const thumb = own || lib || (prods[0] as any)?.image || null;
  const name = p.label || p.src?.name || c?.name || (prods[0] as any)?.title || (ext ? "Mẫu ngoài" : j.kind === "clone" ? "Ad đối thủ" : "Creative win");
  const n = p.n || prods.length || 0;
  const pn = prods.map((x: any) => x.title).filter(Boolean);
  const sub = [n ? `${n} mẫu` : "", pn.length ? pn.slice(0, 3).join(", ") + (pn.length > 3 ? ` +${pn.length - 3}` : "") : ""].filter(Boolean).join(" · ");
  const type = ext ? "Mẫu ngoài" : j.kind === "clone" ? "Clone đối thủ" : "Scale win";
  return { thumb: !thumb ? "" : /^https?:/.test(thumb) ? small(thumb) : thumb.startsWith("/api/al/media/") ? alThumb(thumb.slice(14), 480) : thumb.startsWith("/") ? thumb : asMedia(thumb), name, sub, type };
}

/** Tab "Scale": lưới thẻ job gần đây để mở lại. */
export function ScaleJobs() {
  const [jobs, setJobs] = useState<AsJob[] | null>(null);
  const [cand, setCand] = useState<Map<string, AsCandidate>>(new Map());
  const [err, setErr] = useState("");
  const [dlg, setDlg] = useState(false);
  const [showTest, setShowTest] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let off = false;
    loadCandidates().then((m) => !off && setCand(m));
    // Clear the error as soon as a poll succeeds again (a short restart used
    // to leave a stale "502" on screen forever).
    const load = () => asApi.jobs()
      .then((r) => { if (!off) { setJobs(r.items); setErr(""); } })
      .catch((e) => {
        if (off) return;
        const m = String(e?.message || e);
        setErr(isRestartError(m) ? RESTART_MESSAGE : m);
      });
    load();
    const t = setInterval(load, 5000);
    return () => { off = true; clearInterval(t); };
  }, [tick]);
  const nTest = useMemo(() => (jobs || []).filter(isTestJob).length, [jobs]);
  const list = useMemo(() => (jobs || []).filter((j) => showTest || !isTestJob(j)), [jobs, showTest]);
  return (
    <div className="as-root as-page">
      <div className="as-sech">
        <div><h2 className="as-h2">Job Scale / Clone gần đây</h2><p className="as-sub">Mở lại để tiếp tục duyệt hoặc xem kết quả. Handora chỉ tạo creative và copy, không bật ads.</p></div>
        <span className="as-sp" />
        {nTest > 0 && (
          <label className="as-jtoggle"><input type="checkbox" checked={showTest} onChange={(e) => setShowTest(e.target.checked)} />Hiện job test ({nTest})</label>
        )}
        <button type="button" className="as-btn as-btn--pri" onClick={() => setDlg(true)}><AsIcon n="upload" />Clone mẫu ngoài</button>
      </div>
      {dlg && <CloneExtDialog onClose={() => setDlg(false)} />}
      {err && (
        <div className="as-err as-err--box">
          <AsIcon n="alert" />
          <span>{err}</span>
          <button type="button" className="as-btn" style={{ marginLeft: "auto" }} onClick={() => { setErr(""); setTick((v) => v + 1); }}>Thử lại</button>
        </div>
      )}
      {jobs === null && !err && <div className="as-empty">Đang tải…</div>}
      {jobs && list.length === 0 && <div className="as-empty">Chưa có job nào. Bấm “Scale” trên creative win hoặc “Clone” ở Feed đối thủ.</div>}
      <div className="as-jgrid">
        {list.map((j) => {
          const s = ST[j.status] || [j.status, ""];
          const v = view(j, cand);
          const pct = j.status === "running" ? Math.round((j.progress_json as any)?.pct || 0) : null;
          return (
            <button key={j.id} type="button" className={`as-jc${isTestJob(j) ? " as-jc--test" : ""}`} onClick={() => openScale(j.id)} title={v.name}>
              <span className="as-jc-th">
                {v.thumb ? <img src={v.thumb} alt="" loading="lazy" decoding="async" /> : <AsIcon n="image" />}
                <span className={`as-chip as-jc-st ${s[1]}`}>{j.status === "done" ? <AsIcon n="check" /> : null}{s[0]}{pct !== null ? ` ${pct}%` : ""}</span>
                {pct !== null && <span className="as-jc-bar"><i style={{ width: `${pct}%` }} /></span>}
              </span>
              <span className="as-jc-b">
                <b className="as-jc-t">{v.name}</b>
                <span className="as-jc-s">{v.sub || " "}</span>
                <span className="as-jc-m">
                  <span className="as-chip">{v.type}</span>
                  <span className="as-sp" />
                  <span>{j.cost_usd ? `$${j.cost_usd.toFixed(2)}` : "$0"}</span>
                </span>
                <span className="as-jc-d">{fmt(j.created_at)}{isTestJob(j) ? " · test" : ""}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
