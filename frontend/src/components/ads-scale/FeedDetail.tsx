import { useEffect, useState } from "react";
import { AfIcon, PLATFORM } from "./AfIcon";
import { adsLibraryUrl, afApi, type AfAd } from "./afApi";
import { asMedia } from "./api";
import { KIND_LB, TYPE_LB, cloneSrc, fd, isVideoPath, sl, tier, tierLabel } from "./feedUtil";
import "./ads-scale.css";
import "./ads-feed.css";

function Media({ ad }: { ad: AfAd }) {
  const list = ad.media_list.length > 1 ? ad.media_list : [];
  const [i, setI] = useState(0);
  // fail: 0 = bình thường, 1 = ảnh lỗi → thử video (file .jpg thực chất là mp4), 2 = hỏng hẳn → dùng thumb
  const [fail, setFail] = useState(0);
  const [done, setDone] = useState(false);
  useEffect(() => setI(0), [ad.id]);
  const cur = list.length ? list[Math.min(i, list.length - 1)] : ad.media_path || ad.thumb_path;
  useEffect(() => { setFail(0); setDone(false); }, [cur]);
  const vid = (ad.type === "video" || isVideoPath(cur) || fail === 1) && fail < 2;
  return (
    <div className="af-media">
      <div className="af-media__main">
        {vid ? (
          <video key={cur || ""} src={asMedia(cur)} poster={asMedia(ad.thumb_path)} controls playsInline preload="metadata" onError={() => setFail(2)} />
        ) : cur ? (
          <>
            {ad.thumb_path && !done && <img className="af-ph" src={asMedia(ad.thumb_path)} alt="" />}
            {fail < 2 && <img key={cur} src={asMedia(cur)} alt="" onLoad={() => setDone(true)} onError={() => setFail(1)} style={done ? undefined : { position: "absolute", opacity: 0 }} />}
          </>
        ) : <div className="af-card__nov"><AfIcon n="image" size={36} /></div>}
        {fail === 2 && ad.thumb_path && <img src={asMedia(ad.thumb_path)} alt="" />}
        {list.length > 1 && (
          <>
            <button type="button" className="af-nav af-nav--l" aria-label="Ảnh trước" onClick={() => setI((i + list.length - 1) % list.length)}><AfIcon n="left" size={18} /></button>
            <button type="button" className="af-nav af-nav--r" aria-label="Ảnh sau" onClick={() => setI((i + 1) % list.length)}><AfIcon n="right" size={18} /></button>
          </>
        )}
      </div>
      {list.length > 1 && (
        <div className="af-thumbs">
          {list.map((p, k) => (
            <button key={p + k} type="button" className={k === i ? "on" : ""} aria-label={`Ảnh ${k + 1}`} onClick={() => setI(k)}><img src={asMedia(p)} alt="" loading="lazy" /></button>
          ))}
        </div>
      )}
    </div>
  );
}

function Fact({ l, children, w }: { l: string; children: React.ReactNode; w?: boolean }) {
  return <div className={`af-fact${w ? " af-fact--w" : ""}`}><span>{l}</span><b>{children}</b></div>;
}

