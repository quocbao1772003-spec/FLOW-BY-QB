import { useCallback, useEffect, useRef, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, runAction, type AsCampaign, type AsJob, type AsParams, type AsPreset, type ScaleAction } from "./api";
import { Step1, StepExt1, Step2, Step3, Step4, Step5, Step6, eta } from "./Steps";
import "./ads-scale.css";

const NAMES: Record<number, string> = { 1: "Loại scale", 2: "Chọn tệp SP", 3: "Kiểm ảnh ref", 4: "Thông tin chiến dịch", 5: "Tạo", 6: "Kết quả" };
const stepsFor = (hasProd: boolean) => (hasProd ? [1, 2, 3, 4, 5, 6] : [1, 4, 5, 6]);
/** Việc máy đang làm → bước tương ứng trên thanh 6 bước. */
const ACT_STEP: Record<string, number> = { analyze: 1, products: 2, refcheck: 3, webscan: 4, generate: 5, redo: 5, copy: 6, notify: 6 };
export const ACT_LABEL: Record<string, string> = { analyze: "Phân tích ad gốc", products: "Lấy tệp SP", refcheck: "Kiểm ảnh ref", webscan: "Đọc dữ liệu web", generate: "Tạo creative", redo: "Làm lại creative", copy: "Viết ads copy", notify: "Gửi Telegram" };
const isRunning = (j: AsJob) => j.status === "queued" || j.status === "running";
/** Việc máy đang làm: runner ghi progress.stage theo từng bước (params.action có thể còn là việc đầu chuỗi). */
const curAct = (j: AsJob) => (isRunning(j) && j.progress_json?.stage) || j.params_json?.action || "";
/** Bước job đang ở thật (máy đang chạy bước nào / đã tới bước nào). */
function liveStep(j: AsJob) {
  if (j.status === "review" || j.status === "done") return 6;
  const a = curAct(j);
  if (isRunning(j) || j.status === "failed") return ACT_STEP[a] ?? Math.max(1, j.step || 1);
  return Math.max(1, j.step || 1);
}

