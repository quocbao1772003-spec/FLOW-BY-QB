import { useEffect, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, type AsItem, type AsJob } from "./api";
import { downloadItem, itemName, fileName } from "./ResultViewer";
import { openLayerEditor } from "../layer-editor/LayerEditor";
import { fileUrl, leApi, type LayerJob } from "../layer-editor/api";
import { parseSvg, renderPng, rewriteAssets, standaloneSvg, viewBox } from "../layer-editor/svgdoc";

/** 09/12: mỗi creative trả 2 bản cạnh nhau — Bản đẹp (GPT) | Bản tự chỉnh (10/12: Opus ghép lớp kiểu Canva; bản cũ NB3 lớp). Một bản lỗi vẫn hiện bản kia + lý do. */

const pngCache = new Map<string, string>(); // key layer job + ts (hoặc tên export) -> object URL

async function twinPng(lj: LayerJob, key: string, opusPng?: boolean): Promise<string> {
  if (pngCache.has(key)) return pngCache.get(key)!;
  const last = (lj.exports || []).slice(-1)[0];
  let url: string;
  if (last) url = fileUrl(lj.id, last); // bản đã chỉnh + lưu trong trình sửa
  else if (opusPng) url = fileUrl(lj.id, "opus.png"); // bản ghép lớp: PNG runner render bằng Chrome (font đã nạp)
  else {
    const svg = parseSvg(await leApi.svg(lj.id));
    rewriteAssets(svg, (n) => fileUrl(lj.id, n));
    url = URL.createObjectURL(await renderPng(await standaloneSvg(svg), viewBox(svg), 1080, 1350));
  }
  pngCache.set(key, url);
  return url;
}

function save(url: string, name: string) {
  return fetch(url, { credentials: "include" }).then(async (r) => {
    if (!r.ok) throw new Error(`Tải ảnh lỗi ${r.status}`);
    const u = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = u; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  });
}

const GEN_ST: Record<string, string> = { pending: "Chờ tạo", gen: "GPT đang tạo ảnh…", qa: "Đang QA…", redo: "Đang làm lại…" };