/** Popup chi tiết 1 ad: media lớn + copy đầy đủ + điểm + target + Clone. */
export function FeedDetail({ ad: first, onClose, onClone, busy, onOpen }: { ad: AfAd; onClose(): void; onClone(a: AfAd): void; busy: boolean; onOpen(a: AfAd): void }) {
  const [ad, setAd] = useState<AfAd>(first);
  useEffect(() => {
    setAd(first);
    let off = false;
    afApi.item(first.id).then((r) => !off && setAd(r)).catch(() => undefined);
    return () => { off = true; };
  }, [first]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const k = KIND_LB[ad.type || "image"] || KIND_LB.image;
  const parts = ad.score_parts;
  const t = tier(ad.score);
  const tg = ad.target;
  const bars: [string, number, number][] = parts ? [["Chạy lâu", parts.days, 50], ["Biến thể", parts.versions, 25], ["Đăng lại", parts.reposts, 15], ["Đang chạy", parts.active, 10]] : [];
  return (
    <div className="as-root af-ov" role="dialog" aria-modal="true" aria-label="Chi tiết ad" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="af-dlg">
        <button type="button" className="af-x" aria-label="Đóng" onClick={onClose}><AfIcon n="x" size={18} /></button>
        <Media ad={ad} />
        <div className="af-info">
          <div className="af-info__scroll">
            <div className="af-h">
              <h3>{ad.brand}</h3>
              {ad.page_name && ad.page_name !== ad.brand && <p>Page: {ad.page_name}</p>}
              <div className="af-chips">
                <span className={`as-chip${ad.active ? " as-chip--ok" : ""}`}>{ad.active ? "Đang chạy" : "Đã tắt"}</span>
                <span className="as-chip"><AfIcon n={k[0]} />{k[1]}</span>
                {ad.ad_kind && <span className="as-chip">{TYPE_LB[ad.ad_kind] || ad.ad_kind}</span>}
                {ad.season && <span className="as-chip">{sl(ad.season)}</span>}
              </div>
            </div>

            <div className="af-sec">
              <div className="af-sec__h">Điểm hiệu quả</div>
              <div className="af-scorebox">
                <div className="af-big"><b>{ad.score ?? "—"}</b><span className={t}>{tierLabel(ad)}</span></div>
                <div className="af-parts">
                  {bars.map(([n, v, max]) => (
                    <div key={n} className="af-part"><span>{n}</span><div className="af-part__bar"><i style={{ width: `${Math.min(100, (v / max) * 100)}%` }} /></div><em>{Math.round(v)}/{max}</em></div>
                  ))}
                </div>
              </div>
              <p className="af-why">Ad chạy càng lâu, càng nhiều biến thể, được đăng lại và còn chạy → đối thủ đang có lãi với nó.</p>
            </div>

            <div className="af-facts">
              <Fact l="Bắt đầu chạy">{fd(ad.start_date)}</Fact>
              <Fact l="Kết thúc">{ad.active ? "Đang chạy" : fd(ad.end_date || ad.last_seen)}</Fact>
              <Fact l="Số ngày chạy">{ad.days_running ?? "—"} ngày</Fact>
              <Fact l="Số biến thể">{ad.versions ?? 1}</Fact>
              <Fact l="Số lần đăng lại">{ad.reposts ?? 1}</Fact>
              <Fact l="Nền tảng">
                {ad.platforms.length ? ad.platforms.map((p) => <span key={p} title={PLATFORM[p]?.[1] || p} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><AfIcon n={PLATFORM[p]?.[0] || "globe"} />{PLATFORM[p]?.[1] || p}</span>) : "—"}
              </Fact>
              <Fact l="Quốc gia" w>{ad.countries.length ? ad.countries.join(", ") : "—"}</Fact>
            </div>

            <div className="af-sec">
              <div className="af-sec__h">Target</div>
              {tg?.has_data ? (
                <div className="af-facts">
                  {tg.ages && <Fact l="Độ tuổi">{tg.ages}</Fact>}
                  {tg.genders && <Fact l="Giới tính">{tg.genders}</Fact>}
                  {tg.eu_reach != null && <Fact l="Reach EU">{tg.eu_reach.toLocaleString("vi-VN")}</Fact>}
                  {!!tg.locations?.length && <Fact l="Vị trí" w>{tg.locations.join(", ")}</Fact>}
                </div>
              ) : <p className="af-note">Meta không công khai target cho ad ngoài EU.</p>}
            </div>

            <div className="af-sec">
              <div className="af-sec__h">Nội dung</div>
              {ad.body ? <pre className="af-body">{ad.body}</pre> : <p className="af-note">Không có nội dung chữ.</p>}
              {(ad.title || ad.link_desc || ad.cta) && (
                <div className="af-copy">
                  {ad.title && <strong>{ad.title}</strong>}
                  {ad.link_desc && <small>{ad.link_desc}</small>}
                  {ad.cta && <span className="as-chip as-chip--ind" style={{ alignSelf: "flex-start" }}>{ad.cta}</span>}
                </div>
              )}
              {ad.link && <a className="af-link" href={ad.link} target="_blank" rel="noopener noreferrer"><AfIcon n="ext" size={14} /><span>{ad.link}</span></a>}
            </div>

            {!!ad.siblings?.length && (
              <div className="af-sec">
                <div className="af-sec__h">Cùng brand</div>
                <div className="af-sib">
                  {ad.siblings.map((s) => (
                    <button key={s.id} type="button" aria-label="Xem ad cùng brand" onClick={() => afApi.item(s.id).then(onOpen).catch(() => undefined)}>
                      <img src={asMedia(s.thumb_path || s.media_path)} alt="" loading="lazy" />
                      {s.score != null && <span>{s.score}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="af-act">
            <button type="button" className="as-btn as-btn--pri" disabled={busy} onClick={() => onClone(ad)}><AfIcon n="copy" />{busy ? "Đang tạo…" : "Clone ad này"}</button>
            <a className="as-btn" href={adsLibraryUrl(ad.id)} target="_blank" rel="noopener noreferrer"><AfIcon n="ext" />Xem trên Ads Library</a>
          </div>
        </div>
      </div>
    </div>
  );
}
export { cloneSrc };
