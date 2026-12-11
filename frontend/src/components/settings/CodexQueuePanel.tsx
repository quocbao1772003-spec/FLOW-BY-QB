import { useEffect, useState } from "react";
import { codexRetryNow, getCodexQueue, type CodexQueueJob, type CodexQueueStatus } from "../../api/client";

/**
 * Settings › OpenAI API — Codex queue (Owner 08/12/2026).
 *
 * GPT Image jobs no longer call the paid API: they wait in a queue on the
 * server and the main PC makes them one by one with Codex (ChatGPT plan).
 * This box shows whether that PC is online, what is waiting and why
 * (plan limit reached → next try time, errors).
 */

const fmtTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : "";

function jobLine(j: CodexQueueJob): string {
  const kind = j.edit ? "Sửa ảnh" : "Tạo ảnh";
  if (j.status === "running") return `#${j.id} ${kind} ${j.size} — đang tạo (lần ${j.attempts})`;
  if (j.status === "queued" && j.next_try_at && new Date(j.next_try_at) > new Date()) {
    const why = j.error_kind === "quota" ? "gói ChatGPT hết lượt" : "lỗi lần trước";
    return `#${j.id} ${kind} ${j.size} — chờ thử lại lúc ${fmtTime(j.next_try_at)} (${why})`;
  }
  if (j.status === "queued") return `#${j.id} ${kind} ${j.size} — đang xếp hàng`;
  if (j.status === "done") return `#${j.id} ${kind} ${j.size} — xong${j.seconds ? ` (${j.seconds}s)` : ""}`;
  return `#${j.id} ${kind} ${j.size} — ${j.status === "canceled" ? "đã huỷ" : "lỗi"}`;
}

export function CodexQueuePanel({ isAdmin }: { isAdmin: boolean }) {
  const [q, setQ] = useState<CodexQueueStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getCodexQueue()
        .then((r) => { if (alive) { setQ(r); setErr(null); } })
        .catch((e) => { if (alive) setErr(e instanceof Error ? e.message : String(e)); });
    void load();
    const t = window.setInterval(load, 10000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);

  async function retry() {
    setBusy(true);
    try {
      await codexRetryNow();
      setQ(await getCodexQueue());
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const waiting = q?.jobs.find((j) => j.status === "queued" && j.last_error);
  return (
    <div className="openai-keys__list" style={{ marginBottom: 10 }}>
      <div className="openai-key">
        <div className="openai-key__main">
          <div className="openai-key__line">
            <strong>Tạo ảnh bằng Codex (gói ChatGPT)</strong>
            <span className={`openai-key__status ${q?.worker_online ? "openai-key__status--ok" : "openai-key__status--bad"}`}>
              {q ? (q.worker_online ? "Máy tạo ảnh đang chạy" : "Máy tạo ảnh đang tắt") : "…"}
            </span>
          </div>
          <div className="settings-panel__radio-hint">
            Ảnh GPT Image xếp hàng, tạo lần lượt bằng gói ChatGPT; gói hết lượt thì tự chuyển sang API OpenAI.
            {q && ` Đang tạo ${q.running} · chờ ${q.queued}`}
            {q && q.waiting_retry > 0 && ` (${q.waiting_retry} chờ thử lại)`}
            {q && ` · 24h xong ${q.done_24h} ảnh`}
            {q?.avg_seconds_24h ? ` · ~${q.avg_seconds_24h}s/ảnh` : ""}
          </div>
          {q?.fallback?.sub_exhausted && (
            <div className="settings-panel__radio-hint openai-key__detail">
              Gói ChatGPT hết lượt tới{" "}
              {q.fallback.quota_until ? new Date(q.fallback.quota_until).toLocaleString("vi-VN") : "?"} —{" "}
              {q.fallback.active
                ? `đang tạo bằng API OpenAI (~$${q.fallback.cost_usd_per_image.toFixed(3)}/ảnh, đã tạo ${q.fallback.api_images_window} ảnh)`
                : q.fallback.paused
                  ? "API đã dừng theo lệnh Bỏ qua, chờ gói hồi lượt"
                  : !q.fallback.enabled
                    ? "API dự phòng đang tắt, chờ gói hồi lượt"
                    : !q.fallback.has_key
                      ? "chưa có API key OpenAI, chờ gói hồi lượt"
                      : `API tạm dừng: ${q.fallback.api_error || "lỗi API"}`}
            </div>
          )}
          {waiting && (
            <div className="settings-panel__radio-hint openai-key__detail" title={waiting.last_error}>
              Lỗi gần nhất: {waiting.last_error.replace(/^CODEX_[A-Z_]+:\s*/, "")}
            </div>
          )}
          {q && q.jobs.length > 0 && (
            <ul className="settings-panel__radio-hint" style={{ margin: "4px 0 0", paddingLeft: 16 }}>
              {q.jobs.slice(0, 8).map((j) => <li key={j.id}>{jobLine(j)}</li>)}
              {q.jobs.length > 8 && <li>… và {q.jobs.length - 8} ảnh nữa</li>}
            </ul>
          )}
          {err && <div className="openai-keys__msg openai-keys__msg--bad" role="alert">{err}</div>}
        </div>
        {isAdmin && q && q.waiting_retry > 0 && (
          <div className="openai-key__actions">
            <button type="button" className="openai-key__btn" onClick={() => void retry()} disabled={busy}
              title="Bỏ thời gian chờ, cho máy Codex thử lại ngay">
              Thử lại ngay
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