export function TwinPair({ it, job, onItem, onOpen, gptChips }: { it: AsItem; job: AsJob; onItem(n: AsItem): void; onOpen?(): void; gptChips?: React.ReactNode }) {
  const tw = it.twin || null;
  const [lj, setLj] = useState<LayerJob | null>(null);
  const [png, setPng] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const title = itemName(job, it);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const h = () => setRev((r) => r + 1); // đóng trình sửa -> đọc lại bản đã chỉnh
    window.addEventListener("fb:layer-editor-closed", h);
    return () => window.removeEventListener("fb:layer-editor-closed", h);
  }, []);

  // twin xong -> đọc layer job (để biết bản đã chỉnh) rồi render ảnh xem trước
  useEffect(() => {
    let off = false;
    if (tw?.status !== "done" || !tw.layer_job_id) return;
    leApi.get(tw.layer_job_id).then(async (j) => {
      if (off) return;
      setLj(j);
      const key = `${j.id}|${tw.ts}|${(j.exports || []).slice(-1)[0] || ""}`;
      const u = await twinPng(j, key, tw.source === "opus" && !!tw.png);
      if (!off) setPng(u);
    }).catch((e) => !off && setErr(String(e?.message || e)));
    return () => { off = true; };
  }, [tw?.status, tw?.layer_job_id, tw?.ts, rev]);

  const edit = () => tw?.layer_job_id && openLayerEditor({ jobId: tw.layer_job_id, title: `${title} · bản tự chỉnh` });
  const retry = async () => {
    setBusy(true); setErr("");
    try { onItem(await asApi.twin(it.id)); } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const dlTwin = async () => {
    if (!png) return;
    setErr("");
    try { await save(png, fileName(job, it).replace(/\.(png|jpe?g|webp)$/i, "") + (opus ? "-ghep-lop.png" : "-nb3-lop.png")); } catch (e: any) { setErr(String(e?.message || e)); }
  };
  const opus = !tw || tw.source === "opus";
  const lb = opus ? "Bản tự chỉnh (ghép lớp)" : "Bản tự chỉnh (NB3 lớp)";
  const dlGpt = () => downloadItem(job, it).catch((e) => setErr(String(e?.message || e)));

  return (
    <div className="as-twin">
      <section className="as-twin__c" aria-label="Bản đẹp (GPT)">
        <header className="as-twin__h"><span className="as-twin__lb">Bản đẹp (GPT)</span></header>
        <div className="as-rc__img">
          {it.image_path ? (
            <button type="button" className="as-rc__zoom" aria-label="Xem phóng to bản GPT" onClick={onOpen}><img src={asMedia(it.image_path)} alt={`Bản đẹp GPT · ${title}`} loading="lazy" /></button>
          ) : (
            <div className="as-twin__ph">
              {it.status === "failed" ? <><AsIcon n="alert" /><b>Bản GPT lỗi</b><span>{it.reason || "GPT/Codex không trả ảnh — xem bản tự chỉnh bên cạnh"}</span></>
                : <><span className="as-spin" /><span>{GEN_ST[it.status] || "Đang tạo…"}</span></>}
            </div>
          )}
          {gptChips}
        </div>
        <div className="as-twin__act">
          <button type="button" className="as-btn as-btn--sm" disabled={!it.image_path} onClick={dlGpt}><AsIcon n="download" />Tải</button>
          <button type="button" className="as-btn as-btn--sm" disabled={!it.image_path} title="Chạy Nano Banana 3 tách lớp ngay trên ảnh GPT rồi mở trình sửa"
            onClick={() => openLayerEditor({ src: asMedia(it.image_path), title: `${title} · tách lớp bản GPT` })}><AsIcon n="layers" />Tách lớp để chỉnh</button>
        </div>
      </section>
      <section className="as-twin__c" aria-label={lb}>
        <header className="as-twin__h"><span className="as-twin__lb as-twin__lb--nb">{lb}</span>
          {tw?.status === "done" && tw.n_layers ? <span className="as-twin__ed" title="Mỗi ảnh thành phần, khung, chữ là 1 lớp riêng trong trình sửa">{tw.n_layers} lớp</span> : null}
          {tw?.status === "done" && (tw.hand_swapped ? <span className="as-twin__ok" title="Ảnh SP đã thay bằng ảnh tay đeo thật"><AsIcon n="check" size={12} /><span className="as-twin__okt">Ảnh tay thật</span></span> : null)}
        </header>
        <div className="as-rc__img">
          {tw?.status === "done" ? (
            png ? <button type="button" className="as-rc__zoom" aria-label="Mở trình sửa bản tự chỉnh" onClick={edit}><img src={png} alt={`${lb} · ${title}`} /></button>
              : <div className="as-twin__ph"><span className="as-spin" /><span>Đang dựng ảnh xem trước…</span></div>
          ) : tw?.status === "running" || tw?.status === "queued" ? (
            <div className="as-twin__ph"><span className="as-spin" /><span>{tw.step || (opus ? "Opus đang ghép lớp" : "Nano Banana 3 đang dựng SVG nhiều lớp")}</span>
              <small>{opus ? "Bóc lớp ảnh ref → tạo từng ảnh thành phần → ghép · ~5–12 phút, song song bản GPT" : "~2 phút / ảnh, chạy song song bản GPT"}</small></div>
          ) : tw?.status === "failed" ? (
            <div className="as-twin__ph as-twin__ph--bad"><AsIcon n="alert" /><b>Bản tự chỉnh lỗi</b><span>{tw.error || "Không rõ lý do"}</span></div>
          ) : (
            <div className="as-twin__ph"><AsIcon n="layers" /><span>Chưa có bản tự chỉnh</span><small>Job tạo trước 09/12 — bấm Tạo bản tự chỉnh</small></div>
          )}
        </div>
        {(tw?.note || err) && <p className={`as-twin__note${err ? " as-bad" : ""}`}>{err || tw?.note}</p>}
        <div className="as-twin__act">
          {tw?.status === "done" ? (
            <>
              <button type="button" className="as-btn as-btn--sm" disabled={!png} onClick={dlTwin}><AsIcon n="download" />Tải</button>
              <button type="button" className="as-btn as-btn--sm as-btn--pri" onClick={edit}><AsIcon n="edit" />Chỉnh sửa</button>
              {lj?.exports?.length ? <span className="as-twin__ed">Đã chỉnh {lj.exports.length} lần</span> : null}
              <button type="button" className="as-btn as-btn--sm" disabled={busy} title="Tạo lại bản tự chỉnh (Opus ghép lớp lại từ đầu)" aria-label="Tạo lại bản tự chỉnh" onClick={retry}><AsIcon n="refresh" /></button>
            </>
          ) : tw?.status === "running" || tw?.status === "queued" ? (
            <button type="button" className="as-btn as-btn--sm" disabled><span className="as-spin" />{tw.status === "queued" ? "Chờ runner…" : "Đang dựng…"}</button>
          ) : (
            <button type="button" className="as-btn as-btn--sm" disabled={busy} onClick={retry}><AsIcon n="refresh" />{tw ? "Tạo lại bản tự chỉnh" : "Tạo bản tự chỉnh"}</button>
          )}
        </div>
      </section>
    </div>
  );
}
