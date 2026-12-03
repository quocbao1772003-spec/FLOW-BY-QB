import { useCallback, useEffect, useRef, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, asMedia, runAction, type AsCampaign, type AsJob, type AsParams, type AsPreset, type ScaleAction } from "./api";
import { Step1, StepExt1, Step2, Step3, Step4, Step5, Step6, eta } from "./Steps";
import "./ads-scale.css";

const NAMES: Record<number, string> = { 1: "Loại scale", 2: "Chọn tệp SP", 3: "Kiểm ảnh ref", 4: "Thông tin chiến dịch", 5: "Tạo", 6: "Kết quả" };
const stepsFor = (hasProd: boolean) => (hasProd ? [1, 2, 3, 4, 5, 6] : [1, 4, 5, 6]);

function Stepper({ steps, step, ext }: { steps: number[]; step: number; ext?: boolean }) {
  return (
    <div className="as-stp">
      {[1, 2, 3, 4, 5, 6].map((n, k) => {
        const sk = !steps.includes(n);
        const cls = sk ? "skip" : n === step ? "on" : steps.indexOf(n) < steps.indexOf(step) ? "done" : "";
        return (
          <span key={n} style={{ display: "contents" }}>
            {k > 0 && <span className="as-stp__sep" />}
            <span className={`as-stp__i${cls ? ` as-${cls}` : ""}`}>
              <span className="as-stp__n">{cls === "done" ? <AsIcon n="check" /> : n}</span>
              <span>{ext && n === 1 ? "Phân tích mẫu" : NAMES[n]}{sk ? " (bỏ qua)" : ""}</span>
            </span>
          </span>
        );
      })}
    </div>
  );
}

export function ScaleWizard({ jobId, onClose }: { jobId: string; onClose(): void }) {
  const [job, setJob] = useState<AsJob | null>(null);
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [presets, setPresets] = useState<AsPreset[]>([]);
  const started = useRef<Record<string, boolean>>({});

  useEffect(() => {
    let off = false;
    asApi.job(jobId).then((j) => {
      if (off) return;
      setJob(j);
      const running = j.status === "queued" || j.status === "running";
      setStep(j.status === "review" || j.status === "done" ? 6 : running && j.params_json?.action === "generate" ? 5 : Math.max(1, j.step || 1));
    }).catch((e) => !off && setErr(String(e?.message || e)));
    asApi.meta().then((m) => !off && setPresets(m.presets)).catch(() => undefined);
    return () => { off = true; };
  }, [jobId]);

  const act = useCallback(async (a: ScaleAction, extra: Partial<AsParams> = {}, label = "Máy đang xử lý…") => {
    if (!job) return null;
    setBusy(label);
    setErr(null);
    try {
      const r = await runAction(job, a, extra, setJob);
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
  const generating = job.status === "queued" || job.status === "running";
  const its = job.items || [];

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
      <Stepper steps={steps} step={step} ext={ext} />
      {busy && <div className="as-busy"><span className="as-spin" />{busy}{job.progress_json?.stage ? ` · ${job.progress_json.stage}` : ""}</div>}
      {err && !busy && <div className="as-err"><AsIcon n="alert" />{err}</div>}
      <div className="as-sc-body">
        <div style={{ maxWidth: step === 6 ? 1240 : 1120, margin: "0 auto" }}>
          {step === 1 && ext && <StepExt1 job={job} busy={!!busy} onRe={() => void act("analyze", {}, "Máy đang phân tích lại…")} />}
          {step === 1 && !ext && <Step1 job={job} cl={cl} busy={!!busy} setHasProd={setHasProd} onRe={() => void act("analyze", {}, "Máy đang phân tích lại…")} />}
          {step === 2 && <Step2 job={job} setJob={setJob} presets={presets} busy={!!busy} act={act} />}
          {step === 3 && <Step3 job={job} busy={!!busy} onRe={() => void act("refcheck", {}, "Máy đang kiểm lại ảnh ref…")} />}
          {step === 4 && <Step4 camp={camp} setCamp={setCamp} saveCamp={saveCamp} busy={!!busy} onRe={() => void act("webscan", {}, "Máy đang đọc lại dữ liệu web…")} prompt={params.custom_prompt || ""} setPrompt={setPrompt} />}
          {step === 5 && <Step5 job={job} generating={generating} hasProd={hasProd} />}
          {step === 6 && <Step6 job={job} setJob={setJob} act={act} busy={!!busy} />}
        </div>
      </div>
      {step < 6 && (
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
