import { useEffect, useRef, useState } from "react";
import { requestDownload } from "../store/download";
import { useGenerationStore } from "../store/generation";
import { useBoardStore } from "../store/board";
import { useSettingsStore, IMAGE_MODEL_OPTIONS } from "../store/settings";
import { getMediaStatus, mediaUrl, upscaleImage, type MediaStatus } from "../api/client";
import { ImageEditModal } from "./ImageEditModal";
import { countryLabel, vibeLabel } from "../constants/character";
import {
  NodeTypeIcon,
  IconSparkles,
  IconCrop,
  IconDownload,
  IconRefresh,
  IconSpinner,
} from "../canvas/icons";

// Friendly labels for the metadata grid's `model` row. Keys match what
// the dispatch code stamps onto node.data — keep in sync with
// `ImageModelKey` (store/settings.ts) and `VideoQuality` respectively.
const IMAGE_MODEL_LABELS: Record<string, string> = Object.fromEntries(
  IMAGE_MODEL_OPTIONS.map((m) => [m.key, m.label.replace("Nano ", "").replace("GPT Image", "GPT")]),
);
const VIDEO_QUALITY_LABELS: Record<string, string> = {
  lite: "Lite",
  fast: "Fast",
  quality: "Quality",
  lite_relaxed: "Lite (Low Priority)",
  // Omni Flash dispatches stamp the per-duration model key directly
  // (resolve_omni_flash_model: abra_r2v_4s / 6s / 8s / 10s). Map all
  // four to a single "Omni Flash · Ns" label so the detail panel
  // surfaces the actual duration variant that ran.
  abra_r2v_4s: "Omni Flash · 4s",
  abra_r2v_6s: "Omni Flash · 6s",
  abra_r2v_8s: "Omni Flash · 8s",
  abra_r2v_10s: "Omni Flash · 10s",
};

/** Format Flow's aspect-ratio enum to the human label shown on the node
 *  card. Returns "—" when the value is missing or unrecognised so the
 *  metadata grid never displays a stale hardcoded fallback. */
function formatAspectRatio(value: string | undefined): string {
  switch (value) {
    case "IMAGE_ASPECT_RATIO_LANDSCAPE":
    case "VIDEO_ASPECT_RATIO_LANDSCAPE":
      return "16:9";
    case "IMAGE_ASPECT_RATIO_PORTRAIT":
    case "VIDEO_ASPECT_RATIO_PORTRAIT":
      return "9:16";
    case "IMAGE_ASPECT_RATIO_SQUARE":
      return "1:1";
    default:
      return "—";
  }
}

/** Format an ISO timestamp as a Vietnamese relative time string —
 *  "vừa xong", "5 phút trước", "2 giờ trước", "3 ngày trước". Falls
 *  back to "—" when the timestamp is missing or unparseable. */
function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (isNaN(t)) return "—";
  const diffSec = Math.max(0, (Date.now() - t) / 1000);
  if (diffSec < 60) return "vừa xong";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ trước`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} ngày trước`;
  return new Date(t).toLocaleDateString("vi-VN");
}

