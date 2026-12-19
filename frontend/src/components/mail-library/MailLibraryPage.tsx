import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconSearch, IconClose } from "../../canvas/icons";
import { DOW_VI, fmtDay, fmtShort, mlApi, mlMedia, modelLabel, occColor, occLabel, offerLabel, type MlCalendar, type MlCard, type MlDetail, type MlFacetItem, type MlFacets, type MlMeta, type MlQuery, type MlTemplate } from "./api";
import { MailLightbox } from "./Lightbox";
import { HandoraMails, Metrics, USED_BY, useDash, type Ch } from "./DashViews";
import "../design-library/design-library.css";
import "../ads-shared/ads-tokens.css";
import "./mail-library.css";

// Thư viện mail — mail đối thủ từ Milled. 3 tab: Thư viện | Lịch gửi | Khuôn. Trạng thái nằm trên hash #ml?... để chia sẻ link.

type View = "lib" | "cal" | "tpl" | "hd" | "dash";
interface St extends MlQuery { view: View; key: string | null; day?: string; ch?: Ch }
const FIELDS: (keyof MlQuery)[] = ["brand", "template", "occasion", "offer_type", "month", "has_model", "d0", "d1", "q"];
const PER = 48;

function readHash(): St {
  const raw = window.location.hash.startsWith("#ml") ? window.location.hash.slice(4).replace(/^\?/, "") : "";
  const p = new URLSearchParams(raw);
  const v = p.get("v");
  const s: St = { view: v === "cal" || v === "tpl" || v === "hd" || v === "dash" ? v : "lib", key: p.get("k"), day: p.get("day") || undefined, ch: (p.get("ch") as Ch) || undefined };
  for (const f of FIELDS) { const x = p.get(f); if (x) s[f] = x; }
  return s;
}
function writeHash(s: St, push: boolean) {
  const p = new URLSearchParams();
  if (s.view !== "lib") p.set("v", s.view);
  for (const f of FIELDS) if (s[f]) p.set(f, String(s[f]));
  if (s.day) p.set("day", s.day);
  if (s.ch) p.set("ch", s.ch);
  if (s.key) p.set("k", s.key);
  const t = p.toString();
  const url = t ? `#ml?${t}` : "#ml";
  if (url === window.location.hash) return;
  if (push) window.history.pushState(null, "", url); else window.history.replaceState(null, "", url);
}

const tplName = (c: { template: string | null; template_vi: string | null }) => c.template_vi || c.template || "";

function Thumb({ c }: { c: MlCard }) {
  const src = c.thumb || c.shot;
  return src ? <img src={mlMedia(src)} alt="" loading="lazy" decoding="async" /> : <span className="dl-noimg">Chưa có ảnh</span>;
}

function MailTile({ c, onOpen }: { c: MlCard; onOpen(k: string): void }) {
  return (
    <button type="button" className="ml-tile" onClick={() => onOpen(c.key)}>
      <span className="ml-tile__img"><Thumb c={c} /></span>
      <span className="ml-tile__b">
        <span className="ml-tile__d">{fmtDay(c.sent_date, c.dow)}</span>
        <span className="ml-tile__t">{c.subject || "(không tiêu đề)"}</span>
        <span className="ml-tile__c">
          {c.template && <span className="ml-chip">{tplName(c)}</span>}
          {c.occasion && <span className="ml-chip ml-chip--o" style={{ ["--oc" as string]: occColor(c.occasion) }}>{occLabel(c.occasion)}</span>}
        </span>
      </span>
    </button>
  );
}

function FacetGroup({ title, items, on, onPick, label }: { title: string; items: MlFacetItem[] | undefined; on?: string; onPick(k: string): void; label(x: MlFacetItem): string }) {
  const [more, setMore] = useState(false);
  if (!items || items.length === 0) return null;
  const shown = more ? items : items.slice(0, 8);
  return (
    <div className="dl-fg">
      <div className="dl-fg__h"><span>{title}</span></div>
      {shown.map((x) => {
        const k = x.key === "" ? "_none" : x.key;
        return (
          <button key={k} type="button" className={`dl-opt${on === k ? " on" : ""}`} onClick={() => onPick(k)}>
            <span className="dl-opt__box" />
            <span className="dl-opt__lb">{label(x)}</span>
            <span className="dl-opt__n">{x.n}</span>
          </button>
        );
      })}
      {items.length > 8 && <button type="button" className="dl-more" onClick={() => setMore(!more)}>{more ? "Thu gọn" : `+ ${items.length - 8} nữa`}</button>}
    </div>
  );
}

