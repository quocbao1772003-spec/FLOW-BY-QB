import { Fragment, useEffect, useState, type ReactNode } from "react";
import { alApi2, type AlAudRow } from "./api2";
import { BE, DualChart, Note, SortTable, num, pct, r2, usd, type Col } from "./AlShared";
import { TrendView } from "./TrendView";

type S = Record<string, AlAudRow[]>;
const GEN: Record<string, string> = { female: "Nữ", male: "Nam", unknown: "Không rõ" };
const DEV: Record<string, string> = {
  desktop: "Máy tính", mobile_app: "Mobile app", mobile_web: "Mobile web", unknown: "Không rõ", android_smartphone: "Android (điện thoại)",
  android_tablet: "Android (tablet)", ipad: "iPad", iphone: "iPhone", other: "Khác",
};
const DOW = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const gen = (k: string) => GEN[k] || k;
const roasCls = (v: number | null | undefined) => (v == null ? "" : v >= 1.3 ? "al-g" : v < BE ? "al-rd" : "");
const sum = (r: AlAudRow[], f: (x: AlAudRow) => number) => r.reduce((s, x) => s + f(x), 0);
const maxBy = <T,>(r: T[], f: (x: T) => number) => r.reduce((b, x) => (f(x) > f(b) ? x : b), r[0]);
const minBy = <T,>(r: T[], f: (x: T) => number) => r.reduce((b, x) => (f(x) < f(b) ? x : b), r[0]);

function Blk({ title, sub, insight, children, wide }: { title: string; sub?: string; insight?: string | null; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`al-ib${wide ? " al-ib--12" : ""}`}>
      <h4>{title}</h4>
      {sub && <p className="al-s">{sub}</p>}
      {children}
      {insight && <p className="al-insight"><b>Nhận định</b> {insight}</p>}
    </div>
  );
}

const metaCols = (name: (r: AlAudRow) => string, head: string): Col<AlAudRow>[] => [
  { k: "n", label: head, left: true, cell: (r) => <b>{name(r)}</b>, val: (r) => name(r) },
  { k: "sp", label: "Chi", cell: (r) => usd(r.spend), val: (r) => r.spend ?? null },
  { k: "pu", label: "Đơn", cell: (r) => num(r.purchases), val: (r) => r.purchases ?? null },
  { k: "pc", label: "% đơn", cell: (r) => pct(r.pct_purchases), val: (r) => r.pct_purchases ?? null },
  { k: "ro", label: "ROAS", cell: (r) => <b className={roasCls(r.roas)}>{r2(r.roas)}</b>, val: (r) => r.roas ?? null },
  { k: "cp", label: "CPA", cell: (r) => usd(r.cpa), val: (r) => r.cpa ?? null },
  { k: "ct", label: "CTR", cell: (r) => pct(r.link_ctr, 2), val: (r) => r.link_ctr ?? null },
];

function bestWorst(rows: AlAudRow[], name: (r: AlAudRow) => string, minPu = 20) {
  const ok = rows.filter((r) => (r.purchases || 0) >= minPu && r.roas != null);
  if (ok.length < 2) return null;
  const b = maxBy(ok, (r) => r.roas || 0), w = minBy(ok, (r) => r.roas || 0);
  return `Tốt nhất: ${name(b)} (ROAS ${r2(b.roas)}, ${pct(b.pct_purchases, 0)} đơn); kém: ${name(w)} (ROAS ${r2(w.roas)}).`;
}

