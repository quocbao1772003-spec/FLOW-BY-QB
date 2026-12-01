import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconSearch, IconClose } from "../../canvas/icons";
import { dlApi, dlImg, type DlCard, type DlElement, type DlFacets, type DlMeta, type DlProduct } from "./api";
import { lab } from "./labels";
import { FilterColumn } from "./FilterColumn";
import { DnaCard } from "./DnaCard";
import { RelatedColumn } from "./RelatedColumn";
import "./design-library.css";

// Thư viện thiết kế nails — 3 cột: Bộ lọc | Thẻ DNA | Liên quan (tương đồng ↔ thư viện element).
// Trạng thái nằm trên URL hash (#dl?q=&t=&b=&all=&sku=&el=&elt=&w=) để chia sẻ link + nút quay lại.

export type Col3 = { mode: "sim" } | { mode: "els"; tag: string; what?: string } | { mode: "el"; id: string; tag?: string; what?: string };

interface UrlState {
  q: string;
  tags: string[];
  brand: string[];
  all: boolean;
  sort: string;
  sku: string | null;
  col3: Col3;
}

function readHash(): UrlState {
  const h = window.location.hash.startsWith("#dl?") ? window.location.hash.slice(4) : "";
  const p = new URLSearchParams(h);
  const el = p.get("el");
  const elt = p.get("elt");
  const w = p.get("w") || undefined;
  const col3: Col3 = el ? { mode: "el", id: el, tag: elt || undefined, what: w } : elt ? { mode: "els", tag: elt, what: w } : { mode: "sim" };
  return {
    q: p.get("q") || "",
    tags: (p.get("t") || "").split(",").filter(Boolean),
    brand: (p.get("b") || "").split(",").filter(Boolean),
    all: p.get("all") === "1",
    sort: p.get("s") || "pop",
    sku: p.get("sku"),
    col3,
  };
}