export function ResultViewer() {
  const openViewer = useGenerationStore((s) => s.openViewer);
  const closeResultViewer = useGenerationStore((s) => s.closeResultViewer);
  const openGenerationDialog = useGenerationStore((s) => s.openGenerationDialog);
  const dispatchGeneration = useGenerationStore((s) => s.dispatchGeneration);
  const nodes = useBoardStore((s) => s.nodes);
  const edges = useBoardStore((s) => s.edges);
  const settingsImageModel = useSettingsStore((s) => s.imageModel);
  const settingsVideoQuality = useSettingsStore((s) => s.videoQuality);

  const [activeIdx, setActiveIdx] = useState(0);
  const [mediaReady, setMediaReady] = useState(false);
  const [cacheKey, setCacheKey] = useState(0);
  // Image zoom/pan — wheel to zoom (1×–6×), drag to pan when zoomed,
  // double-click resets. Reset whenever the displayed media changes.
  const [imgZoom, setImgZoom] = useState(1);
  const [imgPan, setImgPan] = useState({ x: 0, y: 0 });
  const imgDragRef = useRef<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const [status, setStatus] = useState<MediaStatus | null>(null);
  // Image editor (AI edit / Crop & Flip) — opens the full ImageEditModal
  // over the viewer with the chosen tool tab.
  const [editorTool, setEditorTool] = useState<null | "prompt" | "crop">(null);
  // Download dropdown (1K original / 2K upscaled).
  const [dlOpen, setDlOpen] = useState(false);
  const [upscaling, setUpscaling] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<Element | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const rfId = openViewer.rfId;
  const node = nodes.find((n) => n.id === rfId);
  const data = node?.data;
  const mediaIds = data?.mediaIds ?? (data?.mediaId ? [data.mediaId] : []);

  // METADATA model label. Two tiers:
  //   - `isBadge: true` — node was generated AFTER the model-stamp feature
  //     shipped, so we know the exact model that produced it. Render as
  //     a pill (matches the Settings "Ultra only" badge visual language).
  //   - `isBadge: false` — old node, or unrenderable type (prompt/note),
  //     or upload (no model). Render as plain text so the visual
  //     difference signals "estimate vs ground truth".
  const metadataModel: { label: string; isBadge: boolean } = (() => {
    if (data?.type === "video") {
      if (data.videoQuality) {
        return {
          label: VIDEO_QUALITY_LABELS[data.videoQuality] ?? data.videoQuality,
          isBadge: true,
        };
      }
      // Pre-feature node — fall back to the user's current preference.
      return {
        label: VIDEO_QUALITY_LABELS[settingsVideoQuality] ?? settingsVideoQuality,
        isBadge: false,
      };
    }
    if (data && ["image", "character", "visual_asset"].includes(data.type)) {
      if (data.imageModel) {
        return {
          label: IMAGE_MODEL_LABELS[data.imageModel] ?? data.imageModel.replace(/^OPENAI:/, ""),
          isBadge: true,
        };
      }
      return {
        label: IMAGE_MODEL_LABELS[settingsImageModel] ?? settingsImageModel.replace(/^OPENAI:/, ""),
        isBadge: false,
      };
    }
    return { label: "—", isBadge: false };
  })();

  // Upstream refs feeding this target. Walk EDGES (not just nodes) so
  // each entry resolves to the variant the edge is pinned to — same
  // logic as `collectUpstreamRefMediaIds` at dispatch. The chip then
  // shows the exact thumbnail Flow will receive instead of always
  // defaulting to the source's "active" mediaId.
  const REF_TYPES = new Set(["character", "image", "visual_asset"]);
  const refSourceNodes = rfId
    ? edges
        .filter((e) => e.target === rfId)
        .map((e) => {
          const n = nodes.find((node) => node.id === e.source);
          if (!n || !REF_TYPES.has(n.data.type)) return null;
          const variants = Array.isArray(n.data.mediaIds) ? n.data.mediaIds : [];
          const pin = (e.data?.sourceVariantIdx ?? null) as number | null;
          let mediaId: string | undefined;
          let variantIdx: number | null = null;
          if (
            pin !== null
            && pin >= 0
            && pin < variants.length
            && typeof variants[pin] === "string"
            && variants[pin]
          ) {
            mediaId = variants[pin] as string;
            variantIdx = pin;
          } else if (typeof n.data.mediaId === "string" && n.data.mediaId) {
            mediaId = n.data.mediaId;
          } else if (
            variants.length > 0
            && typeof variants[0] === "string"
            && variants[0]
          ) {
            mediaId = variants[0] as string;
          }
          if (!mediaId) return null;
          return { node: n, mediaId, variantIdx };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    : [];

  // Slot-aware mediaId resolution. When the node has a per-variant
  // `mediaIds` array, slot index activeIdx is authoritative even if
  // its value is `null` — the null means "this variant got blocked",
  // which is semantically distinct from "no per-variant array exists,
  // fall back to the legacy single mediaId". Using `??` chained the
  // two together and made every blocked slot silently render the
  // primary mediaId from slot 0 — i.e. clicking tile 4 played
  // tile 1's video.
  const slotMediaId = data?.mediaIds?.[activeIdx];
  const currentMediaId = rfId && data
    ? (data.mediaIds !== undefined
        ? (typeof slotMediaId === "string" && slotMediaId ? slotMediaId : null)
        : (data.mediaId ?? null))
    : null;
  const slotError = data?.slotErrors?.[activeIdx] ?? null;

  // Reset zoom/pan whenever the displayed media changes.
  useEffect(() => {
    setImgZoom(1);
    setImgPan({ x: 0, y: 0 });
  }, [currentMediaId, activeIdx, rfId]);

  // Reset active variant index and media state when viewer opens for a different node
  useEffect(() => {
    if (rfId !== null) {
      // Honor the idx the caller passed via openResultViewer(rfId, idx)
      // so clicking a specific tile in the node card opens at that
      // variant. Bound by current mediaIds length (best-effort).
      setActiveIdx(openViewer.idx ?? 0);
      setMediaReady(false);
      setStatus(null);
      triggerRef.current = document.activeElement;
    } else {
      if (pollTimerRef.current !== null) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (triggerRef.current instanceof HTMLElement) {
        triggerRef.current.focus();
      }
    }
  }, [rfId]);

  // Reset media state when active variant changes
  useEffect(() => {
    setMediaReady(false);
    setStatus(null);
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, [currentMediaId]);

  // Keyboard handling
  useEffect(() => {
    if (rfId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Don't hijack keys while the user is typing in a field (e.g. the
      // AI-edit prompt in the Image Editor that opens over this viewer) —
      // Space/arrows belong to the input, not variant navigation.
      const t = e.target as HTMLElement | null;
      const typing =
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.isContentEditable);
      if (typing) {
        // Still allow Esc to close even from a field.
        if (e.key === "Escape") {
          // Let the field/editor handle its own Esc first; do nothing here.
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeResultViewer();
      }
      if (e.key === "ArrowRight" || e.key === " ") {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % Math.max(mediaIds.length, 1));
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + Math.max(mediaIds.length, 1)) % Math.max(mediaIds.length, 1));
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  // Focus trap
  useEffect(() => {
    if (rfId === null) return;
    const el = dialogRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const focusable = el.querySelectorAll<HTMLElement>(
        "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    el.addEventListener("keydown", onKeyDown);
    return () => el.removeEventListener("keydown", onKeyDown);
  }, [rfId]);

  if (rfId === null || !data) return null;

  const isVideo = data.type === "video";
  const shortMediaId = currentMediaId ? `${currentMediaId.slice(0, 12)}…` : "pending";

  const cacheBust = cacheKey > 0 ? `?t=${cacheKey}` : "";

  function onImgLoad() {
    setMediaReady(true);
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  function onImgError() {
    if (!currentMediaId) return;
    setMediaReady(false);
    if (pollTimerRef.current !== null) return; // already polling
    const mid = currentMediaId;
    pollTimerRef.current = setInterval(async () => {
      try {
        const s = await getMediaStatus(mid);
        setStatus(s);
        if (s.available) {
          setCacheKey((k) => k + 1);
          setMediaReady(true);
          if (pollTimerRef.current !== null) {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
        }
      } catch {
        // ignore transient errors; keep polling
      }
    }, 2000);
  }

  function handleRefresh() {
    setCacheKey((k) => k + 1);
  }

  let hintText: string;
  if (status === null) {
    hintText = "Loading…";
  } else if (!status.has_url) {
    hintText = "Open your project on labs.google/flow so Flowboard can capture the image URL.";
  } else {
    hintText = "Fetching bytes from Google…";
  }

  // Blocks the three generation-flow buttons (Edit prompt, Regenerate,
  // New variant) while the LLM layer is mid-flight on this node — same
  // signal as the canvas-side .node-card--llm-busy treatment so the user
  // can't fire a duplicate dispatch via the detail panel either.
  const llmBusy =
    data?.autoPromptStatus === "pending"
    || data?.aiBriefStatus === "pending";

  function handleRegenerate() {
    if (!rfId || !data || llmBusy) return;
    // Carry forward the node's persisted setup so regenerate matches the
    // original generation. Without this we silently snap to LANDSCAPE / 1
    // variant — wrong for portrait/square shots, character refs (square),
    // and multi-variant batches.
    const aspectRatio =
      typeof data.aspectRatio === "string" ? data.aspectRatio : undefined;
    const variantCount =
      typeof data.variantCount === "number" && data.variantCount > 0
        ? data.variantCount
        : 1;

    // Critical: video nodes must dispatch with `kind: "video"` AND the
    // upstream source(s). Without `kind`, the store falls back to
    // gen_image — silently produces a still image, overwriting the
    // actual video result on the node.
    if (data.type === "video") {
      const upstreamEdge = edges.find((e) => e.target === rfId);
      const upstreamNode = upstreamEdge
        ? nodes.find((n) => n.id === upstreamEdge.source)
        : undefined;
      // Prefer the full variant list so batch i2v re-runs all N sources;
      // fall back to the singular mediaId for legacy single-source nodes.
      // Skip null placeholders from partial-batch upstreams.
      const sourceMediaIds: string[] = (
        upstreamNode?.data.mediaIds ??
        (upstreamNode?.data.mediaId ? [upstreamNode.data.mediaId] : [])
      ).filter((m): m is string => typeof m === "string" && m.length > 0);
      if (sourceMediaIds.length === 0) {
        useGenerationStore.setState({
          error: "Video re-gen needs an upstream image with rendered media.",
        });
        return;
      }
      const useMulti = sourceMediaIds.length > 1;
      dispatchGeneration(rfId, {
        prompt: data.prompt ?? "",
        kind: "video",
        sourceMediaId: useMulti ? undefined : sourceMediaIds[0],
        sourceMediaIds: useMulti ? sourceMediaIds : undefined,
        aspectRatio,
        variantCount: sourceMediaIds.length,
      });
      return;
    }
    dispatchGeneration(rfId, {
      prompt: data.prompt ?? "",
      aspectRatio,
      variantCount,
    });
  }

  function handleEditPrompt() {
    if (!rfId || !data || llmBusy) return;
    closeResultViewer();
    openGenerationDialog(rfId, data.prompt ?? "");
  }

  // Download the currently displayed variant. Same-origin /media/<id>
  // URL honours the `download` filename.
  function downloadMedia(mid: string, suffix: string) {
    if (!data) return;
    const safeTitle = ((data.title as string) || data.type).replace(
      /[^A-Za-z0-9_-]+/g,
      "_",
    );
    const ext = data.type === "video" ? "mp4" : "png";
    requestDownload([
      {
        kind: data.type === "video" ? "video" : "image",
        url: mediaUrl(mid),
        name: `${safeTitle}-${data.shortId}${suffix}.${ext}`,
        label: `#${data.shortId}`,
        nodeId: rfId ?? undefined,
      },
    ]);
  }

  // Download at the chosen resolution. "1K" = the current media as-is.
  // "2K" = upscale via Flow first, then download the upscaled result.
  async function handleDownloadAt(resolution: "1K" | "2K") {
    if (!data || !currentMediaId || upscaling) return;
    setDlOpen(false);
    if (resolution === "1K" || isVideo) {
      downloadMedia(currentMediaId, "");
      return;
    }
    const projectId = await useGenerationStore.getState().ensureProjectId();
    if (!projectId) {
      useGenerationStore.setState({ error: "Flow project chưa sẵn sàng." });
      return;
    }
    setUpscaling(true);
    try {
      const blob = await upscaleImage(currentMediaId, projectId, "2K");
      // Download the upscaled bytes directly.
      const safeTitle = ((data.title as string) || data.type).replace(
        /[^A-Za-z0-9_-]+/g,
        "_",
      );
      requestDownload([
        { kind: "image", blob, name: `${safeTitle}-${data.shortId}-2K.png`, label: `#${data.shortId} · 2K`, nodeId: rfId ?? undefined },
      ]);
    } catch (err) {
      useGenerationStore.setState({
        error:
          err instanceof Error
            ? `Upscale 2K thất bại: ${err.message}`
            : "Upscale 2K thất bại",
      });
    } finally {
      setUpscaling(false);
    }
  }

  return (
    <div
      className="result-viewer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeResultViewer();
      }}
    >
      <div
        className="result-viewer"
        role="dialog"
        aria-labelledby="result-viewer-title"
        aria-modal="true"
        ref={dialogRef}
      >
        {/* Left panel — media tile */}
        <div className="result-viewer__left">
          <div
            className="media-placeholder"
            role={mediaReady ? undefined : "img"}
            aria-label={mediaReady ? undefined : `${data.title} — media pending`}
            // Wheel-zoom + drag-pan for images. Video keeps native controls.
            onWheel={(e) => {
              if (isVideo || !mediaReady) return;
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
              setImgZoom((z) => {
                const next = Math.min(6, Math.max(1, z * factor));
                if (next === 1) setImgPan({ x: 0, y: 0 });
                return next;
              });
            }}
            onMouseDown={(e) => {
              if (isVideo || imgZoom <= 1) return;
              e.preventDefault();
              imgDragRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                panX: imgPan.x,
                panY: imgPan.y,
              };
            }}
            onMouseMove={(e) => {
              const st = imgDragRef.current;
              if (!st) return;
              setImgPan({
                x: st.panX + (e.clientX - st.startX),
                y: st.panY + (e.clientY - st.startY),
              });
            }}
            onMouseUp={() => {
              imgDragRef.current = null;
            }}
            onMouseLeave={() => {
              imgDragRef.current = null;
            }}
            onDoubleClick={() => {
              setImgZoom(1);
              setImgPan({ x: 0, y: 0 });
            }}
            style={
              !isVideo && imgZoom > 1
                ? { cursor: imgDragRef.current ? "grabbing" : "grab", overflow: "hidden" }
                : undefined
            }
          >
            {currentMediaId ? (
              <>
                {/* Single media element — always mounted so load/error fires once and
                    there's no flicker from mount/unmount on state flip. */}
                {isVideo ? (
                  <video
                    className="media-placeholder__video"
                    style={mediaReady ? undefined : { display: "none" }}
                    src={mediaUrl(currentMediaId) + cacheBust}
                    controls
                    preload="metadata"
                    onError={onImgError}
                    onLoadedData={onImgLoad}
                  />
                ) : (
                  <img
                    className="media-placeholder__img"
                    style={{
                      ...(mediaReady ? {} : { display: "none" }),
                      transform: `translate(${imgPan.x}px, ${imgPan.y}px) scale(${imgZoom})`,
                      transition: imgDragRef.current ? "none" : "transform 80ms ease",
                    }}
                    src={mediaUrl(currentMediaId) + cacheBust}
                    alt={data.title as string}
                    onError={onImgError}
                    onLoad={onImgLoad}
                    draggable={false}
                  />
                )}
                {/* Zoom indicator + reset — only when zoomed in */}
                {!isVideo && imgZoom > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setImgZoom(1);
                      setImgPan({ x: 0, y: 0 });
                    }}
                    style={{
                      position: "absolute",
                      top: 10,
                      right: 10,
                      zIndex: 3,
                      padding: "4px 10px",
                      borderRadius: 8,
                      background: "rgba(16, 16, 16, 0.8)",
                      border: "1px solid rgba(255,255,255,0.15)",
                      color: "#f5f5f5",
                      fontSize: 11,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                    title="Reset zoom (double-click)"
                  >
                    {Math.round(imgZoom * 100)}% ↺
                  </button>
                )}
                {!mediaReady && (
                  <div className="media-placeholder__content">
                    <span className="media-placeholder__icon" aria-hidden="true">
                      <NodeTypeIcon type={data.type} size={14} />
                    </span>
                    <span className="media-placeholder__title">{data.title}</span>
                    <span className="media-placeholder__id">media_id: {shortMediaId}</span>
                  </div>
                )}
              </>
            ) : slotError ? (
              // Blocked variant — Veo's safety classifier rejected this
              // specific clip while the rest of the batch rendered.
              // Show the exact filter reason so the user can decide
              // whether to retry, change inputs, or accept the loss.
              <div className="media-placeholder__content media-placeholder__content--blocked">
                <span className="media-placeholder__icon media-placeholder__icon--warn" aria-hidden="true">⚠</span>
                <span className="media-placeholder__title">Variant blocked</span>
                <span className="media-placeholder__error-code">{slotError}</span>
                <span className="media-placeholder__error-hint">
                  This variant was rejected by Google&apos;s safety filter. The
                  other variants in this batch rendered normally — try
                  re-running just this slot, or tweak the upstream image /
                  prompt to avoid the trigger.
                </span>
              </div>
            ) : (
              <div className="media-placeholder__content">
                <span className="media-placeholder__icon" aria-hidden="true">
                  <NodeTypeIcon type={data.type} size={14} />
                </span>
                <span className="media-placeholder__title">{data.title}</span>
                <span className="media-placeholder__id">media_id: {shortMediaId}</span>
              </div>
            )}
          </div>

          {currentMediaId && !mediaReady && (
            <p className="media-placeholder__hint">{hintText}</p>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {currentMediaId && (
              <button className="media-placeholder__refresh" onClick={handleRefresh}>
                Refresh
              </button>
            )}
            {/* Variant switcher — chips for each slot. Blocked slots
                get a warning treatment + tooltip with the error code so
                the user can scan the strip and see at a glance which
                variants succeeded vs failed. */}
            {mediaIds.length > 0 && (
              <div className="variant-switcher" role="group" aria-label="Variant selection">
                {mediaIds.map((_id, idx) => {
                  const chipError = data?.slotErrors?.[idx] ?? null;
                  const blocked = chipError !== null && chipError !== undefined;
                  return (
                    <button
                      key={idx}
                      className={`variant-switcher__chip${idx === activeIdx ? " variant-switcher__chip--active" : ""}${blocked ? " variant-switcher__chip--blocked" : ""}`}
                      onClick={() => setActiveIdx(idx)}
                      aria-label={blocked ? `Variant ${idx + 1} — blocked: ${chipError}` : `Variant ${idx + 1}`}
                      title={blocked ? `Blocked: ${chipError}` : undefined}
                      aria-pressed={idx === activeIdx}
                    >
                      {blocked ? "⚠" : idx + 1}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right panel — metadata */}
        <div className="result-viewer__right">
          <div className="result-viewer__status-pill">Rendered</div>

          <h2 id="result-viewer-title" className="result-viewer__node-title">
            {data.title}
          </h2>
          <span className="result-viewer__node-id">#{data.shortId}</span>

          <hr className="result-viewer__divider" />

          <span className="result-viewer__section-label">PROMPT</span>
          <p className="result-viewer__prompt">{data.prompt ?? "(no prompt)"}</p>
          <button
            className="result-viewer__edit-prompt"
            onClick={handleEditPrompt}
            disabled={llmBusy}
            title={llmBusy ? "Backend is composing — try again in a moment" : undefined}
          >
            Edit prompt →
          </button>

          {refSourceNodes.length > 0 && (
            <>
              <hr className="result-viewer__divider" />
              <span className="result-viewer__section-label">
                SOURCE REFERENCES ({refSourceNodes.length})
              </span>
              <div className="ref-source-row">
                {refSourceNodes.map((r) => (
                  <div
                    key={r.node.id}
                    className="ref-source-chip"
                    title={
                      r.variantIdx !== null
                        ? `${r.node.data.title} — variant ${r.variantIdx + 1}`
                        : r.node.data.title
                    }
                  >
                    <img
                      className="ref-source-chip__img"
                      src={mediaUrl(r.mediaId)}
                      alt={r.node.data.title}
                    />
                    {r.variantIdx !== null && (
                      <span className="ref-source-chip__variant">
                        v{r.variantIdx + 1}
                      </span>
                    )}
                    <span className="ref-source-chip__id">
                      #{r.node.data.shortId}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          <hr className="result-viewer__divider" />

          <span className="result-viewer__section-label">METADATA</span>
          <dl className="result-viewer__metadata-grid">
            <dt>model</dt>
            <dd>
              {metadataModel.isBadge ? (
                <span className="model-badge">{metadataModel.label}</span>
              ) : (
                metadataModel.label
              )}
            </dd>
            {data?.type === "character" && countryLabel(data.charCountry) && (
              <>
                <dt>country</dt>
                <dd>
                  <span className="model-badge">{countryLabel(data.charCountry)}</span>
                </dd>
              </>
            )}
            {data?.type === "character" && vibeLabel(data.charVibe) && (
              <>
                <dt>vibe</dt>
                <dd>
                  <span className="model-badge">{vibeLabel(data.charVibe)}</span>
                </dd>
              </>
            )}
            <dt>aspect</dt>
            <dd>{formatAspectRatio(data?.aspectRatio)}</dd>
            <dt>time</dt>
            <dd>{formatRelativeTime(data?.renderedAt)}</dd>
          </dl>

          <div className="result-viewer__actions">
            {llmBusy && (
              // Inline busy banner explains why the action buttons are
              // disabled — without this the disabled state looks like a bug.
              <div className="result-viewer__busy-banner" role="status">
                <span className="node-header__llm-spinner" aria-hidden="true" />
                {data?.autoPromptStatus === "pending"
                  ? "Composing prompt — actions disabled until done"
                  : "Analyzing image — actions disabled until done"}
              </div>
            )}
            <button
              className="result-viewer__btn"
              onClick={() => setEditorTool("prompt")}
              disabled={!currentMediaId || isVideo}
              title={isVideo ? "Image editing only" : "Edit this image with an AI prompt"}
            >
              <IconSparkles size={13} /> AI edit
            </button>
            <button
              className="result-viewer__btn"
              onClick={() => setEditorTool("crop")}
              disabled={!currentMediaId || isVideo}
              title={isVideo ? "Image editing only" : "Crop & flip this image"}
            >
              <IconCrop size={13} /> Crop & Flip
            </button>
            {/* Download — dropdown to pick resolution (1K gốc / 2K upscale).
                Video has no upscale, so it downloads directly. */}
            {isVideo ? (
              <button
                className="result-viewer__btn"
                onClick={() => downloadMedia(currentMediaId!, "")}
                disabled={!currentMediaId}
                title="Download"
              >
                <IconDownload size={13} /> Download
              </button>
            ) : (
              <div style={{ position: "relative" }}>
                <button
                  className="result-viewer__btn"
                  style={{ width: "100%" }}
                  onClick={() => setDlOpen((o) => !o)}
                  disabled={!currentMediaId || upscaling}
                >
                  {upscaling ? <IconSpinner size={13} /> : <IconDownload size={13} />}
                  {upscaling ? " Upscaling 2K…" : " Download "}
                  {!upscaling && <span style={{ opacity: 0.7 }}>⌄</span>}
                </button>
                {dlOpen && !upscaling && (
                  <div
                    style={{
                      position: "absolute",
                      bottom: "calc(100% + 6px)",
                      left: 0,
                      right: 0,
                      background: "var(--surface-1, #1a1a1a)",
                      border: "1px solid rgba(255,255,255,0.1)",
                      borderRadius: 10,
                      padding: 5,
                      boxShadow: "0 10px 28px rgba(0,0,0,0.5)",
                      zIndex: 5,
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                    }}
                  >
                    <button
                      className="result-viewer__btn"
                      onClick={() => void handleDownloadAt("1K")}
                    >
                      Tải 1K (gốc)
                    </button>
                    <button
                      className="result-viewer__btn"
                      onClick={() => void handleDownloadAt("2K")}
                    >
                      Tải 2K (nâng cấp · ~10s)
                    </button>
                  </div>
                )}
              </div>
            )}
            <button
              className="result-viewer__btn"
              onClick={handleRegenerate}
              disabled={llmBusy}
              title={llmBusy ? "Backend is busy on this node — try again in a moment" : "Generate this image again"}
            >
              <IconRefresh size={13} /> Re-generate
            </button>
          </div>
        </div>

        {/* Footer hint */}
        <div className="result-viewer__footer-hint">
          esc close · ←/→ variants
        </div>

        {/* Close button */}
        <button
          className="result-viewer__close"
          onClick={closeResultViewer}
          aria-label="Close result viewer"
        >
          ×
        </button>
      </div>

      {/* Full-screen image editor — opened by AI edit / Crop & Flip */}
      {editorTool && rfId && currentMediaId && (
        <ImageEditModal
          rfId={rfId}
          mediaId={currentMediaId}
          initialTool={editorTool}
          onClose={() => setEditorTool(null)}
        />
      )}
    </div>
  );
}