function Heat({ s }: { s: S }) {
  const rows = s.meta_age_gender || [];
  const ages = [...new Set(rows.map((r) => r.key.split("|")[0]))].sort();
  const gs = ["female", "male", "unknown"];
  const get = (a: string, g: string) => rows.find((r) => r.key === `${a}|${g}`);
  const bg = (r?: AlAudRow) => {
    if (!r || !r.spend || (r.purchases || 0) < 1) return "var(--surface-0)";
    const v = r.roas || 0;
    return v >= 1.3 ? "rgba(96,219,176,.28)" : v >= BE ? "rgba(237,189,68,.22)" : "rgba(246,105,80,.24)";
  };
  return (
    <div className="al-heat" style={{ gridTemplateColumns: `64px repeat(${gs.length}, minmax(0,1fr))` }}>
      <span />
      {gs.map((g) => <span key={g} className="al-heat__h">{gen(g)}</span>)}
      {ages.map((a) => (
        <Fragment key={a}>
          <span className="al-heat__h al-heat__a">{a}</span>
          {gs.map((g) => {
            const r = get(a, g);
            const thin = !r || (r.spend || 0) < 500;
            return (
              <span key={a + g} className={`al-heat__c${thin ? " thin" : ""}`} style={{ background: bg(r) }} title={r ? `Chi ${usd(r.spend)} · ${num(r.purchases)} đơn` : "Không có dữ liệu"}>
                <b>{r && r.purchases ? r2(r.roas) : "—"}</b>
                <small>{r ? usd(r.spend) : ""}</small>
              </span>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

function HBars({ rows, label, val, fmt, cap }: { rows: AlAudRow[]; label: (r: AlAudRow) => string; val: (r: AlAudRow) => number; fmt: (v: number) => string; cap?: number }) {
  const l = rows.slice(0, cap || rows.length);
  const mx = Math.max(...l.map(val), 0.0001);
  return (
    <div>
      {l.map((r) => (
        <div key={r.key} className="al-fac al-fac--w">
          <span title={label(r)}>{label(r)}</span>
          <span className="al-bar"><i style={{ width: `${(val(r) / mx) * 100}%` }} /></span>
          <b>{fmt(val(r))}</b>
        </div>
      ))}
    </div>
  );
}

function AudiencePortrait() {
  const [s, setS] = useState<S | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { alApi2.audience().then((r) => setS(r.sections)).catch(() => setErr(true)); }, []);
  if (err) return <div className="al-ins"><p className="page__empty">Không tải được dữ liệu chân dung khách hàng.</p></div>;
  if (!s) return <div className="al-ins"><p className="page__empty">Đang tải…</p></div>;

  const g = (k: string) => s[k] || [];
  const sumv = (_k: string, key: string) => g("shop_summary").find((x) => x.key === key)?.value as number | undefined;
  // ---- KPI từ dữ liệu
  const age = g("meta_age").filter((r) => (r.spend || 0) >= 100), ag = age.length ? maxBy(age, (r) => r.pct_purchases || 0) : null;
  const gd = g("meta_gender"), gt = gd.length ? maxBy(gd, (r) => r.pct_purchases || 0) : null;
  const dv = g("meta_impression_device"), dt = dv.length ? maxBy(dv, (r) => r.pct_purchases || 0) : null;
  const pl = g("meta_placement").filter((r) => (r.purchases || 0) >= 20), pt = pl.length ? maxBy(pl, (r) => r.pct_purchases || 0) : null;
  const hr = g("shop_hour_la"), ht = hr.length ? maxBy(hr, (r) => r.pct_orders || 0) : null;
  const ctype = g("shop_customer_type"), ret = ctype.find((x) => x.key === "returning");
  const placeName = (r: AlAudRow) => r.key.replace("|", " · ").replace(/_/g, " ");

  // ---- giờ
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const mHr = hours.map((h) => g("meta_hour").find((x) => x.key === String(h))?.roas ?? null);
  const sHr = hours.map((h) => g("shop_hour_la").find((x) => x.key === String(h))?.pct_orders ?? null);
  const hrIns = (() => {
    const sh = g("shop_hour_la"), mh = g("meta_hour").filter((x) => (x.purchases || 0) >= 20);
    if (!sh.length || !mh.length) return null;
    const t = maxBy(sh, (x) => x.pct_orders || 0), mb = maxBy(mh, (x) => x.roas || 0), mw = minBy(mh, (x) => x.roas || 0);
    return `Khách mua nhiều nhất lúc ${t.key}h LA (${pct(t.pct_orders)} đơn Shopify); Meta ROAS cao nhất ${mb.key}h (${r2(mb.roas)}), thấp nhất ${mw.key}h (${r2(mw.roas)}).`;
  })();

  // ---- thứ
  const dowRows = DOW.map((_, i) => g("shop_dow").find((x) => x.key === String(i)));
  const dowIns = (() => {
    const ok = dowRows.filter(Boolean) as AlAudRow[];
    if (!ok.length) return null;
    const b = maxBy(ok, (x) => x.pct_orders || 0), w = minBy(ok, (x) => x.pct_orders || 0);
    return `Nhiều đơn nhất: ${b.label} (${pct(b.pct_orders)}); ít nhất: ${w.label} (${pct(w.pct_orders)}).`;
  })();

  // ---- bang
  const vs = new Map(g("meta_vs_shop_state").map((x) => [x.key, x]));
  const states = [...g("shop_state")].sort((a, b) => (b.orders || 0) - (a.orders || 0)).slice(0, 15);
  const stCols: Col<AlAudRow>[] = [
    { k: "n", label: "Bang", left: true, cell: (r) => <b>{r.label}</b>, val: (r) => r.label },
    { k: "o", label: "Đơn", cell: (r) => num(r.orders), val: (r) => r.orders ?? null },
    { k: "po", label: "% đơn Shopify", cell: (r) => pct(r.pct_orders), val: (r) => r.pct_orders ?? null },
    { k: "ps", label: "% chi Meta", cell: (r) => pct(vs.get(r.key)?.spend_share_us_states), val: (r) => vs.get(r.key)?.spend_share_us_states ?? null },
    { k: "rv", label: "DT / $1 ads", cell: (r) => { const v = vs.get(r.key)?.shop_revenue_per_ad_dollar; return <b className={roasCls(v)}>{v == null ? "—" : "$" + v.toFixed(2)}</b>; }, val: (r) => vs.get(r.key)?.shop_revenue_per_ad_dollar ?? null },
    { k: "a", label: "AOV", cell: (r) => usd(r.aov), val: (r) => r.aov ?? null },
  ];
  const stIns = (() => {
    const l = states.filter((r) => vs.get(r.key)?.shop_revenue_per_ad_dollar != null && (r.orders || 0) >= 30);
    if (l.length < 2) return null;
    const b = maxBy(l, (r) => vs.get(r.key)!.shop_revenue_per_ad_dollar!), w = minBy(l, (r) => vs.get(r.key)!.shop_revenue_per_ad_dollar!);
    return `Top 3 bang chiếm ${pct(sum(states.slice(0, 3), (r) => r.pct_orders || 0), 0)} đơn. DT/$ ads cao nhất: ${b.label} ($${vs.get(b.key)!.shop_revenue_per_ad_dollar!.toFixed(2)}); thấp nhất: ${w.label} ($${vs.get(w.key)!.shop_revenue_per_ad_dollar!.toFixed(2)}).`;
  })();

  // ---- quốc gia
  const sc = new Map(g("shop_country").map((x) => [x.key, x]));
  const ctry = [...g("meta_country")].sort((a, b) => (b.spend || 0) - (a.spend || 0)).slice(0, 12);
  const cCols: Col<AlAudRow>[] = [
    { k: "n", label: "Quốc gia", left: true, cell: (r) => <b>{r.label}</b>, val: (r) => r.label },
    { k: "sp", label: "Chi Meta", cell: (r) => usd(r.spend), val: (r) => r.spend ?? null },
    { k: "ro", label: "ROAS Meta", cell: (r) => <b className={roasCls(r.roas)}>{r2(r.roas)}</b>, val: (r) => r.roas ?? null },
    { k: "cp", label: "CPA", cell: (r) => usd(r.cpa), val: (r) => r.cpa ?? null },
    { k: "so", label: "Đơn Shopify", cell: (r) => num(sc.get(r.key)?.orders), val: (r) => sc.get(r.key)?.orders ?? null },
    { k: "sa", label: "AOV Shopify", cell: (r) => usd(sc.get(r.key)?.aov), val: (r) => sc.get(r.key)?.aov ?? null },
  ];

  // ---- SP theo bang
  const byState = new Map<string, AlAudRow[]>();
  for (const r of g("shop_top_product_by_state")) {
    const [st, ...rest] = r.key.split("|");
    byState.set(st, [...(byState.get(st) || []), { ...r, label: rest.join("|") }]);
  }
  const stTop = [...byState.entries()].map(([st, l]) => ({ st, l: l.sort((a, b) => (b.units || 0) - (a.units || 0)).slice(0, 3), o: ((l[0]?.extra as { state_orders?: number } | null)?.state_orders) || 0 })).sort((a, b) => b.o - a.o).slice(0, 8);

  // ---- tuổi x camp
  const axc = g("meta_age_x_campaign").filter((r) => (r.purchases || 0) >= 15).sort((a, b) => (b.roas || 0) - (a.roas || 0)).slice(0, 12);

  const units = g("shop_units_per_order");

  return (
    <div className="al-ins">
      <div className="al-ik al-ik--6">
        <div className="dl-kpi"><span className="dl-kpi__l">Nhóm tuổi mua nhiều nhất</span><span className="dl-kpi__v">{ag?.label ?? "—"}</span><span className="dl-kpi__s">{ag ? `${pct(ag.pct_purchases, 0)} đơn · ROAS ${r2(ag.roas)}` : ""}</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Giới tính</span><span className="dl-kpi__v">{gt ? gen(gt.key) : "—"}</span><span className="dl-kpi__s">{gt ? `${pct(gt.pct_purchases, 0)} đơn Meta` : ""}</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Thiết bị</span><span className="dl-kpi__v dl-kpi__v--sm">{dt ? DEV[dt.key] || dt.key : "—"}</span><span className="dl-kpi__s">{dt ? `${pct(dt.pct_purchases, 0)} đơn` : ""}</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Vị trí mua nhiều nhất</span><span className="dl-kpi__v dl-kpi__v--sm">{pt ? placeName(pt) : "—"}</span><span className="dl-kpi__s">{pt ? `${pct(pt.pct_purchases, 0)} đơn · ROAS ${r2(pt.roas)}` : ""}</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">Giờ mua nhiều nhất (LA)</span><span className="dl-kpi__v">{ht ? `${ht.key}h` : "—"}</span><span className="dl-kpi__s">{ht ? `${pct(ht.pct_orders)} đơn Shopify` : ""}</span></div>
        <div className="dl-kpi"><span className="dl-kpi__l">AOV · bộ/đơn</span><span className="dl-kpi__v">{usd(sumv("", "aov"))}</span><span className="dl-kpi__s">{sumv("", "units_per_order")?.toFixed(1) ?? "—"} bộ/đơn · {pct(ret?.pct_orders ?? sumv("", "repeat_rate"), 0)} khách cũ</span></div>
      </div>

      <div className="al-ig">
        <Blk title="Tuổi" sub="Cột = % đơn · đường = ROAS (vạch đỏ hoà vốn)" insight={bestWorst(age, (r) => r.label)}>
          <DualChart cats={age.map((r) => r.label)} a={age.map((r) => r.pct_purchases ?? null)} aKind="bar" aName="% đơn" aFmt={(v) => pct(v, 0)} b={age.map((r) => r.roas ?? null)} bName="ROAS" bFmt={(v) => v.toFixed(1)} showBe />
          <SortTable rows={age} cols={metaCols((r) => r.label, "Tuổi")} rowKey={(r) => r.key} />
        </Blk>
        <Blk title="Giới tính" insight={bestWorst(g("meta_gender"), (r) => gen(r.key), 5)}>
          <SortTable rows={g("meta_gender")} cols={metaCols((r) => gen(r.key), "Giới tính")} rowKey={(r) => r.key} init="sp" />
          <Note>Nữ chiếm gần toàn bộ chi và đơn; nhóm Nam / Không rõ quá nhỏ để kết luận.</Note>
        </Blk>
        <Blk title="Tuổi × giới" sub="Số lớn = ROAS · số nhỏ = chi · ô mờ = chi dưới $500, ít tin cậy" insight={bestWorst(g("meta_age_gender").filter((r) => (r.spend || 0) >= 500), (r) => r.label.replace("female", "nữ").replace("male", "nam").replace("unknown", "không rõ"), 20)}>
          <Heat s={s} />
        </Blk>
        <Blk title="Thiết bị" sub="Nền tảng thiết bị (device platform) và thiết bị lúc hiển thị" insight={bestWorst(g("meta_impression_device"), (r) => DEV[r.key] || r.key)}>
          <SortTable rows={g("meta_device_platform")} cols={metaCols((r) => DEV[r.key] || r.key, "Nền tảng")} rowKey={(r) => r.key} init="sp" />
          <div className="al-gap" />
          <SortTable rows={g("meta_impression_device")} cols={metaCols((r) => DEV[r.key] || r.key, "Thiết bị")} rowKey={(r) => r.key} init="sp" />
        </Blk>
        <Blk title="Vị trí hiển thị" sub="Facebook / Instagram × feed / story / reels · dòng đỏ = ROAS dưới hoà vốn 1.07" insight={bestWorst(g("meta_placement"), placeName, 20)} wide>
          <SortTable rows={g("meta_placement")} cols={metaCols(placeName, "Vị trí")} rowKey={(r) => r.key} init="ro" rowCls={(r) => ((r.purchases || 0) >= 1 && r.roas != null && r.roas < BE ? "al-row-bad" : "")} />
        </Blk>
        <Blk title="Giờ trong ngày (giờ LA)" sub="Đường trắng = Meta ROAS theo giờ · đường hồng = % đơn Shopify theo giờ" insight={hrIns} wide>
          <DualChart sparse cats={hours.map(String)} a={sHr} aKind="line" aName="% đơn Shopify" aFmt={(v) => pct(v, 0)} b={mHr} bName="Meta ROAS" bFmt={(v) => v.toFixed(1)} showBe />
        </Blk>
        <Blk title="Ngày trong tuần" sub="Shopify · cột = % đơn · đường = AOV" insight={dowIns}>
          <DualChart cats={DOW} a={dowRows.map((r) => r?.pct_orders ?? null)} aKind="bar" aName="% đơn" aFmt={(v) => pct(v, 0)} b={dowRows.map((r) => r?.aov ?? null)} bName="AOV" bFmt={(v) => "$" + Math.round(v)} />
        </Blk>
        <Blk title="Khách mới vs khách cũ" insight={ret ? `${pct(ret.pct_orders, 0)} đơn đến từ khách cũ, AOV ${usd(ret.aov)}, ${ret.units_per_order?.toFixed(1)} bộ/đơn.` : null}>
          <SortTable rows={ctype} cols={[
            { k: "n", label: "Nhóm", left: true, cell: (r) => <b>{r.key === "new" ? "Khách mới" : "Khách cũ"}</b> },
            { k: "o", label: "Đơn", cell: (r) => num(r.orders), val: (r) => r.orders ?? null },
            { k: "p", label: "% đơn", cell: (r) => pct(r.pct_orders), val: (r) => r.pct_orders ?? null },
            { k: "a", label: "AOV", cell: (r) => usd(r.aov), val: (r) => r.aov ?? null },
            { k: "u", label: "Bộ/đơn", cell: (r) => r.units_per_order?.toFixed(1) ?? "—", val: (r) => r.units_per_order ?? null },
          ]} rowKey={(r) => r.key} />
        </Blk>
        <Blk title="Bang US (top 15)" sub="Meta không trả đơn theo bang: so % chi Meta với % đơn Shopify" insight={stIns} wide>
          <SortTable rows={states} cols={stCols} rowKey={(r) => r.key} init="o" />
          <Note>Meta không trả đơn theo bang; “DT / $1 ads” = doanh thu Shopify của bang ÷ chi Meta của bang.</Note>
        </Blk>
        <Blk title="Quốc gia" sub="Meta (chi, ROAS) cạnh Shopify (đơn, AOV) · top 12 theo chi" insight={bestWorst(ctry, (r) => r.label, 15)}>
          <SortTable rows={ctry} cols={cCols} rowKey={(r) => r.key} init="sp" />
        </Blk>
        <Blk title="Số bộ / đơn" insight={units.length ? `${pct(maxBy(units, (r) => r.pct_orders || 0).pct_orders, 0)} đơn là ${maxBy(units, (r) => r.pct_orders || 0).label}; đơn nhiều bộ có AOV cao hơn rõ rệt.` : null}>
          <SortTable rows={units} cols={[
            { k: "n", label: "Số bộ", left: true, cell: (r) => <b>{r.label}</b> },
            { k: "o", label: "Đơn", cell: (r) => num(r.orders), val: (r) => r.orders ?? null },
            { k: "p", label: "% đơn", cell: (r) => pct(r.pct_orders), val: (r) => r.pct_orders ?? null },
            { k: "a", label: "AOV", cell: (r) => usd(r.aov), val: (r) => r.aov ?? null },
          ]} rowKey={(r) => r.key} />
        </Blk>
        <Blk title="Nguồn đơn" sub="Theo nguồn truy cập Shopify · top 12" insight={(() => { const l = [...g("shop_source")].sort((a, b) => (b.orders || 0) - (a.orders || 0)); return l.length ? `Nguồn lớn nhất: ${l[0].label} (${pct(l[0].pct_orders, 0)} đơn, AOV ${usd(l[0].aov)}).` : null; })()}>
          <SortTable rows={g("shop_source")} cap={12} cols={[
            { k: "n", label: "Nguồn", left: true, cell: (r) => <b>{r.label}</b>, val: (r) => r.label },
            { k: "o", label: "Đơn", cell: (r) => num(r.orders), val: (r) => r.orders ?? null },
            { k: "p", label: "% đơn", cell: (r) => pct(r.pct_orders), val: (r) => r.pct_orders ?? null },
            { k: "r", label: "Doanh thu", cell: (r) => usd(r.revenue), val: (r) => r.revenue ?? null },
            { k: "a", label: "AOV", cell: (r) => usd(r.aov), val: (r) => r.aov ?? null },
          ]} rowKey={(r) => r.key} init="o" />
        </Blk>
        <Blk title="SP bán chạy" sub="Top mẫu theo số bộ bán" insight={g("shop_top_product").length ? `Mẫu số 1: ${g("shop_top_product")[0].label} (${num(g("shop_top_product")[0].units)} bộ).` : null}>
          <HBars rows={g("shop_top_product")} label={(r) => r.label} val={(r) => r.units || 0} fmt={num} cap={10} />
        </Blk>
        <Blk title="Loại SP" sub="Số bộ bán theo loại" insight={g("shop_product_type").length ? `Loại bán nhiều nhất: ${maxBy(g("shop_product_type"), (r) => r.units || 0).label}.` : null}>
          <HBars rows={g("shop_product_type")} label={(r) => r.label} val={(r) => r.units || 0} fmt={num} />
        </Blk>
        <Blk title="SP bán chạy theo bang" sub="8 bang nhiều đơn nhất → 3 mẫu đứng đầu" wide>
          <div className="al-stp">
            {stTop.map((x) => (
              <div key={x.st} className="al-stp__c">
                <h5>{x.st} <small>{num(x.o)} đơn</small></h5>
                {x.l.map((p) => <div key={p.key} className="al-stp__r"><span title={p.label}>{p.label}</span><b>{num(p.units)}</b></div>)}
              </div>
            ))}
          </div>
        </Blk>
        <Blk title="Cặp SP hay mua cùng" sub="Lift > 1: mua cùng nhiều hơn ngẫu nhiên" wide>
          <SortTable rows={g("shop_basket_pair")} cap={10} cols={[
            { k: "n", label: "Cặp mẫu", left: true, cell: (r) => <b>{r.label}</b>, val: (r) => r.label },
            { k: "c", label: "Số đơn", cell: (r) => num(r.count), val: (r) => r.count ?? null },
            { k: "l", label: "Lift", cell: (r) => (r.extra as { lift?: number } | null)?.lift?.toFixed(1) ?? "—", val: (r) => (r.extra as { lift?: number } | null)?.lift ?? null },
          ]} rowKey={(r) => r.key} init="c" />
          {g("shop_basket_summary")[0] && <Note>{pct(g("shop_basket_summary")[0].value as number | undefined, 0)} đơn có ≥2 mẫu khác nhau ({String(g("shop_basket_summary")[0].extra)}).</Note>}
        </Blk>
        <Blk title="Tuổi × campaign" sub="Top 12 theo ROAS (≥15 đơn) — suy luận gián tiếp, Meta không có breakdown tuổi theo SP" insight={axc.length ? `Cao nhất: ${axc[0].label} (ROAS ${r2(axc[0].roas)}). Số theo campaign mỏng, chỉ dùng tham khảo.` : null} wide>
          <SortTable rows={axc} cols={[
            { k: "n", label: "Campaign · tuổi", left: true, cell: (r) => <b className="al-trunc" title={r.label}>{r.label}</b>, val: (r) => r.label },
            { k: "sp", label: "Chi", cell: (r) => usd(r.spend), val: (r) => r.spend ?? null },
            { k: "pu", label: "Đơn", cell: (r) => num(r.purchases), val: (r) => r.purchases ?? null },
            { k: "ro", label: "ROAS", cell: (r) => <b className={roasCls(r.roas)}>{r2(r.roas)}</b>, val: (r) => r.roas ?? null },
            { k: "cp", label: "CPA", cell: (r) => usd(r.cpa), val: (r) => r.cpa ?? null },
          ]} rowKey={(r) => r.key} init="ro" />
        </Blk>
      </div>
    </div>
  );
}

// Tab con: chân dung (Meta · Shopify) + 4 mục từ khoá & trend cho team idea. Lưu trên hash (#al?v=aud&t=nails).
const SUB = [["meta", "Chân dung (Meta · Shopify)"], ["nails", "Nails"], ["fashion", "Thời trang"], ["trend", "Trend chung"], ["colors", "Màu sắc"]] as const;
type Sub = (typeof SUB)[number][0];
const readSub = (): Sub => {
  const t = new URLSearchParams(window.location.hash.replace(/^#al\?/, "")).get("t");
  return (SUB.some(([k]) => k === t) ? t : "meta") as Sub;
};

export function AudienceView() {
  const [t, setT] = useState<Sub>(readSub);
  useEffect(() => {
    const f = () => setT(readSub());
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const go = (k: Sub) => {
    const p = new URLSearchParams(window.location.hash.replace(/^#al\?/, ""));
    if (k === "meta") p.delete("t"); else p.set("t", k);
    window.history.replaceState(null, "", `#al?${p.toString()}`);
    setT(k);
  };
  return (
    <>
      <div className="tr-subtabs" role="tablist">
        {SUB.map(([k, l], i) => (
          <Fragment key={k}>
            {i === 1 && <span className="tr-subtabs__sep" />}
            <button type="button" className={t === k ? "on" : ""} onClick={() => go(k)}>{l}</button>
          </Fragment>
        ))}
      </div>
      {t === "meta" ? <AudiencePortrait /> : <TrendView cat={t} />}
    </>
  );
}