function writeHash(s: UrlState, push: boolean) {
  const p = new URLSearchParams();
  if (s.q) p.set("q", s.q);
  if (s.tags.length) p.set("t", s.tags.join(","));
  if (s.brand.length) p.set("b", s.brand.join(","));
  if (s.all) p.set("all", "1");
  if (s.sort !== "pop") p.set("s", s.sort);
  if (s.sku) p.set("sku", s.sku);
  if (s.col3.mode !== "sim") p.set("elt", s.col3.tag || "");
  if (s.col3.mode === "el") p.set("el", s.col3.id);
  if (s.col3.mode !== "sim" && s.col3.what) p.set("w", s.col3.what);
  const url = `#dl?${p.toString()}`;
  if (url === window.location.hash) return;
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

export function DesignLibraryPage() {
  const [st, setSt] = useState<UrlState>(readHash);
  const [meta, setMeta] = useState<DlMeta | null>(null);
  const [facets, setFacets] = useState<DlFacets | null>(null);
  const [list, setList] = useState<{ total: number; items: DlCard[] } | null>(null);
  const [prod, setProd] = useState<DlProduct | null>(null);
  const [similar, setSimilar] = useState<DlCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [mtab, setMtab] = useState<"dna" | "rel">(st.col3.mode === "sim" ? "dna" : "rel");
  const [qDraft, setQDraft] = useState(st.q);
  const col2 = useRef<HTMLElement>(null);
  const col3 = useRef<HTMLElement>(null);

  const update = useCallback((patch: Partial<UrlState>, push = true) => {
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
      setQDraft(s.q);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    dlApi.meta().then(setMeta).catch((e) => setError(String(e?.message || e)));
  }, []);

  const query = useMemo(() => ({ q: st.q, tags: st.tags, brand: st.brand, analysed: !st.all, sort: st.sort }), [st.q, st.tags, st.brand, st.all, st.sort]);

  useEffect(() => {
    let off = false;
    Promise.all([dlApi.facets(query), dlApi.products(query, 1, 48)])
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

  // chọn mẫu đầu tiên nếu chưa chọn (hoặc mẫu đang chọn không còn trong kết quả lần đầu tải)
  useEffect(() => {
    if (!st.sku && list?.items.length) update({ sku: list.items[0].sku }, false);
  }, [list, st.sku, update]);

  useEffect(() => {
    if (!st.sku) {
      setProd(null);
      setSimilar(null);
      return;
    }
    let off = false;
    setSimilar(null);
    dlApi
      .product(st.sku)
      .then((p) => {
        if (off) return;
        setProd(p);
        if (p.analysed) dlApi.similar(p.uid).then((s) => !off && setSimilar(s.items)).catch(() => !off && setSimilar([]));
        else setSimilar([]);
      })
      .catch((e) => !off && setError(String(e?.message || e)));
    return () => {
      off = true;
    };
  }, [st.sku]);

  const toggleTag = (g: string, k: string) => {
    const key = `${g}:${k}`;
    const tags = st.tags.includes(key) ? st.tags.filter((t) => t !== key) : [...st.tags, key];
    update({ tags, sku: null });
  };
  const toggleBrand = (b: string) => update({ brand: st.brand.includes(b) ? st.brand.filter((x) => x !== b) : [...st.brand, b], sku: null });
  const submitQ = (q: string) => {
    // gõ đúng tên tag (vd "hoa nặn 3D") → áp thành bộ lọc như shop, còn lại là tìm chữ
    update({ q, sku: null });
  };
  const applyMatched = (g: string, k: string) => {
    setQDraft("");
    update({ q: "", tags: st.tags.includes(`${g}:${k}`) ? st.tags : [...st.tags, `${g}:${k}`], sku: null });
  };
  const openProduct = (sku: string) => {
    update({ sku, col3: { mode: "sim" } });
    setMtab("dna");
    col2.current?.scrollTo({ top: 0 });
  };
  const openTag = (g: string, k: string) => {
    // tag có element đã crop (kỹ thuật, hoạ tiết, chi tiết 3D, bề mặt, style) → thư viện element ở cột 3;
    // tag còn lại (mùa, dịp, trend, màu, dáng, đối tượng) → áp làm bộ lọc
    const hasEl = prod?.tags[g]?.find((t) => t.key === k)?.has_elements;
    if (!hasEl) {
      const key = `${g}:${k}`;
      update({ tags: st.tags.includes(key) ? st.tags : [...st.tags, key] });
      return;
    }
    update({ col3: { mode: "els", tag: `${g}:${k}` } });
    setMtab("rel");
    col3.current?.scrollTo({ top: 0 });
  };
  const openElement = (el: DlElement | { id: string }) => {
    const c = st.col3;
    update({ col3: { mode: "el", id: el.id, tag: c.mode !== "sim" ? c.tag : undefined, what: c.mode !== "sim" ? c.what : undefined } });
    setMtab("rel");
    col3.current?.scrollTo({ top: 0 });
  };

  const activeCount = st.tags.length + st.brand.length;

  return (
    <div className="page dl-page">
      <header className="dl-top">
        <button type="button" className="dl-btn dl-btn--filters" onClick={() => setDrawer(true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M3 6h18M7 12h10M10 18h4" />
          </svg>
          Bộ lọc {activeCount > 0 && <b>{activeCount}</b>}
        </button>
        <div className="dl-top__text">
          <h1 className="page__title dl-top__title">Thư viện thiết kế nails</h1>
          <p className="page__subtitle dl-top__sub">
            {meta
              ? `${meta.products.toLocaleString("vi")} mẫu · ${Object.keys(meta.by_brand || {}).length} brand · ${meta.analysed.toLocaleString("vi")} mẫu đủ DNA · ${meta.elements.toLocaleString("vi")} element crop`
              : "Đang tải…"}
          </p>
        </div>
        <form
          className="dl-search dl-search--top"
          onSubmit={(e) => {
            e.preventDefault();
            submitQ(qDraft);
          }}
        >
          <IconSearch size={14} />
          <input value={qDraft} onChange={(e) => setQDraft(e.target.value)} placeholder="Tên, mã (HD-FL-0087), từ khoá…" aria-label="Tìm mẫu" />
          {qDraft && (
            <button type="button" aria-label="Xoá" onClick={() => { setQDraft(""); submitQ(""); }}>
              <IconClose size={12} />
            </button>
          )}
        </form>
      </header>

      {error && <p className="page__empty dl-error">✗ {error === "503 Service Unavailable" ? "Chưa có dữ liệu thư viện trên server." : error}</p>}

      <div className="dl-mtabs">
        <button type="button" className={mtab === "dna" ? "on" : ""} onClick={() => setMtab("dna")}>Thẻ DNA</button>
        <button type="button" className={mtab === "rel" ? "on" : ""} onClick={() => setMtab("rel")}>Liên quan</button>
      </div>
      {drawer && <div className="dl-scrim" onClick={() => setDrawer(false)} />}
      <div className={`dl-grid dl-grid--${mtab}`}>
        <section className={`dl-col dl-col--f${drawer ? " open" : ""}`} aria-label="Bộ lọc">
          <FilterColumn
            meta={meta}
            facets={facets}
            st={st}
            qDraft={qDraft}
            setQDraft={setQDraft}
            onSubmitQ={submitQ}
            onApplyMatched={applyMatched}
            onToggleTag={toggleTag}
            onToggleBrand={toggleBrand}
            onToggleAll={() => update({ all: !st.all, sku: null })}
            onClear={() => { setQDraft(""); update({ q: "", tags: [], brand: [], sku: null }); }}
            onClose={() => setDrawer(false)}
          />
        </section>
        <section className="dl-col dl-col--2" ref={col2} aria-label="Thẻ DNA">
          <div className="dl-sec-h">
            <h3>{list ? `${list.total.toLocaleString("vi")} mẫu khớp` : "…"}</h3>
            {st.tags.length > 0 && <span className="dl-muted">{st.tags.map((t) => lab(t.split(":")[0], t.split(":")[1])).join(" · ")}</span>}
            <span className="dl-sp" />
            <select className="dl-sort" value={st.sort} onChange={(e) => update({ sort: e.target.value, sku: null })} aria-label="Sắp xếp">
              <option value="pop">Bán chạy</option>
              <option value="new">Mới nhất</option>
              <option value="price_asc">Giá thấp → cao</option>
              <option value="price_desc">Giá cao → thấp</option>
            </select>
          </div>
          <div className="dl-strip">
            {list?.items.map((p) => (
              <button key={p.uid} type="button" className={`dl-strip__it${prod?.uid === p.uid ? " on" : ""}`} onClick={() => openProduct(p.sku)} title={`${p.title} · ${p.sku}`}>
                <span className="dl-strip__img">{p.img ? <img src={dlImg(p.img)} alt="" loading="lazy" /> : <span className="dl-noimg">{p.brand}</span>}</span>
                <span className="dl-strip__t">{p.title}</span>
              </button>
            ))}
            {list && list.items.length === 0 && <p className="page__empty">Không có mẫu khớp — bỏ bớt bộ lọc.</p>}
          </div>
          {prod && <DnaCard p={prod} onTag={openTag} onElement={openElement} />}
        </section>
        <section className="dl-col dl-col--3" ref={col3} aria-label="Liên quan">
          <RelatedColumn
            prod={prod}
            similar={similar}
            col3={st.col3}
            onBackSim={() => update({ col3: { mode: "sim" } })}
            onBackEls={() => st.col3.mode === "el" && st.col3.tag ? update({ col3: { mode: "els", tag: st.col3.tag, what: st.col3.what } }) : update({ col3: { mode: "sim" } })}
            onWhat={(w) => st.col3.mode === "els" && update({ col3: { mode: "els", tag: st.col3.tag, what: w } }, false)}
            onProduct={openProduct}
            onElement={openElement}
          />
        </section>
      </div>
    </div>
  );
}
