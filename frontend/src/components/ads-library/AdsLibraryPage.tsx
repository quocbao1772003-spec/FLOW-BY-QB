import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconSearch, IconClose } from "../../canvas/icons";
import { alApi, alMedia, alThumb, type AlCard, type AlDetail, type AlFacets, type AlInsight, type AlMeta, type AlQuery, type AlSeason, type AlConcept, type AlDay, type AlLife, type AlTemplate, type AlTop } from "./api";
import { LABEL_VI, LABEL_TONE, BM_VI, KIND_VI, SEG_VI, money, roasFmt, reason, season, cond } from "./labels";
import { LifeChart } from "./LifeChart";
import { Lightbox } from "./Lightbox";
import { InsightRank } from "./InsightRank";
import { AudienceView } from "./AudienceView";
import { StructureView } from "./StructureView";
import { alApi2, type AlConceptRank } from "./api2";
import "../design-library/design-library.css";
import "../ads-shared/ads-tokens.css";
import "./ads-library.css";
import { CompetitorFeed } from "../ads-scale/CompetitorFeed";
import { ScaleJobs } from "../ads-scale/ScaleJobs";
import { SafeBoundary } from "../ads-scale/SafeBoundary";
import { ScaleWizard } from "../ads-scale/ScaleWizard";
import { ScaleButton } from "../ads-scale/ScaleButton";

// Thư viện Ads — 3 cột: Bộ lọc | Creative | Concept (theo mockup v2 Owner duyệt 02/12).
// Chỉ đọc /api/al/*. Trạng thái trên hash #al?... để chia sẻ link.

interface St extends AlQuery {
  view: "lib" | "ins" | "tpl" | "aud" | "cs" | "feed" | "scale";
  key: string | null;
  scale?: string | null; // Ads Scale: jobId đang mở wizard (#al?scale=<id>)
}

const FIELDS: (keyof AlQuery)[] = ["concept", "label", "clabel", "season", "kind", "bm", "q", "sort", "status", "d0", "d1"];

function readHash(): St {
  const h = window.location.hash.startsWith("#al?") ? window.location.hash.slice(4) : "";
  const p = new URLSearchParams(h);
  const tab = p.get("tab");
  const s: St = { view: (tab === "feed" || tab === "scale" ? tab : ["ins", "tpl", "aud", "cs"].includes(p.get("v") || "") ? p.get("v") : "lib") as St["view"], key: p.get("k"), scale: p.get("scale") };
  for (const f of FIELDS) {
    const v = p.get(f);
    if (v) s[f] = v;
  }
  return s;
}

function writeHash(s: St, push: boolean) {
  const p = new URLSearchParams();
  if (s.view === "feed" || s.view === "scale") p.set("tab", s.view);
  else if (s.view !== "lib") p.set("v", s.view);
  if (s.scale) p.set("scale", s.scale);
  for (const f of FIELDS) if (s[f]) p.set(f, String(s[f]));
  if (s.key) p.set("k", s.key);
  const url = `#al?${p.toString()}`;
  if (url === window.location.hash) return;
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

const SHORT: Record<string, string> = { nodata: "Thiếu data", not_enough: "Thiếu data", win_retarget: "Win KH cũ", win_conditional: "Win đ.kiện" };
const lab = (l: string | null | undefined) => (l ? LABEL_VI[l] || l : "—");
const tone = (l: string | null | undefined) => (l ? LABEL_TONE[l] || "mute" : "mute");

function Badge({ l }: { l: string | null | undefined }) {
  return (
    <span className={`al-badge al-b-${tone(l)}`}>
      <span className="al-dot" />
      {lab(l)}
    </span>
  );
}

function Thumb({ c, cls }: { c: { thumb: string | null; kind?: string }; cls?: string }) {
  return c.thumb ? <img className={cls} src={alThumb(c.thumb, 480)} alt="" loading="lazy" decoding="async" /> : <span className="dl-noimg">{c.kind ? KIND_VI[c.kind] || c.kind : "—"}</span>;
}

function addDays(d: string, n: number): string {
  return new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
}

function TemplatesView({ meta, onOpen }: { meta: AlMeta | null; onOpen(k: string): void }) {
  const [t, setT] = useState<{ items: AlTemplate[]; win_roas: number } | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    alApi.templates().then(setT).catch(() => setErr(true));
  }, []);
  if (err) return <div className="al-ins"><p className="page__empty">Không tải được template win.</p></div>;
  if (!t) return <div className="al-ins"><p className="page__empty">Đang tải…</p></div>;
  return (
    <div className="al-ins">
      <p className="al-s">{t.items.length} template thắng · ROAS ≥ {t.win_roas}{meta ? ` · hoà vốn ${meta.breakeven}` : ""} · xếp theo ROAS × log(chi). Bấm để xem chi tiết.</p>
      <div className="al-tpl">
        {t.items.map((c) => (
          <div key={c.key} className="al-tc">
            <button type="button" className="al-tc__open" onClick={() => onOpen(c.key)}>
              <span className="al-tc__img">
                <Thumb c={c} />
                <span className="al-r al-r--good">{roasFmt(c.roas)}</span>
              </span>
              <span className="al-tc__b">
                <b>{c.concept_name || "Chưa gắn concept"}</b>
                <span>Chi {money(c.spend)} · {c.purchases} đơn</span>
                <span>ROAS tuần đỉnh {roasFmt(c.peak_roas)}{c.fatigue_day != null ? ` · mỏi ~ngày ${c.fatigue_day}` : ""}</span>
                {c.scale_to.length > 0 && (
                  <span className="al-tc__s">Đề xuất scale: {c.scale_to[0].season_name} (mở {c.scale_to[0].window_open || "—"})</span>
                )}
              </span>
            </button>
            <div className="al-act"><ScaleButton size="sm" win src={{ key: c.key, name: c.concept_name, thumb: c.thumb ? alMedia(c.thumb) : null, roas: c.roas, spend: c.spend }} /></div>
          </div>
        ))}
        {t.items.length === 0 && <p className="page__empty">Chưa có template thắng.</p>}
      </div>
    </div>
  );
}

