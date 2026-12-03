import { useCallback, useEffect, useState } from "react";
import { AfIcon } from "./AfIcon";
import { afApi, type AfCompetitor } from "./afApi";
import { fd } from "./feedUtil";
import "./ads-scale.css";
import "./ads-feed.css";

const ST: Record<string, [string, string]> = { pending: ["Chờ cào", "af-warn"], ok: ["Đã cào", "af-ok"], error: ["Lỗi cào", "af-bad"], running: ["Đang cào", "af-warn"] };

/** Dialog "Thêm đối thủ" + danh sách đối thủ (Cào ngay / gỡ). */
export function CompetitorsDialog({ onClose, onChanged }: { onClose(): void; onChanged(): void }) {
  const [items, setItems] = useState<AfCompetitor[] | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(() => afApi.competitors().then((r) => setItems(r.items.filter((c) => c.active))).catch((e) => setErr(String(e?.message || e))), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const add = async () => {
    if (!input.trim()) return;
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await afApi.addCompetitor(input.trim());
      setInput("");
      setMsg(r.existing ? `“${r.item.name || r.item.page_id}” đã có trong danh sách, đã xếp lịch cào lại.` : `Đã thêm “${r.item.name || r.item.page_id}”, sẽ được cào trong ~30 phút.`);
      await load(); onChanged();
    } catch (e) {
      const m = String((e as Error)?.message || e);
      setErr(m.startsWith("422") ? "Không nhận ra đầu vào. Dán link Ads Library, link trang Facebook, page id hoặc tên." : m);
    } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>) => { setErr(""); try { await fn(); await load(); onChanged(); } catch (e) { setErr(String((e as Error)?.message || e)); } };

  return (
    <div className="as-root af-ov" role="dialog" aria-modal="true" aria-label="Đối thủ" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="af-cd">
        <div className="af-cd__h"><h3>Đối thủ theo dõi</h3><button type="button" className="as-ibtn" aria-label="Đóng" onClick={onClose}><AfIcon n="x" /></button></div>
        <div className="af-cd__b">
          <div className="af-add">
            <input className="as-inp" value={input} placeholder="Tên page, link Ads Library hoặc page id" aria-label="Đối thủ mới"
              onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
            <button type="button" className="as-btn as-btn--pri" disabled={busy || !input.trim()} onClick={() => void add()}><AfIcon n="plus" />Thêm</button>
          </div>
          <p className="af-note">Máy chính cào mỗi ngày 06:00; đối thủ mới được cào trong ~30 phút.</p>
          {msg && <div className="af-note af-ok">{msg}</div>}
          {err && <div className="as-err as-err--box" style={{ margin: 0 }}><AfIcon n="alert" />{err}</div>}
          {items === null ? <div className="as-empty">Đang tải…</div> : items.length === 0 ? <div className="as-empty">Chưa có đối thủ nào.</div> : (
            <div className="af-cl">
              {items.map((c) => {
                const st = ST[c.status || "pending"] || ST.pending;
                return (
                  <div key={c.id} className="af-cl__r">
                    <div className="af-cl__n">{c.name || c.page_id}</div>
                    <div className="af-cl__a">
                      <button type="button" className="as-btn" disabled={!!c.scrape_now || c.status === "running"} onClick={() => void act(() => afApi.scrapeNow(c.id))}>
                        <AfIcon n="refresh" />{c.scrape_now ? "Đã xếp lịch" : "Cào ngay"}
                      </button>
                      <button type="button" className="as-ibtn" aria-label={`Gỡ ${c.name || c.page_id}`} onClick={() => void act(() => afApi.removeCompetitor(c.id))}><AfIcon n="trash" /></button>
                    </div>
                    <div className="af-cl__m">
                      <span className={st[1]}>{st[0]}</span>
                      <span>{c.n_ads_db} ad</span>
                      <span>Cào lần cuối {c.last_scraped ? fd(c.last_scraped) : "—"}</span>
                      {c.err && <span className="af-bad" title={c.err}>{c.err.slice(0, 60)}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