export function MailLibraryPage() {
  useDash();
  const [st, setSt] = useState<St>(() => readHash());
  const [meta, setMeta] = useState<MlMeta | null>(null);
  const [facets, setFacets] = useState<MlFacets | null>(null);
  const [list, setList] = useState<{ total: number; items: MlCard[] } | null>(null);
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<MlDetail | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [qDraft, setQDraft] = useState(st.q || "");
  const [error, setError] = useState<string | null>(null);
  const col2 = useRef<HTMLElement>(null);

  const update = useCallback((patch: Partial<St>, push = true) => {
    setSt((cur) => { const n = { ...cur, ...patch }; writeHash(n, push); return n; });
    setPage(1);
  }, []);

  useEffect(() => {
    const on = () => { if (window.location.hash.startsWith("#ml")) { const s = readHash(); setSt(s); setQDraft(s.q || ""); } };
    window.addEventListener("popstate", on);
    window.addEventListener("hashchange", on);
    return () => { window.removeEventListener("popstate", on); window.removeEventListener("hashchange", on); };
  }, []);

  useEffect(() => { mlApi.meta().then(setMeta).catch((e) => setError(String(e?.message || e))); }, []);

  const qkey = JSON.stringify(FIELDS.map((f) => st[f]));
  useEffect(() => {
    if (st.view !== "lib") return;
    const q: MlQuery = {}; for (const f of FIELDS) if (st[f]) q[f] = st[f];
    mlApi.facets(q).then(setFacets).catch(() => setFacets(null));
    mlApi.mails(q, 1, PER).then((r) => setList({ total: r.total, items: r.items })).catch((e) => setError(String(e?.message || e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qkey, st.view]);

  const loadMore = () => {
    const q: MlQuery = {}; for (const f of FIELDS) if (st[f]) q[f] = st[f];
    const n = page + 1;
    mlApi.mails(q, n, PER).then((r) => { setList((cur) => (cur ? { total: r.total, items: [...cur.items, ...r.items] } : r)); setPage(n); });
  };

  useEffect(() => {
    if (!st.key) { setDetail(null); return; }
    setDetail(null);
    mlApi.mail(st.key).then(setDetail).catch(() => setDetail(null));
  }, [st.key]);

  const toggle = (f: keyof MlQuery, v: string) => { update({ [f]: st[f] === v ? undefined : v, key: null } as Partial<St>); col2.current?.scrollTo({ top: 0 }); setDrawer(false); };
  const brands = meta?.brands || [];
  const brandName = (s: string) => brands.find((b) => b.slug === s)?.name || s;
  const active = (["brand", "template", "occasion", "offer_type", "month", "has_model"] as const).filter((f) => st[f]);
  const hasDate = !!(st.d0 || st.d1);
  const nActive = active.length + (hasDate ? 1 : 0);
  const chipText = (f: string, v: string) => {
    if (v === "_none") return "Chưa gắn";
    if (f === "brand") return brandName(v);
    if (f === "template") return facets?.template.find((x) => x.key === v)?.name || v;
    if (f === "occasion") return occLabel(v);
    if (f === "offer_type") return offerLabel(v);
    if (f === "has_model") return modelLabel(v);
    return v;
  };
  const clearAll = () => update({ brand: undefined, template: undefined, occasion: undefined, offer_type: undefined, month: undefined, has_model: undefined, d0: undefined, d1: undefined, q: undefined, key: null });
  const openMail = useCallback((k: string) => update({ key: k }), [update]);
  const closeMail = useCallback(() => update({ key: null }, false), [update]);
  const filterFromLb = (f: "template" | "occasion" | "offer_type", v: string) => update({ view: "lib", key: null, [f]: v });

  const sub = meta?.missing
    ? "Chưa có dữ liệu"
    : meta
      ? `${meta.total.toLocaleString("vi")} mail · ${brands.map((b) => b.name).join(", ")} · ${meta.d0 || "?"} → ${meta.d1 || "?"}`
      : "Đang tải…";

  return (
    <div className="page dl-page al-page ml-page" data-v={st.view}>
      <header className="dl-top">
        <button type="button" className="dl-btn dl-btn--filters ml-hide" data-hide={st.view !== "lib" ? "1" : undefined} onClick={() => setDrawer(true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M7 12h10M10 18h4" /></svg>
          Bộ lọc {nActive > 0 && <b>{nActive}</b>}
        </button>
        <div className="dl-top__text">
          <h1 className="page__title dl-top__title">Thư viện mail</h1>
          <p className="page__subtitle dl-top__sub">{sub}</p>
        </div>
        <div className="ml-vt" role="tablist">
          <button type="button" className={st.view === "lib" ? "on" : ""} onClick={() => update({ view: "lib", key: null, day: undefined })}>Thư viện</button>
          <button type="button" className={st.view === "cal" ? "on" : ""} onClick={() => update({ view: "cal", key: null })}>Lịch gửi</button>
          <button type="button" className={st.view === "tpl" ? "on" : ""} onClick={() => update({ view: "tpl", key: null })}>Khuôn</button>
          <button type="button" className={st.view === "hd" ? "on" : ""} onClick={() => update({ view: "hd", key: null })}>Mail Handora</button>
          <button type="button" className={st.view === "dash" ? "on" : ""} onClick={() => update({ view: "dash", key: null })}>Số liệu</button>
        </div>
      </header>

      {error && <p className="page__empty dl-error">✗ {error}</p>}
      {meta?.missing && <p className="page__empty">{meta.note || "Chưa có dữ liệu Thư viện mail trên server."}</p>}

      {st.view === "hd" ? (
        <HandoraMails onRef={(k) => update({ view: "lib", key: k })} />
      ) : st.view === "dash" ? (
        <Metrics ch={st.ch || "flow"} onCh={(c) => update({ ch: c })} />
      ) : st.view === "cal" ? (
        <CalendarView brands={brands} brand={st.brand} onBrand={(b) => update({ brand: b })} day={st.day} onDay={(d) => update({ day: d })} onOpen={openMail} />
      ) : st.view === "tpl" ? (
        <TemplatesView brands={brands} brand={st.brand} onBrand={(b) => update({ brand: b })} onPick={(t) => update({ view: "lib", template: t, key: null })} onOpen={openMail} />
      ) : (
        <>
          {drawer && <div className="dl-scrim" onClick={() => setDrawer(false)} />}
          <div className="dl-grid ml-grid">
            <section className={`dl-col dl-col--f${drawer ? " open" : ""}`} aria-label="Bộ lọc">
              <form className="dl-search" onSubmit={(e) => { e.preventDefault(); update({ q: qDraft || undefined, key: null }); setDrawer(false); }}>
                <IconSearch size={14} />
                <input value={qDraft} onChange={(e) => setQDraft(e.target.value)} placeholder="Tiêu đề, preheader…" aria-label="Tìm mail" />
                {qDraft && <button type="button" aria-label="Xoá" onClick={() => { setQDraft(""); update({ q: undefined, key: null }); }}><IconClose size={12} /></button>}
              </form>
              {(nActive > 0 || st.q) && (
                <div className="dl-active">
                  {active.map((f) => (
                    <span key={f} className="dl-chip">{chipText(f, String(st[f]))}
                      <button type="button" aria-label="Bỏ lọc" onClick={() => update({ [f]: undefined, key: null } as Partial<St>)}><IconClose size={10} /></button>
                    </span>
                  ))}
                  {hasDate && <span className="dl-chip">{st.d0 || "…"} → {st.d1 || "…"}<button type="button" aria-label="Bỏ lọc ngày" onClick={() => update({ d0: undefined, d1: undefined, key: null })}><IconClose size={10} /></button></span>}
                  <button type="button" className="dl-clear" onClick={clearAll}>Xoá hết</button>
                </div>
              )}
              {brands.length > 1 && <FacetGroup title="Thương hiệu" items={facets?.brand} on={st.brand} onPick={(k) => toggle("brand", k)} label={(x) => brandName(x.key)} />}
              <FacetGroup title="Khuôn" items={facets?.template} on={st.template} onPick={(k) => toggle("template", k)} label={(x) => x.key === "" ? "Chưa gắn khuôn" : x.name || x.key} />
              <FacetGroup title="Dịp" items={facets?.occasion} on={st.occasion} onPick={(k) => toggle("occasion", k)} label={(x) => occLabel(x.key)} />
              <FacetGroup title="Loại ưu đãi" items={facets?.offer_type} on={st.offer_type} onPick={(k) => toggle("offer_type", k)} label={(x) => offerLabel(x.key)} />
              <FacetGroup title="Có người mẫu" items={facets?.has_model} on={st.has_model} onPick={(k) => toggle("has_model", k)} label={(x) => modelLabel(x.key)} />
              <FacetGroup title="Tháng" items={facets?.month} on={st.month} onPick={(k) => toggle("month", k)} label={(x) => x.key} />
              <div className="dl-fg">
                <div className="dl-fg__h"><span>Khoảng ngày gửi</span></div>
                <div className="ml-dates">
                  <input type="date" value={st.d0 || ""} min={meta?.d0 || undefined} max={meta?.d1 || undefined} aria-label="Từ ngày" onChange={(e) => update({ d0: e.target.value || undefined, key: null })} />
                  <span>→</span>
                  <input type="date" value={st.d1 || ""} min={meta?.d0 || undefined} max={meta?.d1 || undefined} aria-label="Đến ngày" onChange={(e) => update({ d1: e.target.value || undefined, key: null })} />
                </div>
              </div>
              <button type="button" className="dl-btn ml-done" onClick={() => setDrawer(false)}>Xem {list?.total ?? 0} mail</button>
            </section>

            <section className="dl-col ml-col2" ref={col2} aria-label="Danh sách mail">
              <div className="dl-sec-h">
                <h3>{list ? `${list.total.toLocaleString("vi")} mail` : "Đang tải…"}</h3>
              </div>
              {list && list.items.length === 0 && <p className="page__empty">{meta?.missing ? "Chưa có dữ liệu." : "Không có mail khớp bộ lọc."}</p>}
              <div className="ml-grid-tiles">
                {list?.items.map((c) => <MailTile key={c.key} c={c} onOpen={openMail} />)}
              </div>
              {list && list.items.length < list.total && <button type="button" className="dl-btn ml-more" onClick={loadMore}>Xem thêm ({list.total - list.items.length})</button>}
            </section>
          </div>
        </>
      )}
      {st.key && <MailLightbox d={detail} onClose={closeMail} onFilter={filterFromLb} usedBy={USED_BY[st.key] || null} />}
    </div>
  );
}

function BrandSelect({ brands, brand, onBrand }: { brands: MlMeta["brands"]; brand?: string; onBrand(b?: string): void }) {
  if (brands.length < 2) return null;
  return (
    <select className="dl-sort" value={brand || ""} onChange={(e) => onBrand(e.target.value || undefined)} aria-label="Thương hiệu">
      <option value="">Tất cả thương hiệu</option>
      {brands.map((b) => <option key={b.slug} value={b.slug}>{b.name}</option>)}
    </select>
  );
}

function Bars({ items, label, maxN, minW = 26 }: { items: { k: string; n: number; title?: string }[]; label(k: string): string; maxN: number; minW?: number }) {
  return (
    <div className="ml-bars" style={{ ["--cols" as string]: items.length, ["--minw" as string]: `${minW}px` }}>
      {items.map((x) => (
        <div key={x.k} className="ml-bar" title={x.title || `${label(x.k)}: ${x.n} mail`}>
          <b>{x.n || ""}</b>
          <i style={{ height: `${Math.max(x.n ? 4 : 0, (x.n / Math.max(maxN, 1)) * 100)}%` }} />
          <span>{label(x.k)}</span>
        </div>
      ))}
    </div>
  );
}

const MONTHS = ["Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4", "Tháng 5", "Tháng 6", "Tháng 7", "Tháng 8", "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12"];

function CalendarView({ brands, brand, onBrand, day, onDay, onOpen }: { brands: MlMeta["brands"]; brand?: string; onBrand(b?: string): void; day?: string; onDay(d?: string): void; onOpen(k: string): void }) {
  const [cal, setCal] = useState<MlCalendar | null>(null);
  const [ym, setYm] = useState<string | null>(null);
  const [dayList, setDayList] = useState<MlCard[] | null>(null);
  useEffect(() => { setCal(null); mlApi.calendar(brand).then((c) => { setCal(c); }).catch(() => setCal({ missing: true, days: [], weeks: [], hours: [], dows: [] })); }, [brand]);
  const byDay = useMemo(() => new Map((cal?.days || []).map((d) => [d.date, d])), [cal]);
  useEffect(() => {
    if (!cal || ym) return;
    const last = cal.days[cal.days.length - 1];
    if (last) setYm(last.date.slice(0, 7));
  }, [cal, ym]);
  useEffect(() => {
    if (!day) { setDayList(null); return; }
    mlApi.mails({ brand, d0: day, d1: day }, 1, 100).then((r) => setDayList(r.items)).catch(() => setDayList([]));
  }, [day, brand]);
  if (!cal) return <div className="ml-view"><p className="page__empty">Đang tải…</p></div>;
  if (cal.days.length === 0) return <div className="ml-view"><p className="page__empty">Chưa có dữ liệu lịch gửi.</p></div>;
  const [y, m] = (ym || cal.days[cal.days.length - 1].date.slice(0, 7)).split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const nDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: nDays }, (_, i) => `${y}-${String(m).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`)];
  while (cells.length % 7) cells.push(null);
  const maxDay = Math.max(1, ...cal.days.map((d) => d.n));
  const shift = (n: number) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); setYm(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`); onDay(undefined); };
  const minYm = cal.days[0].date.slice(0, 7), maxYm = cal.days[cal.days.length - 1].date.slice(0, 7);
  const cur = `${y}-${String(m).padStart(2, "0")}`;
  const monthTotal = cal.days.filter((d) => d.date.startsWith(cur)).reduce((a, d) => a + d.n, 0);
  const occs = new Map<string, number>();
  cal.days.filter((d) => d.date.startsWith(cur)).forEach((d) => d.occasions.forEach((o) => occs.set(o.key, (occs.get(o.key) || 0) + o.n)));
  const hours = Array.from({ length: 24 }, (_, h) => ({ k: String(h), n: cal.hours.find((x) => x.h === h)?.n || 0 }));
  const weeks = cal.weeks.map((w) => ({ k: w.wk, n: w.n, title: `Tuần ${fmtShort(w.wk)}: ${w.n} mail` }));
  return (
    <div className="ml-view">
      <div className="ml-calh">
        <button type="button" className="dl-btn" onClick={() => shift(-1)} disabled={cur <= minYm} aria-label="Tháng trước">‹</button>
        <h2 className="ml-calh__t">{MONTHS[m - 1]} {y}</h2>
        <button type="button" className="dl-btn" onClick={() => shift(1)} disabled={cur >= maxYm} aria-label="Tháng sau">›</button>
        <span className="ml-calh__s">{monthTotal} mail</span>
        <span className="dl-sp" />
        <BrandSelect brands={brands} brand={brand} onBrand={onBrand} />
      </div>
      <div className="ml-cal">
        {DOW_VI.map((d) => <div key={d} className="ml-cal__w">{d}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="ml-day ml-day--e" />;
          const x = byDay.get(d);
          const a = x ? 0.18 + 0.62 * (x.n / maxDay) : 0;
          return (
            <button key={d} type="button" disabled={!x} className={`ml-day${day === d ? " on" : ""}${x ? " has" : ""}`} style={x ? { background: `rgba(242, 85, 143, ${a.toFixed(2)})` } : undefined} onClick={() => onDay(day === d ? undefined : d)} aria-label={x ? `${d}: ${x.n} mail` : d}>
              <span className="ml-day__n">{Number(d.slice(8))}</span>
              {x && <b className="ml-day__c">{x.n}</b>}
              {x && <span className="ml-day__dots">{x.occasions.slice(0, 4).map((o) => <i key={o.key} style={{ background: occColor(o.key) }} title={occLabel(o.key)} />)}</span>}
            </button>
          );
        })}
      </div>
      {occs.size > 0 && <div className="ml-legend">{[...occs.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => <span key={k}><i style={{ background: occColor(k) }} />{occLabel(k)} · {n}</span>)}</div>}
      {day && (
        <div className="ml-daylist">
          <div className="dl-sec-h"><h3>{fmtDay(day)} · {dayList?.length ?? "…"} mail</h3></div>
          <div className="ml-grid-tiles">{dayList?.map((c) => <MailTile key={c.key} c={c} onOpen={onOpen} />)}</div>
        </div>
      )}
      <div className="ml-charts">
        <div className="ml-chart ml-chart--w">
          <div className="dl-sec-h"><h3>Mail theo tuần</h3><span className="dl-muted">tuần bắt đầu thứ Hai</span></div>
          <div className="ml-scroll"><Bars items={weeks} label={fmtShort} maxN={Math.max(1, ...weeks.map((w) => w.n))} minW={40} /></div>
        </div>
        <div className="ml-chart">
          <div className="dl-sec-h"><h3>Giờ gửi</h3><span className="dl-muted">giờ ET</span></div>
          <div className="ml-scroll"><Bars items={hours} label={(k) => k} maxN={Math.max(1, ...hours.map((h) => h.n))} minW={24} /></div>
        </div>
        <div className="ml-chart">
          <div className="dl-sec-h"><h3>Thứ trong tuần</h3></div>
          <div className="ml-scroll"><Bars items={DOW_VI.map((d, i) => ({ k: d, n: cal.dows.find((x) => x.d === i)?.n || 0 }))} label={(k) => k} maxN={Math.max(1, ...cal.dows.map((x) => x.n))} /></div>
        </div>
      </div>
    </div>
  );
}

function TemplatesView({ brands, brand, onBrand, onPick, onOpen }: { brands: MlMeta["brands"]; brand?: string; onBrand(b?: string): void; onPick(t: string): void; onOpen(k: string): void }) {
  const [t, setT] = useState<MlTemplate[] | null>(null);
  useEffect(() => { setT(null); mlApi.templates(brand).then((r) => setT(r.items)).catch(() => setT([])); }, [brand]);
  return (
    <div className="ml-view">
      <div className="ml-calh">
        <h2 className="ml-calh__t">Khuôn mail</h2>
        <span className="ml-calh__s">{t ? `${t.length} khuôn` : ""}</span>
        <span className="dl-sp" />
        <BrandSelect brands={brands} brand={brand} onBrand={onBrand} />
      </div>
      {!t && <p className="page__empty">Đang tải…</p>}
      {t && t.length === 0 && <p className="page__empty">Chưa có dữ liệu khuôn.</p>}
      {t?.map((x) => (
        <section key={x.key || "_none"} className="ml-tpl">
          <button type="button" className="ml-tpl__h" onClick={() => onPick(x.key || "_none")}>
            <span className="ml-tpl__n">{x.name}</span>
            <span className="ml-tpl__c">{x.n} mail{x.last ? ` · gần nhất ${fmtShort(x.last)}` : ""}</span>
            <span className="ml-tpl__go">Xem tất cả ›</span>
          </button>
          <div className="ml-tpl__ex">
            {x.examples.map((c) => (
              <button key={c.key} type="button" className="ml-ex" onClick={() => onOpen(c.key)} title={c.subject || ""}>
                <span className="ml-ex__img"><Thumb c={c} /></span>
                <span className="ml-ex__t">{fmtShort(c.sent_date)} · {c.subject}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