export function AdsLibraryPage() {
  const [st, setSt] = useState<St>(readHash);
  const [meta, setMeta] = useState<AlMeta | null>(null);
  const [facets, setFacets] = useState<AlFacets | null>(null);
  const [list, setList] = useState<{ total: number; items: AlCard[] } | null>(null);
  const [det, setDet] = useState<AlDetail | null>(null);
  const [concepts, setConcepts] = useState<AlConcept[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [mtab, setMtab] = useState<"ad" | "con">("ad");
  const [daily, setDaily] = useState<{ days: AlDay[]; lifecycle: AlLife[] } | null>(null);
  const [zoom, setZoom] = useState(false);
  useEffect(() => { if (st.scale) setZoom(false); }, [st.scale]);   // mở màn Scale/Clone thì đóng lightbox, không để lớp đè
  const [qDraft, setQDraft] = useState(st.q || "");
  const col2 = useRef<HTMLElement>(null);

  const update = useCallback((patch: Partial<St>, push = true) => {
    setSt((prev) => {
      const next = { ...prev, ...patch };
      writeHash(next, push);
      return next;
    });
  }, []);

  useEffect(() => {
    const onPop = () => {
      const s = readHash();
      setSt(s);
      setQDraft(s.q || "");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    alApi.meta().then(setMeta).catch((e) => setError(String(e?.message || e)));
    alApi.concepts().then((r) => setConcepts(r.items)).catch(() => setConcepts([]));
  }, []);

  const query = useMemo<AlQuery>(
    () => ({ concept: st.concept, label: st.label, clabel: st.clabel, season: st.season, kind: st.kind, bm: st.bm, q: st.q, sort: st.sort || "spend", status: st.status, d0: st.d0, d1: st.d1 }),
    [st.concept, st.label, st.clabel, st.season, st.kind, st.bm, st.q, st.sort, st.status, st.d0, st.d1],
  );

  useEffect(() => {
    let off = false;
    Promise.all([alApi.facets(query), alApi.creatives(query, 1, 150)])
      .then(([f, l]) => {
        if (off) return;
        setFacets(f);
        setList(l);
        setError(null);
      })
      .catch((e) => !off && setError(String(e?.message || e)));
    return () => {
      off = true;
    };
  }, [query]);

  useEffect(() => {
    if (!st.key) {
      setDet(null);
      setDaily(null);
      return;
    }
    let off = false;
    setDaily(null);
    alApi
      .creative(st.key)
      .then((d) => !off && setDet(d))
      .catch((e) => !off && setError(String(e?.message || e)));
    alApi.daily(st.key).then((r) => !off && setDaily(r)).catch(() => !off && setDaily({ days: [], lifecycle: [] }));
    return () => {
      off = true;
    };
  }, [st.key]);

  const toggle = (f: keyof AlQuery, v: string) => update({ [f]: st[f] === v ? undefined : v, key: null } as Partial<St>);
  const open = (key: string) => {
    update({ key });
    setMtab("ad");
    col2.current?.scrollTo({ top: 0 });
  };
  const active = (["label", "clabel", "concept", "season", "kind", "bm", "status"] as const).filter((f) => st[f]);
  const hasDate = !!(st.d0 || st.d1);
  const nActive = active.length + (hasDate ? 1 : 0);
  const conceptName = (id: string) => concepts?.find((c) => c.concept_id === id)?.name || facets?.concept.find((c) => c.key === id)?.name || id;
  const chipText = (f: string, v: string) =>
    f === "status" ? (v === "live" ? "Đang chạy" : "Đã tắt") : f === "label" || f === "clabel" ? lab(v) : f === "concept" ? conceptName(v) : f === "season" ? season(v) : f === "kind" ? KIND_VI[v] || v : BM_VI[v] || v;

  return (
    <div className="page dl-page al-page" data-v={st.view}>
      <header className="dl-top">
        <button type="button" className="dl-btn dl-btn--filters al-hide-ins" data-hide={st.view !== "lib" ? "1" : undefined} onClick={() => setDrawer(true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M3 6h18M7 12h10M10 18h4" />
          </svg>
          Bộ lọc {nActive > 0 && <b>{nActive}</b>}
        </button>
        <div className="dl-top__text">
          <h1 className="page__title dl-top__title">Thư viện Ads</h1>
          <p className="page__subtitle dl-top__sub">
            {meta
              ? `${meta.creatives.toLocaleString("vi")} creative · ${meta.ads.toLocaleString("vi")} ad · chi ${money(meta.spend)} · ROAS ${roasFmt(meta.roas)} · ${meta.d0 || "?"} → ${meta.d1 || "?"}`
              : "Đang tải…"}
          </p>
        </div>
        <div className="al-vt" role="tablist">
          <button type="button" className={st.view === "lib" ? "on" : ""} onClick={() => update({ view: "lib", key: null })}>Thư viện</button>
          <button type="button" className={st.view === "tpl" ? "on" : ""} onClick={() => update({ view: "tpl", key: null })}>Template win</button>
          <button type="button" className={st.view === "ins" ? "on" : ""} onClick={() => update({ view: "ins" })}>Insight</button>
          <button type="button" className={st.view === "aud" ? "on" : ""} onClick={() => update({ view: "aud", key: null })}>Chân dung khách hàng</button>
          <button type="button" className={st.view === "cs" ? "on" : ""} onClick={() => update({ view: "cs", key: null })}>Cấu trúc camp</button>
          <button type="button" className={st.view === "feed" ? "on" : ""} onClick={() => update({ view: "feed", key: null, scale: null })}>Feed đối thủ</button>
          <button type="button" className={st.view === "scale" ? "on" : ""} onClick={() => update({ view: "scale", key: null, scale: null })}>Scale</button>
        </div>
      </header>

      {error && <p className="page__empty dl-error">✗ {error === "503 Service Unavailable" ? "Chưa có dữ liệu Thư viện Ads trên server." : error}</p>}

      {st.scale && <SafeBoundary label="Màn job Scale" resetKey={st.scale} onClose={() => update({ scale: null })}><ScaleWizard key={st.scale} jobId={st.scale} onClose={() => update({ scale: null })} /></SafeBoundary>}
      {st.view === "feed" ? (
        <SafeBoundary label="Feed đối thủ"><CompetitorFeed /></SafeBoundary>
      ) : st.view === "scale" ? (
        <SafeBoundary label="Tab Scale"><ScaleJobs /></SafeBoundary>
      ) : st.view === "tpl" ? (
        <TemplatesView meta={meta} onOpen={(k) => update({ view: "lib", key: k })} />
      ) : st.view === "aud" ? (
        <AudienceView />
      ) : st.view === "cs" ? (
        <StructureView />
      ) : st.view === "ins" ? (
        <InsightView meta={meta} onCreative={(k) => { update({ view: "lib", key: k }); }} />
      ) : (
        <>
          <div className="dl-mtabs">
            <button type="button" className={mtab === "ad" ? "on" : ""} onClick={() => setMtab("ad")}>Creative</button>
            <button type="button" className={mtab === "con" ? "on" : ""} onClick={() => setMtab("con")}>{st.key ? "Cùng concept" : "Concept"}</button>
          </div>
          {drawer && <div className="dl-scrim" onClick={() => setDrawer(false)} />}
          <div className={`dl-grid al-grid al-grid--${mtab}`}>
            <section className={`dl-col dl-col--f${drawer ? " open" : ""}`} aria-label="Bộ lọc">
              <form
                className="dl-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  update({ q: qDraft || undefined, key: null });
                }}
              >
                <IconSearch size={14} />
                <input value={qDraft} onChange={(e) => setQDraft(e.target.value)} placeholder="Tên ad, câu copy…" aria-label="Tìm creative" />
                {qDraft && (
                  <button type="button" aria-label="Xoá" onClick={() => { setQDraft(""); update({ q: undefined, key: null }); }}>
                    <IconClose size={12} />
                  </button>
                )}
              </form>
              {nActive > 0 && (
                <div className="dl-active">
                  {active.map((f) => (
                    <span key={f} className="dl-chip">
                      {chipText(f, String(st[f]))}
                      <button type="button" aria-label="Bỏ lọc" onClick={() => update({ [f]: undefined, key: null } as Partial<St>)}>
                        <IconClose size={10} />
                      </button>
                    </span>
                  ))}
                  {hasDate && (
                    <span className="dl-chip">
                      {st.d0 || "…"} → {st.d1 || "…"}
                      <button type="button" aria-label="Bỏ lọc ngày" onClick={() => update({ d0: undefined, d1: undefined, key: null })}><IconClose size={10} /></button>
                    </span>
                  )}
                  <button type="button" className="dl-clear" onClick={() => update({ label: undefined, clabel: undefined, concept: undefined, season: undefined, kind: undefined, bm: undefined, status: undefined, d0: undefined, d1: undefined, key: null })}>
                    Xoá hết
                  </button>
                </div>
              )}
              <div className="dl-fg">
                <div className="dl-fg__h"><span>Nhãn creative</span></div>
                <div className="al-lbs">
                  {facets?.label.map((x) => (
                    <button key={x.key} type="button" className={`al-lbb${st.label === x.key ? " on" : ""}`} onClick={() => toggle("label", x.key)}>
                      <span className={`al-dot al-d-${tone(x.key)}`} />
                      <span>{SHORT[x.key] || lab(x.key)}</span>
                      <b>{x.n}</b>
                    </button>
                  ))}
                </div>
              </div>
              <div className="dl-fg">
                <div className="dl-fg__h"><span>Trạng thái</span></div>
                <div className="al-seg3">
                  {[{ k: undefined, lb: "Tất cả", n: facets?.status?.reduce((a, x) => a + x.n, 0) }, { k: "live", lb: "Đang chạy", n: facets?.status?.find((x) => x.key === "live")?.n }, { k: "off", lb: "Đã tắt", n: facets?.status?.find((x) => x.key === "off")?.n }].map((o) => (
                    <button key={o.lb} type="button" className={`al-lbb${st.status === o.k ? " on" : ""}`} onClick={() => update({ status: o.k, key: null })}>
                      <span>{o.lb}</span>{o.n != null && <b>{o.n}</b>}
                    </button>
                  ))}
                </div>
              </div>
              <div className="dl-fg">
                <div className="dl-fg__h"><span>Thời gian chạy</span></div>
                <div className="al-seg3">
                  {[{ lb: "30 ngày", n: 30 }, { lb: "90 ngày", n: 90 }, { lb: "Tất cả", n: 0 }].map((o) => {
                    const end = meta?.d1 || "";
                    const d0 = o.n && end ? addDays(end, -o.n) : undefined;
                    const on = o.n ? st.d0 === d0 && (st.d1 === end || !st.d1) && !!d0 : !hasDate;
                    return (
                      <button key={o.lb} type="button" className={`al-lbb${on ? " on" : ""}`} onClick={() => update({ d0, d1: o.n ? end || undefined : undefined, key: null })}>
                        <span>{o.lb}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="al-dates">
                  <input type="date" value={st.d0 || ""} min={meta?.d0 || undefined} max={meta?.d1 || undefined} aria-label="Từ ngày" onChange={(e) => update({ d0: e.target.value || undefined, key: null })} />
                  <span>→</span>
                  <input type="date" value={st.d1 || ""} min={meta?.d0 || undefined} max={meta?.d1 || undefined} aria-label="Đến ngày" onChange={(e) => update({ d1: e.target.value || undefined, key: null })} />
                </div>
              </div>
              <FacetGroup title="Nhãn concept" items={facets?.clabel.map((x) => ({ key: x.key, n: x.n, lb: lab(x.key) }))} on={st.clabel} onPick={(k) => toggle("clabel", k)} />
              <FacetGroup title="Concept" em={facets ? `${facets.concept.length} concept` : ""} items={facets?.concept.map((x) => ({ key: x.key, n: x.n, lb: x.name }))} on={st.concept} onPick={(k) => toggle("concept", k)} />
              <FacetGroup title="Mùa" items={facets?.season.map((x) => ({ key: x.key, n: x.n, lb: season(x.key) }))} on={st.season} onPick={(k) => toggle("season", k)} />
              <FacetGroup title="Định dạng" items={facets?.kind.map((x) => ({ key: x.key, n: x.n, lb: KIND_VI[x.key] || x.key }))} on={st.kind} onPick={(k) => toggle("kind", k)} />
              <FacetGroup title="Kiểu camp" items={facets?.bm.map((x) => ({ key: x.key, n: x.n, lb: BM_VI[x.key] || x.key }))} on={st.bm} onPick={(k) => toggle("bm", k)} />
              <button type="button" className="dl-btn al-f-done" onClick={() => setDrawer(false)}>Xem {list?.total ?? 0} creative</button>
            </section>

            <section className="dl-col al-col--2" ref={col2} aria-label="Creative">
              <div className="dl-sec-h">
                <h3>{list ? `${list.total.toLocaleString("vi")} creative` : "…"}</h3>
                <span className="dl-sp" />
                <select className="dl-sort" value={st.sort || "spend"} onChange={(e) => update({ sort: e.target.value === "spend" ? undefined : e.target.value, key: null })} aria-label="Sắp xếp">
                  <option value="spend">Chi nhiều nhất</option>
                  <option value="roas">ROAS ↓</option>
                  <option value="new">Mới chạy</option>
                </select>
              </div>
              {!st.key && (
                <div className="al-mason">
                  {list?.items.map((c) => (
                    <div key={c.key} className="al-gi">
                      <button type="button" className="al-gi__open" onClick={() => open(c.key)} title={c.concept_name || c.key}>
                        <span className="al-gi__img">
                          <Thumb c={c} />
                          <span className={`al-r al-r--${tone(c.label)}`}>{roasFmt(c.roas)}</span>
                        </span>
                        <span className="al-gi__m">
                          <Badge l={c.label} />
                          <span>{money(c.spend)}</span>
                        </span>
                      </button>
                      {(c.live ?? (c.last_date && meta?.d1 && c.last_date >= addDays(meta.d1, -2))) && <span className="al-live">Đang chạy</span>}
                      <div className="al-act"><ScaleButton size="sm" src={{ key: c.key, name: c.concept_name, thumb: c.thumb ? alMedia(c.thumb) : null, roas: c.roas, spend: c.spend }} /></div>
                    </div>
                  ))}
                  {list && list.items.length === 0 && <p className="page__empty">Không có creative khớp — bỏ bớt bộ lọc.</p>}
                </div>
              )}
              {st.key && (
                <>
                  <button type="button" className="dl-btn al-back" onClick={() => update({ key: null })}>← Về lưới</button>
                  {det ? <CreativeCard d={det} meta={meta} onFilter={toggle} onZoom={() => setZoom(true)} daily={daily} /> : <p className="page__empty">Đang tải…</p>}
                </>
              )}
            </section>

            {zoom && det && <Lightbox d={det} onClose={() => setZoom(false)} />}
            <section className="dl-col al-col--3" aria-label="Concept">
              <ConceptColumn d={st.key ? det : null} hasKey={!!st.key} concepts={concepts} onOpen={open} onConcept={(id) => update({ concept: id, key: null })} />
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function FacetGroup({ title, em, items, on, onPick }: { title: string; em?: string; items?: { key: string; n: number; lb: string }[]; on?: string; onPick(k: string): void }) {
  const [more, setMore] = useState(false);
  if (!items?.length) return null;
  const shown = more ? items : items.slice(0, 8);
  return (
    <div className="dl-fg">
      <div className="dl-fg__h">
        <span>{title}</span>
        {em && <em>{em}</em>}
      </div>
      {shown.map((x) => (
        <button key={x.key} type="button" className={`dl-opt${on === x.key ? " on" : ""}`} onClick={() => onPick(x.key)}>
          <span className="dl-opt__box" />
          <span className="dl-opt__lb">{x.lb}</span>
          <span className="dl-opt__n">{x.n}</span>
        </button>
      ))}
      {items.length > 8 && (
        <button type="button" className="dl-more" onClick={() => setMore(!more)}>
          {more ? "Thu gọn" : `+ ${items.length - 8} nữa`}
        </button>
      )}
    </div>
  );
}

function CreativeCard({ d, meta, onFilter, onZoom, daily }: { d: AlDetail; meta: AlMeta | null; onFilter(f: keyof AlQuery, v: string): void; onZoom(): void; daily: { days: AlDay[]; lifecycle: AlLife[] } | null }) {
  const segs = d.segments || {};
  const tot = Math.max(Object.values(segs).reduce((a, s) => a + (s.spend || 0), 0), 1);
  const warm = (segs.engaged?.spend || 0) + (segs.existing?.spend || 0);
  const cpa = d.purchases ? d.spend / d.purchases : null;
  const segColor: Record<string, string> = { prospecting: "var(--accent-1)", engaged: "var(--accent-0)", existing: "var(--warn)" };
  const tagRows = Object.entries(d.tags || {}).filter(([, v]) => v != null && v !== "");
  return (
    <article className="dl-card">
      <div className="al-ac">
        <button type="button" className="al-ac__img" onClick={onZoom} aria-label="Xem to">
          <Thumb c={d} />
          <span className="al-kind">{KIND_VI[d.kind] || d.kind}</span>
          <span className="al-zoomh">{d.kind === "video" ? "▶ Phát" : "Xem to"}</span>
        </button>
        <div className="al-ac__info">
          <div className="dl-cd__meta">
            <Badge l={d.label} />
            <span className="dl-sku">{d.key.length > 18 ? d.key.slice(0, 18) + "…" : d.key}</span>
            <span className="dl-pill">{d.live ? "Đang chạy" : "Đã dừng"}</span>
          </div>
          <h2 className="al-ac__name">{d.concept_name || d.copy?.name || "Chưa gắn concept"}</h2>
          <div className="al-ac__sub">
            {season(d.season)} · {d.first_date || "—"} → {d.last_date || "—"} · {d.n_tests} ad set
          </div>
          <ScaleButton src={{ key: d.key, name: d.concept_name || d.copy?.name, thumb: d.thumb ? alMedia(d.thumb) : null, roas: d.roas, spend: d.spend }} win={d.label === "win" || d.label === "win_retarget"} />
          {d.copy?.link && (
            <a className="dl-shop" href={d.copy.link} target="_blank" rel="noreferrer">
              Trang đích ↗
            </a>
          )}
        </div>
      </div>
      <div className="al-kpiw">
        <div className="al-kpis6">
          <div className="dl-kpi"><span className="dl-kpi__l">Chi</span><span className="dl-kpi__v">{money(d.spend)}</span><span className="dl-kpi__s">{d.n_tests} ad set</span></div>
          <div className="dl-kpi"><span className="dl-kpi__l">ROAS Meta</span><span className={`dl-kpi__v${d.roas != null && meta ? (d.roas >= meta.win_roas ? " al-g" : d.roas < meta.breakeven ? " al-rd" : "") : ""}`}>{roasFmt(d.roas)}</span><span className="dl-kpi__s">hoà vốn {meta?.breakeven ?? "—"}</span></div>
          <div className="dl-kpi"><span className="dl-kpi__l">CPA</span><span className="dl-kpi__v">{cpa ? "$" + cpa.toFixed(0) : "—"}</span><span className="dl-kpi__s">{d.purchases} đơn · ngưỡng {meta ? "$" + Math.round(meta.cpa_be) : "—"}</span></div>
          <div className="dl-kpi"><span className="dl-kpi__l">Kích thước</span><span className="dl-kpi__v al-sm">{d.width && d.height ? `${d.width}×${d.height}` : "—"}</span><span className="dl-kpi__s">{KIND_VI[d.kind] || d.kind}</span></div>
        </div>
      </div>
      {warm > tot * 0.4 && (
        <div className="al-warn">Hơn 40% chi tiêu rơi vào khách đã tương tác / khách cũ. Nếu win thì là <b>win retarget</b>, không tính win scale.</div>
      )}
      {Object.keys(segs).length > 0 && (
        <div className="dl-blk">
          <div className="dl-blk__h">Chi tiêu theo nhóm khách <em>ROAS từng nhóm</em></div>
          <div className="al-segbar">
            {["prospecting", "engaged", "existing"].map((k) => (segs[k] ? <i key={k} style={{ width: `${(segs[k].spend / tot) * 100}%`, background: segColor[k] }} /> : null))}
          </div>
          <div className="al-segl">
            {["prospecting", "engaged", "existing"].map((k) => (
              <div key={k}>
                <span className="al-dot" style={{ background: segColor[k] }} /> {SEG_VI[k]}
                <b>{segs[k] ? `${money(segs[k].spend)} · ${roasFmt(segs[k].roas)}` : "—"}</b>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="dl-blk">
        <div className="dl-blk__h">Hiệu quả theo vòng đời <em>lần test chi nhiều nhất</em></div>
        {daily ? <LifeChart days={daily.days} life={daily.lifecycle} meta={meta} /> : <p className="page__empty">Đang tải biểu đồ…</p>}
      </div>
      <div className="dl-blk">
        <div className="dl-blk__h">Lịch sử các lần test <em>{d.tests.length} ad set</em></div>
        <div className="al-tblw">
          <table className="al-tbl">
            <thead>
              <tr><th>Ad set</th><th>Chi</th><th>Đơn</th><th>ROAS</th><th>CTR</th><th>Kết quả</th></tr>
            </thead>
            <tbody>
              {d.tests.map((t) => (
                <tr key={t.adset_id} title={[t.pair_note, t.timing, t.funnel_break].filter(Boolean).join(" · ")}>
                  <td className="al-nm">
                    {t.adset || t.adset_id}
                    <small>{t.camp || ""} · {t.bm ? BM_VI[t.bm] || t.bm : ""} · {t.start_date || ""}</small>
                    {t.reason_codes && t.reason_codes.length > 0 && <small className="al-rs">{t.reason_codes.map(reason).join(" · ")}</small>}
                  </td>
                  <td>{money(t.spend)}</td>
                  <td>{t.purchases}</td>
                  <td>{roasFmt(t.roas)}</td>
                  <td>{t.link_ctr != null ? t.link_ctr.toFixed(2) + "%" : "—"}</td>
                  <td><Badge l={t.result} /></td>
                </tr>
              ))}
              {d.tests.length === 0 && (
                <tr><td colSpan={6}>Chưa có</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {d.copy && (d.copy.headline || d.copy.body) && (
        <div className="dl-blk">
          <div className="dl-blk__h">Copy</div>
          <div className="al-copy">
            {d.copy.headline && <b>{d.copy.headline}</b>}
            {d.copy.body}
            {d.copy.link && <a href={d.copy.link} target="_blank" rel="noreferrer">{d.copy.link}</a>}
          </div>
        </div>
      )}
      <div className="dl-blk">
        <div className="dl-blk__h">Tag <em>bấm để lọc</em></div>
        <div className="dl-tg">
          {d.concept_id && (
            <div className="dl-tg__row"><span className="dl-tg__l">Concept</span><span className="dl-tg__v"><button type="button" className="dl-lk hot" onClick={() => onFilter("concept", d.concept_id!)}>{d.concept_name}</button></span></div>
          )}
          {d.season && (
            <div className="dl-tg__row"><span className="dl-tg__l">Mùa</span><span className="dl-tg__v"><button type="button" className="dl-lk" onClick={() => onFilter("season", d.season!)}>{season(d.season)}</button></span></div>
          )}
          {tagRows.map(([k, v]) => (
            <div key={k} className="dl-tg__row"><span className="dl-tg__l">{k}</span><span className="dl-tg__v"><span className="dl-pill">{String(v)}</span></span></div>
          ))}
        </div>
      </div>
    </article>
  );
}

function ConceptColumn({ d, hasKey, concepts, onOpen, onConcept }: { d: AlDetail | null; hasKey: boolean; concepts: AlConcept[] | null; onOpen(k: string): void; onConcept(id: string): void }) {
  const c = d?.concept;
  const cc = d?.concept_conditions;
  return (
    <>
      {c ? (
        <>
          <h3 className="dl-c3h">{c.name}</h3>
          <p className="dl-c3s">
            {c.description ? c.description + ". " : ""}
            {c.n_tests_enough} lần test đủ data, {c.n_wins} win{c.seasons?.length ? ` · mùa đã chạy: ${c.seasons.map(season).join(", ")}` : ""}
          </p>
          <div className="al-weights">
            <Badge l={c.label} />
            <span>ROAS gộp {roasFmt(c.roas)}</span>
            <span>Chi {money(c.spend)}</span>
          </div>
          {cc && (cc.fix_hint || cc.top_loss_codes?.length || cc.conditions) && (
            <div className="al-cond">
              {cc.conditions &&
                Object.entries(cc.conditions)
                  .filter(([, v]) => typeof v === "object" && v)
                  .map(([k, v]) => (
                    <div key={k}>
                      <span>{cond(k)}</span>
                      <b>{Object.entries(v as Record<string, string>).map(([a, b]) => `${k === "mua_creative" ? season(a) : cond(a)}: ${b}`).join(" · ")}</b>
                    </div>
                  ))}
              {cc.top_loss_codes && cc.top_loss_codes.length > 0 && (
                <div><span>Hay thua vì</span><b>{cc.top_loss_codes.map(([r, n]) => `${reason(r)} (${n})`).join(" · ")}</b></div>
              )}
              {cc.fix_hint && <p>{cc.fix_hint}</p>}
            </div>
          )}
          {d && d.same_concept.length > 0 && (
            <div className="dl-grid-tiles al-tiles">
              {d.same_concept.slice(0, 8).map((x) => (
                <button key={x.key} type="button" className="dl-tile" onClick={() => onOpen(x.key)}>
                  <span className="dl-tile__img al-tile__img">
                    <Thumb c={x} />
                    <span className={`dl-score${tone(x.label) === "good" ? " hi" : ""}`}>ROAS {roasFmt(x.roas)}</span>
                  </span>
                  <span className="dl-tile__b">
                    <span className="dl-tile__t">{lab(x.label)} · {season(x.season)}</span>
                    <span className="dl-tile__m">{money(x.spend)} · {x.purchases} đơn</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        hasKey ? <p className="page__empty">{d ? "Creative này chưa gắn concept." : "Đang tải…"}</p> : null
      )}
      {d && d.next_seasons.length > 0 && (
        <>
          <div className="dl-sec-h al-mt"><h3>Mùa sắp tới</h3></div>
          {d.next_seasons.map((s) => (
            <div key={s.season_key + s.kind} className="al-ns">
              <Badge l={s.kind} />
              <span><b>{s.season_name}</b> · mở {s.window_open || "—"} · {s.n_wins}/{s.n_tests} win</span>
            </div>
          ))}
        </>
      )}
      <TopWin onOpen={onOpen} />
      {concepts && concepts.length > 0 && (
        <>
          <ConceptRankSide concepts={concepts} current={c?.concept_id} onConcept={onConcept} />
        </>
      )}
    </>
  );
}

function InsightView({ meta, onCreative }: { meta: AlMeta | null; onCreative(k: string): void }) {
  const [ins, setIns] = useState<AlInsight | null>(null);
  const [seasons, setSeasons] = useState<AlSeason[] | null>(null);
  useEffect(() => {
    alApi.insight().then(setIns).catch(() => setIns(null));
    alApi.seasons().then((r) => setSeasons(r.items)).catch(() => setSeasons([]));
  }, []);
  if (!ins) return <div className="al-ins"><p className="page__empty">Đang tải…</p></div>;
  const wins = ins.reasons.win, loss = ins.reasons.loss;
  const mxr = Math.max(...wins.map((x) => x.n), ...loss.map((x) => x.n), 1);
  const m = meta || ins.meta;
  return (
    <div className="al-ins">
      <div className="al-ik">
        <div className="dl-kpi"><span className="dl-kpi__l">Chi toàn tài khoản</span><span className="dl-kpi__v">{money(m.spend)}</span><span className="dl-kpi__s">{m.creatives.toLocaleString("vi")} creative · {m.ads.toLocaleString("vi")} ad</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">ROAS Meta gộp</span><span className="dl-kpi__v">{roasFmt(m.roas)}</span><span className="dl-kpi__s">≈ {m.roas ? (m.roas / (m.k_meta || 0.75)).toFixed(2) : "—"} theo Shopify (K {m.k_meta || 0.75})</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Concept win</span><span className="dl-kpi__v al-g">{ins.concepts.filter((c) => tone(c.label) === "good").length}</span><span className="dl-kpi__s">trên {ins.concepts.length} concept</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Ngừng / cấm test lại</span><span className="dl-kpi__v al-rd">{ins.concepts.filter((c) => tone(c.label) === "bad").length}</span><span className="dl-kpi__s">hoà vốn ROAS {m.breakeven}</span></div>
      </div>
      <div className="al-ig">
        <InsightRank />
        <div className="al-ib al-ib--4">
          <h4>Lý do thắng / thua</h4>
          <p className="al-s">Số lần test gắn mã lý do</p>
          {wins.map((r) => (
            <div key={"w" + r.code} className="al-fac"><span>{reason(r.code)}</span><span className="al-bar al-bar--g"><i style={{ width: `${(r.n / mxr) * 100}%` }} /></span><b>{r.n}</b></div>
          ))}
          {loss.map((r) => (
            <div key={"l" + r.code} className="al-fac"><span>{reason(r.code)}</span><span className="al-bar al-bar--r"><i style={{ width: `${(r.n / mxr) * 100}%` }} /></span><b>{r.n}</b></div>
          ))}
        </div>
        <div className="al-ib al-ib--8">
          <h4>Mùa sắp tới — concept nên dùng / tránh</h4>
          <p className="al-s">Theo lịch sử các mùa đã chạy</p>
          {seasons?.filter((s) => s.upcoming).slice(0, 4).map((s) => (
            <div key={s.season_key} className="al-sea">
              <div className="al-sea__h"><b>{s.season_name}</b><span>lễ {s.holiday_next || "—"} · mở camp {s.window_open || "—"}{s.best_lead ? ` · chạy trước ${s.best_lead}` : ""}</span></div>
              <div className="al-sea__r">
                {s.win.slice(0, 4).map((r) => (
                  <button key={"w" + r.creative_key} type="button" className="al-sea__it" onClick={() => onCreative(r.creative_key)} title={(r.conditions || []).join(" · ")}>
                    {r.thumb ? <img src={alThumb(r.thumb, 160)} alt="" loading="lazy" decoding="async" /> : <span className="dl-noimg">—</span>}
                    <span><Badge l="win" /> {r.concept_name || r.concept_id} · ROAS {roasFmt(r.roas)}</span>
                  </button>
                ))}
                {s.loss.slice(0, 2).map((r) => (
                  <button key={"l" + r.creative_key} type="button" className="al-sea__it" onClick={() => onCreative(r.creative_key)} title={r.fix_hint || ""}>
                    {r.thumb ? <img src={alThumb(r.thumb, 160)} alt="" loading="lazy" decoding="async" /> : <span className="dl-noimg">—</span>}
                    <span><Badge l="loss" /> {r.concept_name || r.concept_id}{r.loss_codes?.length ? ` · ${r.loss_codes.map(([c]) => reason(c)).join(", ")}` : ""}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {seasons && seasons.filter((s) => s.upcoming).length === 0 && <p className="page__empty">Chưa có dữ liệu mùa.</p>}
        </div>
        <div className="al-ib al-ib--4">
          <h4>Nhãn creative</h4>
          <table className="al-tbl">
            <thead><tr><th>Nhãn</th><th>Số CR</th><th>Chi</th><th>ROAS</th></tr></thead>
            <tbody>
              {ins.labels.map((l) => (
                <tr key={l.label}><td>{lab(l.label)}</td><td>{l.n}</td><td>{money(l.sp)}</td><td>{roasFmt(l.roas)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** Cột phải: xếp hạng concept có độ tin cậy (ROAS điều chỉnh, ≥10 test đủ data) — không xếp theo ROAS thô để mẫu nhỏ (2/2) không đứng đầu. */
function ConceptRankSide({ concepts, current, onConcept }: { concepts: AlConcept[]; current?: string | null; onConcept(id: string): void }) {
  const [rk, setRk] = useState<AlConceptRank[] | null>(null);
  useEffect(() => { alApi2.elements().then((d) => setRk(d.concepts)).catch(() => setRk([])); }, []);
  const label = new Map(concepts.map((x) => [x.concept_id, x]));
  const ranked = (rk || []).filter((x) => x.rank != null).sort((a, b) => (b.roas_shrunk || 0) - (a.roas_shrunk || 0));
  const small = (rk || []).filter((x) => x.rank == null && x.n_tests_enough > 0).sort((a, b) => b.spend - a.spend);
  const mx = Math.max(...ranked.map((x) => x.roas_shrunk || 0), 1);
  const row = (x: AlConceptRank, i: number | null) => {
    const c = label.get(x.concept_id);
    return (
      <button key={x.concept_id} type="button" className={`al-rk${x.concept_id === current ? " on" : ""}`} onClick={() => onConcept(x.concept_id)}>
        <span className="al-rk__n">{i == null ? "–" : i + 1}</span>
        <span className="al-rk__t"><b>{c?.name || x.concept_id}</b><span><span className={`al-dot al-d-${tone(c?.label)}`} /> {x.n_tests_enough} test · chi {money(x.spend)} · ROAS thô {roasFmt(x.roas)}</span></span>
        <span className="al-bar"><i style={{ width: `${((x.roas_shrunk || 0) / mx) * 100}%` }} /></span>
        <span className="al-rk__r">{roasFmt(x.roas_shrunk)}</span>
      </button>
    );
  };
  return (
    <>
      <div className="dl-sec-h al-mt"><h3>Xếp hạng concept</h3><span className="dl-muted">· ROAS điều chỉnh, ≥10 test</span></div>
      {!rk ? <p className="page__empty">Đang tải…</p> : <div className="al-rank">{ranked.map((x, i) => row(x, i))}</div>}
      {small.length > 0 && (
        <details className="al-more-d">
          <summary>Chưa đủ dữ liệu ({small.length}) — chưa xếp hạng</summary>
          <div className="al-rank">{small.map((x) => row(x, null))}</div>
        </details>
      )}
    </>
  );
}
/** Cột phải: Top creative win theo cửa sổ 7/14/30 ngày gần nhất (chi >= $30, >= 2 đơn, ROAS >= 1.3). */
function TopWin({ onOpen }: { onOpen(k: string): void }) {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<{ items: AlTop[]; d0: string | null; d1: string | null } | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let off = false;
    setData(null);
    setErr(false);
    alApi.top(days, 10).then((r) => !off && setData(r)).catch(() => !off && setErr(true));
    return () => { off = true; };
  }, [days]);
  return (
    <>
      <div className="dl-sec-h al-mt"><h3>Top 10 creative win</h3></div>
      <div className="al-vt al-tw__seg" role="tablist" aria-label="Khoảng thời gian">
        {[7, 14, 30].map((d) => <button key={d} type="button" className={days === d ? "on" : ""} onClick={() => setDays(d)}>{d} ngày</button>)}
      </div>
      {data?.d0 && <p className="al-note al-tw__note">{data.d0} → {data.d1} · chi ≥ $30, ≥ 2 đơn, ROAS ≥ 1.3</p>}
      {err ? <p className="page__empty">Không tải được top.</p> : !data ? <p className="page__empty">Đang tải…</p> : data.items.length === 0 ? <p className="page__empty">Không có creative đạt điều kiện win trong {days} ngày.</p> : (
        <div className="al-tw">
          {data.items.map((x, i) => (
            <button key={x.key} type="button" className="al-tw__r" onClick={() => onOpen(x.key)}>
              <span className="al-tw__n">{i + 1}</span>
              <span className="al-tw__img">{x.thumb ? <img src={alThumb(x.thumb, 160)} alt="" loading="lazy" decoding="async" /> : <span className="dl-noimg">{KIND_VI[x.type] || "—"}</span>}</span>
              <span className="al-tw__t"><b>{x.name}</b><span>Chi {money(x.spend)} · {x.purchases} đơn</span></span>
              <span className="al-tw__roas">{roasFmt(x.roas)}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
