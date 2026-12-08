import { useEffect, useState } from "react";
import {
  addOpenAiKey,
  deleteOpenAiKey,
  getOpenAiImageStatus,
  testOpenAiKey,
  type OpenAiImageStatus,
  type OpenAiKeyStatus,
  type OpenAiPoolKey,
} from "../../api/client";
import { useOpenAiKeyStore } from "../../store/openaiKey";
import { IconSpinner } from "../../canvas/icons";
import { CodexQueuePanel } from "./CodexQueuePanel";

/**
 * Settings › OpenAI API — the shared key pool.
 *
 * Every Flowboard user generates with the same pool: keys an admin adds
 * are the base (tried first), keys staff add are merged in. When a key
 * runs out of credit / is rejected / is rate-limited the job moves on to
 * the next key. Keys are never shown in full — only ••••1234, who added
 * it and its status. Admin removes any key; staff only their own.
 */

const STATUS_LABEL: Record<OpenAiKeyStatus, string> = {
  untested: "Chưa kiểm tra",
  ok: "Hoạt động",
  invalid: "Key sai",
  no_credit: "Hết credit",
  rate_limited: "Đang bị giới hạn",
  error: "Lỗi",
};

function statusClass(st: OpenAiKeyStatus): string {
  if (st === "ok") return "openai-key__status--ok";
  if (st === "untested" || st === "rate_limited") return "openai-key__status--warn";
  return "openai-key__status--bad";
}

function KeyRow({
  k,
  busy,
  onTest,
  onDelete,
}: {
  k: OpenAiPoolKey;
  busy: boolean;
  onTest(): void;
  onDelete(): void;
}) {
  const label = k.status === "rate_limited" && !k.coolingUntil ? STATUS_LABEL.ok : STATUS_LABEL[k.status];
  return (
    <div className="openai-key">
      <div className="openai-key__main">
        <div className="openai-key__line">
          <code className="openai-key__mask">{k.masked}</code>
          {k.base && <span className="model-badge">Base</span>}
          <span className={`openai-key__status ${statusClass(k.status)}`}>{label}</span>
        </div>
        <div className="settings-panel__radio-hint">
          {k.addedByMe ? "Bạn thêm" : k.addedBy ? `${k.addedBy} thêm` : "Thêm trên máy này"}
          {k.models.length > 0 && ` · ${k.models.length} model ảnh`}
          {k.status !== "ok" && k.status !== "untested" && k.statusDetail && (
            <span className="openai-key__detail" title={k.statusDetail}>
              {" · "}
              {k.statusDetail.replace(/^OPENAI_[A-Z_]+:\s*/, "")}
            </span>
          )}
        </div>
      </div>
      <div className="openai-key__actions">
        <button type="button" className="openai-key__btn" onClick={onTest} disabled={busy}
          title="Kiểm tra kết nối (GET /v1/models — miễn phí)">
          {busy ? <IconSpinner size={11} /> : "Kiểm tra"}
        </button>
        {k.canDelete && (
          <button type="button" className="openai-key__btn openai-key__btn--danger"
            onClick={onDelete} disabled={busy} title="Xoá key khỏi kho">
            Xoá
          </button>
        )}
      </div>
    </div>
  );
}

export function OpenAiKeysSection() {
  const setStore = useOpenAiKeyStore((s) => s.set);
  const [st, setSt] = useState<OpenAiImageStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = (next: OpenAiImageStatus) => {
    setSt(next);
    setStore(next);
  };

  useEffect(() => {
    getOpenAiImageStatus().then(apply).catch((e) =>
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleAdd() {
    const key = draft.trim();
    if (!key || adding) return;
    setAdding(true);
    setMsg(null);
    try {
      const res = await addOpenAiKey(key);
      apply(res);
      setDraft("");
      setMsg(res.test.ok
        ? { ok: true, text: `Đã thêm vào kho · kết nối OK · ${res.test.imageModels?.length ?? 0} model ảnh` }
        : { ok: false, text: `Đã thêm nhưng kiểm tra lỗi: ${res.test.error ?? "không rõ"}` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setAdding(false);
    }
  }

  async function handleTest(id: number) {
    setBusyId(id);
    setMsg(null);
    try {
      const res = await testOpenAiKey(id);
      apply(res);
      setMsg(res.test.ok
        ? { ok: true, text: `Kết nối OK · ${res.test.imageModels?.length ?? 0} model ảnh dùng được` }
        : { ok: false, text: res.test.error ?? "Kiểm tra thất bại" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(k: OpenAiPoolKey) {
    if (!window.confirm(`Xoá key ${k.masked} khỏi kho chung? Mọi người sẽ không dùng key này nữa.`)) return;
    setBusyId(k.id);
    setMsg(null);
    try {
      apply(await deleteOpenAiKey(k.id));
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  }

  const keys = st?.keys ?? [];
  return (
    <div className="settings-panel__section">
      <div className="settings-panel__label">OpenAI API</div>
      {st?.backend === "codex" && <CodexQueuePanel isAdmin={!!st.isAdmin} />}
      <div className="settings-panel__hint openai-keys__intro">
        {st?.backend === "codex"
          ? "API trả phí đang khoá (Owner 08/12). Key bên dưới chỉ giữ lại để bật lại khi cần, không dùng để tạo ảnh."
          : "Kho key dùng chung cho cả team. Key quản trị viên thêm là key chính (dùng trước); key bạn thêm được gộp vào kho. Hết credit hoặc lỗi thì tự chuyển sang key kế tiếp."}
      </div>

      {keys.length > 0 && (
        <div className="settings-panel__radio-group openai-keys__list">
          {keys.map((k) => (
            <KeyRow key={k.id} k={k} busy={busyId === k.id}
              onTest={() => void handleTest(k.id)} onDelete={() => void handleDelete(k)} />
          ))}
        </div>
      )}

      <div className="openai-keys__add">
        <input
          type="password"
          className="openai-keys__input"
          placeholder="Dán API key OpenAI (sk-…)"
          value={draft}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleAdd();
          }}
        />
        <button type="button" className="openai-keys__add-btn" onClick={() => void handleAdd()}
          disabled={adding || !draft.trim()}>
          {adding ? <IconSpinner size={12} /> : "Thêm & kiểm tra"}
        </button>
      </div>

      {msg && (
        <div className={`openai-keys__msg ${msg.ok ? "openai-keys__msg--ok" : "openai-keys__msg--bad"}`}
          role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </div>
      )}
      <div className="settings-panel__hint">
        Tạo key tại platform.openai.com/api-keys. Key được mã hoá trên server, không ai xem lại được.
        {st && st.modelsSource === "account" && ` Kho đang dùng được ${st.models.length} model ảnh.`}
      </div>
    </div>
  );
}
