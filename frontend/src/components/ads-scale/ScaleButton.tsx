import { useEffect, useState } from "react";
import { AsIcon } from "./AsIcon";
import { asApi, type AsCandidate } from "./api";
import { openScale } from "./openScale";
import "./ads-scale.css";

// Cache danh sách ad đủ điều kiện scale (/api/as/candidates) dùng chung mọi thẻ.
let candP: Promise<Map<string, AsCandidate>> | null = null;
export function loadCandidates(force = false): Promise<Map<string, AsCandidate>> {
  if (!candP || force) {
    candP = asApi.candidates(300).then((r) => new Map(r.items.map((c) => [c.key, c]))).catch(() => {
      candP = null;
      return new Map<string, AsCandidate>();
    });
  }
  return candP;
}

export interface ScaleSrc { key: string; name?: string | null; thumb?: string | null; roas?: number | null; spend?: number | null }

/** Nút "Scale" gắn vào thẻ creative. Chỉ hiện khi creative nằm trong tập ad win (candidates) hoặc `win` = true. */
export function ScaleButton({ src, win, block, size }: { src: ScaleSrc; win?: boolean; block?: boolean; size?: "sm" }) {
  const [cand, setCand] = useState<AsCandidate | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let off = false;
    loadCandidates().then((m) => !off && setCand(m.get(src.key) || null));
    return () => { off = true; };
  }, [src.key]);
  if (cand === undefined) return null;
  if (!cand && !win) return null;
  const go = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setBusy(true);
    setErr("");
    try {
      const j = await asApi.createJob(
        "scale",
        src.key,
        { src: { name: src.name || cand?.name || src.key, thumb: src.thumb || (cand?.thumb ? `/api/al/media/${cand.thumb}` : null), win_score: cand?.win_score, roas: cand?.roas ?? src.roas ?? undefined, spend: cand?.spend ?? src.spend ?? undefined } },
        cand?.has_product_guess,
      );
      openScale(j.id);
    } catch (x) {
      setErr(String((x as Error)?.message || x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="as-root as-sbwrap" style={{ display: block ? "flex" : "inline-flex", width: block ? "100%" : undefined }}>
      <button type="button" className={`as-btn as-btn--pri${block ? " as-btn--blk" : ""}${size === "sm" ? " as-btn--sm" : ""}`} disabled={busy} onClick={go} aria-label="Scale creative win" title={err || undefined}>
        <AsIcon n="up" />{busy ? "Đang tạo…" : "Scale"}
      </button>
    </span>
  );
}