function Stepper({ steps, step, live, reach, running, ext, onPick }: { steps: number[]; step: number; live: number; reach: number; running: boolean; ext?: boolean; onPick(n: number): void }) {
  const ref = useRef<HTMLElement>(null);
  // Màn hẹp: cuộn thanh bước để bước đang xem luôn nằm trong khung.
  useEffect(() => {
    const nav = ref.current, on = nav?.querySelector<HTMLElement>(".as-on");
    if (nav && on && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
  }, [step]);
  return (
    <nav className="as-stp" aria-label="Các bước" ref={ref}>
      {[1, 2, 3, 4, 5, 6].map((n, k) => {
        const sk = !steps.includes(n);
        const ok = !sk && n <= reach;
        const run = running && n === live;
        const cls = sk ? "skip" : n === step ? "on" : n < live || (n === live && !running && live === 6) ? "done" : "";
        const name = ext && n === 1 ? "Phân tích mẫu" : NAMES[n];
        return (
          <span key={n} style={{ display: "contents" }}>
            {k > 0 && <span className="as-stp__sep" />}
            <button type="button" className={`as-stp__i${cls ? ` as-${cls}` : ""}${run ? " as-run" : ""}`} disabled={!ok} aria-current={n === step ? "step" : undefined}
              title={sk ? "Bỏ qua với job này" : ok ? (n === live ? "Bước đang ở" : "Bấm để xem lại bước này") : "Chưa tới bước này"} onClick={() => ok && onPick(n)}>
              <span className="as-stp__n">{run ? <span className="as-spin" /> : cls === "done" ? <AsIcon n="check" /> : n}</span>
              <span>{name}{sk ? " (bỏ qua)" : ""}</span>
            </button>
          </span>
        );
      })}
    </nav>
  );
}

export function ScaleWizard({ jobId, onClose }: { jobId: string; onClose(): void }) {
  const [job, setJob] = useState<AsJob | null>(null);
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [presets, setPresets] = useState<AsPreset[]>([]);
  const started = useRef<Record<string, boolean>>({});
  /** true = màn tự nhảy theo bước máy đang chạy; Owner bấm xem lại bước cũ thì tắt. */
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  followRef.current = follow;

  useEffect(() => {
    let off = false;
    asApi.job(jobId).then((j) => {
      if (off) return;
      setJob(j);
      setStep(liveStep(j));
    }).catch((e) => !off && setErr(String(e?.message || e)));
    asApi.meta().then((m) => !off && setPresets(m.presets)).catch(() => undefined);
    return () => { off = true; };
  }, [jobId]);

  // Job đang chạy (do tab khác, Telegram hay runner tự chạy): tự đọc lại mỗi 3s, màn đi theo bước đang chạy.
  const remoteRun = !!job && isRunning(job) && !busy;
  useEffect(() => {
    if (!remoteRun) return;
    let off = false;
    const t = setInterval(() => {
      asApi.job(jobId).then((j) => {
        if (off) return;
        setJob(j);
        if (followRef.current) setStep(liveStep(j));
      }).catch(() => undefined);
    }, 3000);
    return () => { off = true; clearInterval(t); };
  }, [remoteRun, jobId]);

  const act = useCallback(async (a: ScaleAction, extra: Partial<AsParams> = {}, label = "Máy đang xử lý…") => {
    if (!job) return null;
    setBusy(label);
    setErr(null);
    try {
      const r = await runAction(job, a, extra, (j) => { setJob(j); if (followRef.current) setStep(liveStep(j)); });
      setJob(r);
      if (r.status === "failed") setErr(r.error || "Máy báo lỗi");
      return r;
    } catch (e) {
      setErr(String((e as Error)?.message || e));
      return null;
    } finally {
      setBusy(null);
    }
  }, [job]);

  // Tự chạy phân tích / kiểm ref / quét web khi vào bước tương ứng (1 lần mỗi job)
  useEffect(() => {
    if (!job || busy || job.status !== "draft") return;
    const once = (k: string, fn: () => void) => { if (!started.current[k]) { started.current[k] = true; fn(); } };
    if (step === 1 && !job.analysis_json) once("a", () => void act("analyze", {}, "Máy đang phân tích ad gốc…"));
    if (step === 3 && !(job.items && job.items.length)) once("r", () => void act("refcheck", {}, "Máy đang kiểm ảnh ref…"));
    if (step === 4 && !job.params_json?.campaign) once("w", () => void act("webscan", {}, "Máy đang đọc dữ liệu web Handora…"));
  }, [step, job, busy, act]);

  if (!job) {
    return (
      <div className="as-wiz as-root">
        <div className="as-wz-top"><button className="as-ibtn" onClick={onClose} aria-label="Đóng"><AsIcon n="left" size={16} /></button><div className="as-grow"><h1>{err ? "Không mở được job" : "Đang tải…"}</h1><span>{err}</span></div></div>
      </div>
    );
  }

  const ext = job.source_key.startsWith("ext:");
  const hasProd = ext || !!job.has_product;
  const steps = stepsFor(hasProd);
  const cl = job.kind === "clone";
  const src = job.params_json?.src;
  const params = job.params_json || {};
  const camp: AsCampaign = params.campaign || {};
  const picked = (job.products_json || []).filter((p) => p.picked !== false);
  const generating = isRunning(job);
  const its = job.items || [];
  const live = liveStep(job);
  // Bấm được: mọi bước đã qua. Job nháp: tới bước xa nhất đã mở; job đã chạy/xong: tới bước đang ở.
  const reach = job.status === "draft" ? Math.max(live, step) : live;
  // Chỉ xem: đang xem bước khác bước máy đang ở (job đang chạy hoặc đã tạo xong).
  const ro = job.status !== "draft" && step !== live;
  const lock = !!busy || generating;
  const pick = (n: number) => {
    setStep(n);
    setFollow(n === live);
  };
  const back = () => { setStep(live); setFollow(true); };
  const logs = job.progress_json?.log || [];
  const lastLog = logs.length ? logs[logs.length - 1].replace(/^\d{1,2}:\d{2}(:\d{2})?\s*/, "") : "";

  const go = (d: number) => {
    const n = steps[steps.indexOf(step) + d];
    if (!n) return;
    setStep(n);
    if (job.status === "draft") void asApi.patchJob(job.id, { step: n }).catch(() => undefined);
  };
  const setHasProd = (v: boolean) => { asApi.patchJob(job.id, { has_product: v ? 1 : 0 }).then(setJob).catch((e) => setErr(String(e?.message || e))); };
  const setCamp = (patch: Partial<AsCampaign>) => setJob({ ...job, params_json: { ...params, campaign: { ...camp, ...patch } } });
  const setPrompt = (v: string) => setJob({ ...job, params_json: { ...params, custom_prompt: v } });
  const saveCamp = () => { asApi.patchJob(job.id, { params_json: job.params_json }).catch(() => undefined); };
  const next = async () => {
    if (step === 2) await asApi.patchJob(job.id, { products_json: job.products_json }).catch(() => undefined);
    if (step === 4) saveCamp();
    go(1);
  };
  const startGen = async () => {
    const r = await act("generate", {}, "Máy đang tạo creative…");
    if (r && (r.status === "review" || r.status === "done")) setStep(6);
  };

  const info: Record<number, string> = {
    1: ext ? "Nguồn: mẫu ngoài" : cl ? `Nguồn: ${src?.brand || "đối thủ"}` : `Nguồn: ad win ${src?.win_score ?? ""} điểm`,
    2: `<b>${picked.length}</b> SP được chọn`,
    3: `<b>${its.filter((i) => i.ref_status === "ok").length}</b> đủ ref · <b>${its.filter((i) => i.ref_status === "weak").length}</b> tạm · <b>${its.filter((i) => i.ref_status === "replaced" || i.ref_status === "miss").length}</b> thay thế`,
    4: "AI điền sẵn · kiểm trước khi tạo",
    5: `${hasProd ? picked.length : params.n || 5} creative · 1080×1350${job.progress_json?.eta_s ? ` · ${eta(job.progress_json.eta_s)}` : ""}`,
  };

  return (
    <div className="as-wiz as-root">
      <div className="as-wz-top">
        <button className="as-ibtn" aria-label="Quay lại" onClick={onClose}><AsIcon n="left" size={16} /></button>
        <div className="as-grow"><h1>{ext ? "Clone mẫu ngoài" : cl ? "Clone ad đối thủ" : "Scale creative win"}</h1><span>{src?.name || job.source_key} · {ext ? "mẫu ngoài" : cl ? `đối thủ ${src?.brand || ""}` : `điểm win ${src?.win_score ?? "—"}`}</span></div>
        <span className="as-chip as-chip--warn"><AsIcon n="shield" />Không tạo/bật ads trên Meta</span>
      </div>
      <Stepper steps={steps} step={step} live={live} reach={reach} running={generating} ext={ext} onPick={pick} />
      {busy ? <div className="as-busy" role="status"><span className="as-spin" /><span className="as-busy__t">{busy}{lastLog ? ` · ${lastLog}` : ""}</span></div>
        : generating ? <div className="as-busy" role="status"><span className="as-spin" /><span className="as-busy__t">Máy đang chạy: {ACT_LABEL[curAct(job)] || "xử lý"}{job.status === "queued" ? " (đang chờ máy)" : ""}{lastLog ? ` · ${lastLog}` : ""}</span>{step !== live && <button type="button" className="as-btn as-btn--sm" onClick={back}>Xem bước đang chạy</button>}</div> : null}
      {ro && !generating && <div className="as-viewbar" role="status"><AsIcon n="info" />Đang xem lại bước {steps.indexOf(step) + 1}: {ext && step === 1 ? "Phân tích mẫu" : NAMES[step]} (chỉ xem)<span className="as-sp" /><button type="button" className="as-btn as-btn--sm" onClick={back}>Về {NAMES[live]}</button></div>}
      {err && !busy && <div className="as-err"><AsIcon n="alert" />{err}</div>}
      <div className="as-sc-body">
        <fieldset className="as-ro" disabled={step !== 5 && step !== 6 && (ro || generating)} style={{ maxWidth: step === 6 ? 1240 : 1120, margin: "0 auto" }}>
          {step === 1 && ext && <StepExt1 job={job} busy={lock} onRe={() => void act("analyze", {}, "Máy đang phân tích lại…")} />}
          {step === 1 && !ext && <Step1 job={job} cl={cl} busy={lock} setHasProd={setHasProd} onRe={() => void act("analyze", {}, "Máy đang phân tích lại…")} />}
          {step === 2 && <Step2 job={job} setJob={setJob} presets={presets} busy={lock} act={act} />}
          {step === 3 && <Step3 job={job} busy={lock} onRe={() => void act("refcheck", {}, "Máy đang kiểm lại ảnh ref…")} />}
          {step === 4 && <Step4 camp={camp} setCamp={setCamp} saveCamp={saveCamp} busy={lock} onRe={() => void act("webscan", {}, "Máy đang đọc lại dữ liệu web…")} prompt={params.custom_prompt || ""} setPrompt={setPrompt} />}
          {step === 5 && <Step5 job={job} setJob={setJob} generating={generating} hasProd={hasProd} />}
          {step === 6 && <Step6 job={job} setJob={setJob} act={act} busy={lock} />}
        </fieldset>
      </div>
      {step < 6 && !ro && (
        <div className="as-wz-foot">
          <button className="as-btn" disabled={steps.indexOf(step) === 0 || !!busy || generating} onClick={() => go(-1)}><AsIcon n="left" />Quay lại</button>
          <div className="as-grow" dangerouslySetInnerHTML={{ __html: info[step] || "" }} />
          {step === 5 ? (
            <button className="as-btn as-btn--pri" disabled={!!busy || generating} onClick={startGen}><AsIcon n="play" />{generating ? "Đang chạy…" : "Bắt đầu tạo"}</button>
          ) : (
            <button className="as-btn as-btn--pri" disabled={!!busy || (step === 2 && picked.length === 0)} onClick={next}>Tiếp tục<AsIcon n="right" /></button>
          )}
        </div>
      )}
      <span className="as-hid">{asMedia("")}</span>
    </div>
  );
}
