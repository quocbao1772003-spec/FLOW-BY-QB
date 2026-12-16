import { useCallback, useEffect, useRef, useState } from "react";
import { requestDownload } from "../store/download";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useBoardStore, type FlowboardNodeData, type FlowNode } from "../store/board";
import { useGenerationStore } from "../store/generation";
import {
  useSettingsStore,
  OMNI_FLASH_DURATIONS,
  imageModelChipOptions,
  AUTO_MODEL,
  AUTO_CHIP_OPTION,
  type ImageModelPick,
  type OmniFlashDuration,
} from "../store/settings";
import { useHasOpenAiKey, useOpenAiModels } from "../store/openaiKey";
import { enhancePrompt, mediaUrl, thumbUrl, patchEdge, patchNode, uploadImage, uploadImageFromUrl } from "../api/client";
import { useReferencesStore } from "../store/references";
import { ChipSelect } from "../components/ChipSelect";
import {
  normaliseStoryboardGrid,
  resolveStoryboardLayout,
} from "../lib/storyboardPrompt";
import { ImageNodeToolbar } from "./ImageNodeToolbar";
import { MediaPickerModal } from "../components/MediaPickerModal";
import { ImageEditModal } from "../components/ImageEditModal";
import {
  MentionAutocomplete,
  type MentionAutocompleteHandle,
  type MentionNode,
} from "../components/MentionAutocomplete";
import {
  NodeTypeIcon,
  IconPlay,
  IconRefresh,
  IconDownload,
  IconReplace,
  IconSparkles,
} from "./icons";
import { IMAGE_ACCEPT } from "../lib/imageFiles";

const STATUS_COLOR: Record<string, string> = {
  idle: "transparent",
  queued: "rgba(245, 179, 1, 0.6)",
  running: "var(--accent)",
  done: "rgba(110, 231, 183, 0.8)",
  error: "#ef4444",
};

function StatusStrip({ status }: { status?: string }) {
  const color = STATUS_COLOR[status ?? "idle"] ?? "transparent";
  const isRunning = status === "running";
  return (
    <div
      className={isRunning ? "status-strip status-strip--running" : "status-strip"}
      style={{ background: color }}
    />
  );
}

const ACCEPT_MIME = IMAGE_ACCEPT;

function BriefHint({ data }: { data: FlowboardNodeData }) {
  if (data.autoPromptStatus === "pending") {
    return <p className="brief-hint brief-hint--pending">✨ Composing prompt…</p>;
  }
  if (data.aiBriefStatus === "pending") {
    return <p className="brief-hint brief-hint--pending">✨ Analyzing…</p>;
  }
  if (data.aiBrief) {
    return <p className="brief-hint" title={data.aiBrief}>✨ {data.aiBrief}</p>;
  }
  return null;
}

/**
 * True while the LLM layer is doing work on this node — composing an
 * auto-prompt or describing media for an aiBrief. Used to add a busy
 * treatment + disable Generate so the user can't double-fire.
 */
function isLLMBusy(data: FlowboardNodeData): boolean {
  return (
    data.autoPromptStatus === "pending"
    || data.aiBriefStatus === "pending"
  );
}

function CharacterBody({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  const mediaId = data.mediaId;
  const isProcessing = data.status === "queued" || data.status === "running";
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  function persistMedia(newMediaId: string, aspectRatio?: string) {
    const renderedAt = new Date().toISOString();
    useBoardStore.getState().updateNodeData(rfId, {
      renderedAt,
      mediaId: newMediaId,
      status: "done",
      aiBrief: undefined,
      aspectRatio,
    });
    const dbId = parseInt(rfId, 10);
    if (!isNaN(dbId)) {
      // Backend merges `data`, so we only need to send the deltas.
      // `null` is the explicit "clear this key" sentinel — undefined
      // gets dropped by JSON.stringify and would leave the stale brief
      // in place after the merge.
      patchNode(dbId, {
        status: "done",
        data: {
          mediaId: newMediaId,
          aiBrief: null,
          aspectRatio,
          renderedAt,
        },
      }).catch(() => {});
    }
    // Vision auto-analysis on upload/replace is DISABLED — see
    // src/api/autoBrief.ts for how to restore it.
  }

  // Returns whether the upload landed — the media picker keeps itself open
  // on `false` so the error message stays readable.
  async function uploadOwn(file: File): Promise<boolean> {
    setError(null);
    setUploading(true);
    try {
      const projectId = await useGenerationStore.getState().ensureProjectId();
      if (!projectId) {
        setError("no project");
        return false;
      }
      const dbId = parseInt(rfId, 10);
      const resp = await uploadImage(file, projectId, isNaN(dbId) ? undefined : dbId);
      persistMedia(resp.media_id, resp.aspect_ratio);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "upload failed");
      return false;
    } finally {
      setUploading(false);
    }
  }

  function onPick() {
    setPickerOpen(true);
  }

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) uploadOwn(f);
    e.target.value = "";
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) uploadOwn(f);
  }

  function onDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!dragOver) setDragOver(true);
  }

  function onDragLeave(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  }

  function openGenerate() {
    useGenerationStore.getState().openGenerationDialog(rfId, data.prompt ?? "");
  }

  // Replace / Upload both open the media picker: pick something already
  // in the library (instant — the media id is reused as-is) or bring a
  // new file in from the right-hand panel.
  const mediaPicker = pickerOpen ? (
    <MediaPickerModal
      uploading={uploading}
      currentMediaId={mediaId}
      onClose={() => setPickerOpen(false)}
      onPickExisting={(pickedId, aspect) => {
        setPickerOpen(false);
        persistMedia(pickedId, aspect);
      }}
      onUploadFile={uploadOwn}
    />
  ) : null;

  // Filled state — show the avatar circle. Drag-drop on the avatar replaces it.
  if (mediaId) {
    return (
      <div
        className="node-body node-body--character"
        onDrop={onDrop}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
      >
        <div
          className={`character-avatar${dragOver ? " character-avatar--over" : ""}${uploading ? " character-avatar--uploading" : ""}`}
          onClick={onPick}
          role="button"
          aria-label="Replace character image"
          tabIndex={0}
        >
          <img
            className="character-avatar__img"
            src={thumbUrl(mediaId, 480)}
            alt={data.title}
          />
          {uploading && <span className="character-drop__overlay">…</span>}
        </div>
        <BriefHint data={data} />
        <button
          type="button"
          className="visual-asset__action"
          onClick={(e) => {
            e.stopPropagation();
            saveTileToLibrary({
              mediaId,
              nodeType: data.type,
              data,
            });
          }}
          title="Save this character to the library"
          aria-label="Save to library"
        >
          ★ Save
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPT_MIME}
          style={{ display: "none" }}
          onChange={onChange}
        />
        {mediaPicker}
        {error && <p className="character-drop__error" role="alert">{error}</p>}
      </div>
    );
  }

  // Empty state — compact action row (no oversized placeholder), but the
  // whole body still accepts drag-drop.
  return (
    <div
      className="node-body node-body--character"
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
    >
      <div
        className={`character-empty${dragOver ? " character-empty--over" : ""}${isProcessing ? " character-empty--processing" : ""}`}
      >
        {isProcessing ? (
          <span className="visual-asset__hint">Generating…</span>
        ) : dragOver ? (
          <span className="visual-asset__hint">Drop image</span>
        ) : (
          <>
            <button
              type="button"
              className="visual-asset__action"
              onClick={onPick}
              disabled={uploading}
            >
              {uploading ? "Uploading…" : "Upload"}
            </button>
            <button
              type="button"
              className="visual-asset__action"
              onClick={openGenerate}
              disabled={uploading}
            >
              Generate
            </button>
          </>
        )}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_MIME}
        style={{ display: "none" }}
        onChange={onChange}
      />
      {mediaPicker}
        {error && <p className="character-drop__error" role="alert">{error}</p>}
    </div>
  );
}

// ── Reference-library save helpers ────────────────────────────────────────
//
// Maps a FlowboardNodeData.type → the `kind` enum stored on a Reference
// row. Storyboard nodes are containers — each saved tile is one *shot*
// of the board, so we use the "storyboard_shot" kind there to leave
// room for shot-specific UX in the library later (e.g. surfacing the
// shot index, or grouping by parent storyboard).
type ReferenceKind = "image" | "character" | "visual_asset" | "storyboard_shot";

function referenceKindFor(nodeType: string): ReferenceKind {
  if (nodeType === "Storyboard") return "storyboard_shot";
  if (nodeType === "character") return "character";
  if (nodeType === "visual_asset") return "visual_asset";
  return "image";
}

/** Fire-and-forget save of a tile's media into the reference library.
 * Errors surface via useReferencesStore.error; UI doesn't need to
 * await for the save to succeed before letting the user keep working. */
function saveTileToLibrary(opts: {
  mediaId: string;
  nodeType: string;
  data: FlowboardNodeData;
}) {
  const { mediaId, nodeType, data } = opts;
  const label =
    typeof data.aiBrief === "string" && data.aiBrief.trim().length > 0
      ? data.aiBrief.slice(0, 80)
      : `#${data.shortId}`;
  void useReferencesStore.getState().save({
    media_id: mediaId,
    kind: referenceKindFor(nodeType),
    ai_brief: typeof data.aiBrief === "string" ? data.aiBrief : null,
    aspect_ratio: typeof data.aspectRatio === "string" ? data.aspectRatio : null,
    label,
    source_board_id: useBoardStore.getState().boardId ?? null,
    source_node_short_id:
      typeof data.shortId === "string" ? data.shortId : null,
  });
}

// Render a prompt string with @-mention tokens (`@Name #shortId`) shown
// as colored pills. Used in the node's read-only prompt display so tags
// stay highlighted while the editable textarea stays plain (the highlight
// overlay drifts under canvas scale, so we only colorize the static view).
const PROMPT_TAG_RE = /@[^@\n#]+?\s?#[A-Za-z0-9_-]+/g;
function renderPromptWithTags(text: string): React.ReactNode {
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  PROMPT_TAG_RE.lastIndex = 0;
  let i = 0;
  while ((m = PROMPT_TAG_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <span key={`t${i++}`} className="prompt-tag-pill">
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// Resolve the prompt an Image node should generate with. Priority:
//   1. The node's own typed prompt.
//   2. Text from a connected Assistant (assistantResponse) / Prompt / Note.
// Returns null when no prompt source exists — the caller blocks gen.
export function resolveImagePrompt(rfId: string, ownPrompt: string): string | null {
  const own = (ownPrompt ?? "").trim();
  if (own) return own;
  const { nodes, edges } = useBoardStore.getState();
  const upstream = edges
    .filter((e) => e.target === rfId)
    .map((e) => nodes.find((n) => n.id === e.source))
    .filter((n): n is NonNullable<typeof n> => Boolean(n));
  for (const n of upstream) {
    if (n.data.type === "assistant") {
      const r = (n.data.assistantResponse as string | undefined)?.trim();
      if (r) return r;
    }
    if (n.data.type === "prompt" || n.data.type === "note") {
      const p = (n.data.prompt as string | undefined)?.trim();
      if (p) return p;
    }
  }
  return null;
}

const MAX_IMG_RETRIES = 5;

function tileCountFor(data: FlowboardNodeData): number {
  const fromVariants = data.variantCount;
  const fromMedia = data.mediaIds?.length;
  const n = fromVariants && fromVariants > 0 ? fromVariants : fromMedia ?? 1;
  return Math.max(1, Math.min(n, 4));
}

function ImageTile({
  rfId,
  mediaId,
  isProcessing,
  alt,
  onClick,
  onUseAsRef,
  onSaveToLibrary,
}: {
  rfId: string;
  mediaId: string | undefined;
  isProcessing: boolean;
  alt: string;
  onClick?: () => void;
  /** When provided, render an overlay button on hover that pins this
   * variant to a downstream edge and triggers Generate on the target.
   * The parent only sets this when the node has multi-variant output
   * AND has a downstream image/video target — keeps the affordance
   * scoped to cases where it actually does something. */
  onUseAsRef?: () => void;
  /** When provided, render a "★" overlay (top-right corner, opposite
   * the "Use →" affordance) that snapshots this tile's media + aiBrief
   * into the cross-board reference library. Parents only pass this when
   * the tile has a real mediaId — saving a placeholder makes no sense. */
  onSaveToLibrary?: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLoaded(false);
    setAttempt(0);
    return () => {
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [mediaId, rfId]);

  if (!mediaId) {
    return (
      <div
        className={`thumbnail-tile${isProcessing ? " thumbnail-tile--processing" : ""}`}
        aria-hidden="true"
      >
        <span className="thumbnail-tile__icon">▣</span>
      </div>
    );
  }

  const givenUp = attempt >= MAX_IMG_RETRIES;
  const src = attempt > 0 ? `${thumbUrl(mediaId, 800)}&retry=${attempt}` : thumbUrl(mediaId, 800);
  const cls =
    `thumbnail-tile thumbnail-tile--filled` +
    (onClick ? " thumbnail-tile--clickable" : "");

  return (
    <div
      className={cls}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? `Open variant ${alt}` : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!onClick) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
    >
      {!loaded && (
        <div className="thumbnail-tile__placeholder" aria-hidden="true" />
      )}
      {!givenUp && (
        <img
          key={attempt}
          className="thumbnail-tile__img"
          src={src}
          alt={alt}
          style={loaded ? undefined : { display: "none" }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            retryTimerRef.current = setTimeout(() => {
              setAttempt((a) => a + 1);
            }, 2000);
          }}
        />
      )}
      {onUseAsRef && (
        // Overlay action — visible on hover via CSS. Stops propagation
        // so clicking the chip doesn't also trigger the tile's
        // openResultViewer. Title doubles as accessible label.
        <button
          type="button"
          className="thumbnail-tile__use-btn"
          onClick={(e) => {
            e.stopPropagation();
            onUseAsRef();
          }}
          title="Use this variant as the reference for a downstream node"
          aria-label="Use this variant as reference"
        >
          Use →
        </button>
      )}
      {onSaveToLibrary && (
        // ★ overlay — top-right corner, opposite the "Use →" chip in
        // the bottom-right. Fire-and-forget save into the cross-board
        // reference library. Same stopPropagation pattern so clicking
        // the star doesn't also open the result viewer.
        <button
          type="button"
          className="thumbnail-tile__save-btn"
          onClick={(e) => {
            e.stopPropagation();
            onSaveToLibrary();
          }}
          title="Save this variant to the library"
          aria-label="Save to library"
        >
          ★
        </button>
      )}
    </div>
  );
}

// ── Variant-click → bind upstream variant to a downstream edge ───────────
//
// Workflow: user clicks "Use →" on a specific variant tile of an
// upstream multi-variant node. We find the downstream image/video
// targets connected to it, pin the chosen variant index on the right
// edge (PATCH /api/edges/{id}), refresh the local edge.data so the
// `v{N+1}` chip surfaces immediately, and then dispatch Generate on
// the target. One click → one pinned ref → one Flow API call.
//
// Multi-target case: when the upstream has 2+ outgoing edges to gen
// targets, we surface a small picker so the user disambiguates which
// downstream this variant should feed.

interface VariantTarget {
  edgeId: string;
  targetRfId: string;
  title: string;
  kind: "image" | "video";
  hasPrompt: boolean;
}

interface VariantPickerState {
  variantIdx: number;
  targets: VariantTarget[];
}

function collectGenTargets(srcRfId: string): VariantTarget[] {
  const { nodes, edges } = useBoardStore.getState();
  const out: VariantTarget[] = [];
  for (const e of edges) {
    if (e.source !== srcRfId) continue;
    const t = nodes.find((n) => n.id === e.target);
    if (!t) continue;
    if (t.data.type !== "image" && t.data.type !== "video") continue;
    out.push({
      edgeId: e.id,
      targetRfId: t.id,
      title: t.data.title || `#${t.data.shortId}`,
      kind: t.data.type as "image" | "video",
      hasPrompt: typeof t.data.prompt === "string" && t.data.prompt.trim().length > 0,
    });
  }
  return out;
}

async function applyVariantToTarget(variantIdx: number, target: VariantTarget) {
  const edgeDbId = parseInt(target.edgeId, 10);
  if (!isNaN(edgeDbId)) {
    try {
      const updated = await patchEdge(edgeDbId, {
        source_variant_idx: variantIdx,
      });
      useBoardStore.getState().updateEdgeData(target.edgeId, {
        sourceVariantIdx: updated.source_variant_idx,
      });
    } catch (err) {
      useGenerationStore.setState({
        error: `Couldn't pin variant: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  }
  // If the target doesn't have a prompt yet, we open the GenerationDialog
  // instead of dispatching blind — the dialog gives the user the
  // auto-prompt path or a place to type. The pin we just persisted will
  // apply to whichever Generate is fired from the dialog.
  const targetNode = useBoardStore
    .getState()
    .nodes.find((n) => n.id === target.targetRfId);
  if (!targetNode) return;
  const prompt = (targetNode.data.prompt ?? "").trim();
  if (!prompt) {
    useGenerationStore.getState().openGenerationDialog(target.targetRfId, "");
    return;
  }
  await useGenerationStore.getState().dispatchGeneration(target.targetRfId, {
    prompt,
    kind: target.kind,
    aspectRatio: targetNode.data.aspectRatio,
    variantCount: targetNode.data.variantCount,
  });
}

function VariantPicker({
  state,
  onPick,
  onCancel,
}: {
  state: VariantPickerState;
  onPick(target: VariantTarget): void;
  onCancel(): void;
}) {
  return (
    <div className="variant-picker" role="dialog" aria-label="Pick downstream target">
      <div className="variant-picker__heading">
        Use variant v{state.variantIdx + 1} for:
      </div>
      <ul className="variant-picker__list">
        {state.targets.map((t) => (
          <li key={t.edgeId}>
            <button
              type="button"
              className="variant-picker__btn"
              onClick={() => onPick(t)}
            >
              {t.title}
              <span className="variant-picker__kind">
                {t.kind === "video" ? "video" : "image"}
                {!t.hasPrompt ? " · empty" : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="variant-picker__cancel"
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  );
}

function ImageBody({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  const tileCount = tileCountFor(data);
  const ids = data.mediaIds ?? (data.mediaId ? [data.mediaId] : []);
  const hasMedia = ids.length > 0;
  const isProcessing = data.status === "queued" || data.status === "running";

  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  // Variant-picker state for the multi-downstream "Use →" flow. MUST be
  // declared above the empty-state early-return below — Rules of Hooks
  // require the same call order on every render, and the empty/filled
  // branches change which JSX renders but not which hooks run.
  const [picker, setPicker] = useState<VariantPickerState | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  function persistMedia(newMediaId: string, aspectRatio?: string) {
    const renderedAt = new Date().toISOString();
    useBoardStore.getState().updateNodeData(rfId, {
      renderedAt,
      mediaId: newMediaId,
      mediaIds: undefined,
      variantCount: 1,
      status: "done",
      aiBrief: undefined,
      aspectRatio,
    });
    const dbId = parseInt(rfId, 10);
    if (!isNaN(dbId)) {
      // Backend merges `data`. `null` is the explicit "delete this key"
      // sentinel — used here to drop stale variant arrays + cached brief
      // when the user replaces a generated set with a single uploaded image.
      patchNode(dbId, {
        status: "done",
        data: {
          mediaId: newMediaId,
          mediaIds: null,
          variantCount: 1,
          aiBrief: null,
          aspectRatio,
          renderedAt,
        },
      }).catch(() => {});
    }
  }

  // Returns whether the upload landed — the media picker keeps itself open
  // on `false` so the error message stays readable.
  async function uploadOwn(file: File): Promise<boolean> {
    setError(null);
    setUploading(true);
    try {
      const projectId = await useGenerationStore.getState().ensureProjectId();
      if (!projectId) {
        setError("no project");
        return false;
      }
      const dbId = parseInt(rfId, 10);
      const resp = await uploadImage(file, projectId, isNaN(dbId) ? undefined : dbId);
      persistMedia(resp.media_id, resp.aspect_ratio);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "upload failed");
      return false;
    } finally {
      setUploading(false);
    }
  }

  function onPick() {
    setPickerOpen(true);
  }

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) uploadOwn(f);
    e.target.value = "";
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) uploadOwn(f);
  }

  function onDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!dragOver) setDragOver(true);
  }

  function onDragLeave(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  }

  function openGenerate() {
    useGenerationStore.getState().openGenerationDialog(rfId, data.prompt ?? "");
  }

  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept={ACCEPT_MIME}
      style={{ display: "none" }}
      onChange={onChange}
    />
  );

  // Replace / Upload both open the media picker: pick something already
  // in the library (instant — the media id is reused as-is) or bring a
  // new file in from the right-hand panel.
  const mediaPicker = pickerOpen ? (
    <MediaPickerModal
      uploading={uploading}
      currentMediaId={ids[0] ?? undefined}
      onClose={() => setPickerOpen(false)}
      onPickExisting={(pickedId, aspect) => {
        setPickerOpen(false);
        persistMedia(pickedId, aspect);
      }}
      onUploadFile={uploadOwn}
    />
  ) : null;

  // Empty state — same action-bar UX as character/visual_asset so users
  // can drop a reference image directly onto an image node instead of
  // having to wire one up via a separate visual_asset node.
  if (!hasMedia && !isProcessing) {
    return (
      <div
        className="node-body node-body--image"
        onDrop={onDrop}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
      >
        <div className={`character-empty${dragOver ? " character-empty--over" : ""}`}>
          {dragOver ? (
            <span className="visual-asset__hint">Drop image</span>
          ) : (
            <>
              <button
                type="button"
                className="visual-asset__action"
                onClick={onPick}
                disabled={uploading}
              >
                {uploading ? "Uploading…" : "Upload"}
              </button>
              <button
                type="button"
                className="visual-asset__action"
                onClick={openGenerate}
                disabled={uploading}
              >
                Generate
              </button>
            </>
          )}
        </div>
        <BriefHint data={data} />
        {hiddenFileInput}
        {mediaPicker}
        {error && <p className="character-drop__error" role="alert">{error}</p>}
      </div>
    );
  }

  // Variant-click flow: when this node is multi-variant AND has a
  // downstream image/video target, each tile gets a "Use →" overlay
  // button. Clicking it pins this variant on the appropriate edge and
  // dispatches Generate on the target. See `applyVariantToTarget` above.
  const isMultiVariant = ids.length >= 2;

  function onUseVariantClick(variantIdx: number) {
    const targets = collectGenTargets(rfId);
    if (targets.length === 0) {
      useGenerationStore.setState({
        error: "Connect this image to a downstream image/video target first.",
      });
      return;
    }
    if (targets.length === 1) {
      void applyVariantToTarget(variantIdx, targets[0]);
      return;
    }
    setPicker({ variantIdx, targets });
  }

  const tiles: JSX.Element[] = [];
  for (let i = 0; i < tileCount; i++) {
    const rawMid = ids[i];
    const mid = typeof rawMid === "string" && rawMid ? rawMid : undefined;
    // Click a tile → open viewer at that variant. The "Use →" overlay
    // (when present) is a separate action handled by onUseAsRef.
    const onClick = mid
      ? () => useGenerationStore.getState().openResultViewer(rfId, i)
      : undefined;
    tiles.push(
      <ImageTile
        key={i}
        rfId={rfId}
        mediaId={mid}
        isProcessing={isProcessing && !mid}
        alt={data.title}
        onClick={onClick}
        onUseAsRef={
          isMultiVariant && mid && !isProcessing
            ? () => onUseVariantClick(i)
            : undefined
        }
        onSaveToLibrary={
          mid
            ? () =>
                saveTileToLibrary({
                  mediaId: mid,
                  nodeType: data.type,
                  data,
                })
            : undefined
        }
      />
    );
  }

  // Tile aspect follows the node's generated/selected aspect ratio so a
  // 1:1 gen renders a square node, 9:16 renders portrait, etc. Fed into
  // CSS via a custom property (defaults to 16/9 when unknown).
  const tileAspect =
    data.aspectRatio === "IMAGE_ASPECT_RATIO_SQUARE"
      ? "1 / 1"
      : data.aspectRatio === "IMAGE_ASPECT_RATIO_PORTRAIT"
        ? "9 / 16"
        : data.aspectRatio === "IMAGE_ASPECT_RATIO_PORTRAIT_THREE_FOUR"
          ? "3 / 4"
          : data.aspectRatio === "IMAGE_ASPECT_RATIO_LANDSCAPE_FOUR_THREE"
            ? "4 / 3"
            : "16 / 9";

  return (
    <div
      className={`node-body node-body--image${dragOver ? " node-body--image--over" : ""}`}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
    >
      <div
        className={`thumbnail-grid thumbnail-grid--${tileCount}`}
        // position:relative so the Replace button pins to the IMAGE
        // area's bottom-left (it used to anchor to the whole body and
        // bled over the prompt line below).
        style={{ "--tile-aspect": tileAspect, position: "relative" } as React.CSSProperties}
      >
        {tiles}
        {hasMedia && !isProcessing && (
          <button
            type="button"
            className="image-replace-btn nodrag"
            onClick={(e) => { e.stopPropagation(); onPick(); }}
            disabled={uploading}
            style={{
              position: "absolute",
              bottom: 10,
              left: 10,
              zIndex: 2,
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 12px",
              background: "rgba(16, 16, 16, 0.85)",
              color: "#f5f5f5",
              border: "1px solid rgba(255, 255, 255, 0.15)",
              borderRadius: 8,
              fontSize: 12,
              cursor: uploading ? "not-allowed" : "pointer",
              fontFamily: "inherit",
              backdropFilter: "blur(8px)",
            }}
          >
            <IconReplace size={12} /> {uploading ? "Uploading…" : "Replace"}
          </button>
        )}
      </div>
      {picker && (
        <VariantPicker
          state={picker}
          onPick={(target) => {
            void applyVariantToTarget(picker.variantIdx, target);
            setPicker(null);
          }}
          onCancel={() => setPicker(null)}
        />
      )}
      <BriefHint data={data} />
      {hiddenFileInput}
      {mediaPicker}
        {error && <p className="character-drop__error" role="alert">{error}</p>}
    </div>
  );
}

const MAX_VIDEO_RETRIES = 5;

function VideoTile({
  mediaId,
  posterMediaId,
  isProcessing,
  isError,
  slotError,
  alt,
  onClick,
}: {
  mediaId: string | undefined;
  // Upstream image's mediaId — used as the static poster so the tile
  // shows the source-image framing (subject centered, just like the
  // image-tile preview) instead of the video's frame-0 which often
  // catches a setup beat (ceiling, empty room) before the subject is
  // composed in.
  posterMediaId?: string | undefined;
  isProcessing: boolean;
  isError: boolean;
  // Per-slot error code (e.g. "PUBLIC_ERROR_UNSAFE_GENERATION") when
  // this specific variant got blocked by Veo's safety classifier. Only
  // surfaced for the partial-batch case so the tile can render a
  // distinctive ⚠ + tooltip instead of the generic empty placeholder.
  slotError?: string | null;
  alt: string;
  onClick?: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLoaded(false);
    setAttempt(0);
    return () => {
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [mediaId]);

  const blockedTitle = slotError
    ? `Variant blocked: ${slotError} — click for details`
    : undefined;

  const placeholder = (
    <div
      className={`video-placeholder${isProcessing ? " video-placeholder--processing" : ""}${isError ? " video-placeholder--error" : ""}${slotError ? " video-placeholder--blocked" : ""}`}
      aria-hidden="true"
      title={blockedTitle}
    >
      {slotError ? (
        <>
          <span className="video-blocked-icon">⚠</span>
          <span className="video-blocked-label">Blocked</span>
        </>
      ) : (
        <>
          <span className="video-play">▶</span>
          <span className="video-duration">0:00</span>
        </>
      )}
    </div>
  );

  if (!mediaId) {
    // Pending / failed tile — just the placeholder. When `slotError` is
    // set the placeholder swaps to the warning treatment above. We
    // still attach onClick so the user can click through to the
    // detail viewer to read the full error.
    const cls = `video-tile${slotError ? " video-tile--blocked" : ""}${onClick ? " video-tile--clickable" : ""}`;
    return (
      <div
        className={cls}
        role={onClick ? "button" : undefined}
        tabIndex={onClick ? 0 : undefined}
        aria-label={blockedTitle ?? (onClick ? `Open variant ${alt}` : undefined)}
        title={blockedTitle}
        onClick={onClick}
        onKeyDown={(e) => {
          if (!onClick) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick();
          }
        }}
      >
        {placeholder}
      </div>
    );
  }

  const givenUp = attempt >= MAX_VIDEO_RETRIES;
  const src = attempt > 0 ? `${mediaUrl(mediaId)}?retry=${attempt}` : mediaUrl(mediaId);
  const cls =
    `video-tile video-tile--filled` +
    (onClick ? " video-tile--clickable" : "");

  return (
    <div
      className={cls}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? `Open variant ${alt}` : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!onClick) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
    >
      {!loaded && placeholder}
      {!givenUp && posterMediaId ? (
        // Thumbnail = static poster image (the upstream i2v source).
        // Mounting a <video> here decodes frame 0 in Chrome and
        // overrides the poster attribute, which is what made every
        // tile display the video's setup beat (often empty ceiling)
        // instead of the subject-centered framing. The full video
        // with controls plays in the ResultViewer modal — clicking
        // a tile already routes there.
        <img
          key={`poster-${attempt}`}
          className="video-tile__poster"
          src={thumbUrl(posterMediaId, 800)}
          alt={alt}
          onLoad={() => setLoaded(true)}
          onError={() => {
            retryTimerRef.current = setTimeout(() => {
              setAttempt((a) => a + 1);
            }, 2000);
          }}
        />
      ) : !givenUp ? (
        // Fallback: no upstream poster available (orphan video node).
        // Mount the <video> directly with `preload="none"` so the
        // browser shows the bare frame instead of decoding frame 0.
        <video
          key={attempt}
          className="node-card__thumbnail"
          data-kind="video"
          src={src}
          preload="none"
          muted
          aria-label={alt}
          style={loaded ? undefined : { display: "none" }}
          onLoadedData={() => setLoaded(true)}
          onError={() => {
            retryTimerRef.current = setTimeout(() => {
              setAttempt((a) => a + 1);
            }, 2000);
          }}
        />
      ) : null}
      {posterMediaId && (
        <span className="video-tile__play-badge" aria-hidden="true">▶</span>
      )}
    </div>
  );
}

function VideoBody({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  const tileCount = tileCountFor(data);
  const ids = data.mediaIds ?? (data.mediaId ? [data.mediaId] : []);
  const isProcessing = data.status === "queued" || data.status === "running";
  const isError = data.status === "error";
  // Partial-batch case: status="done" + an error string means some
  // variants succeeded and others got blocked (filter / timeout).
  // Slot-level signal: `mediaIds[i] === null` is a positional
  // placeholder for a blocked variant — render the tile as filtered
  // rather than empty/processing.
  const isPartial = data.status === "done" && Boolean(data.error);

  // Resolve the upstream image used as the i2v source — its variants
  // become the per-tile poster so the static preview shows the same
  // subject-centered framing as the upstream image card. Multi-source
  // i2v: variant i of the video came from variant i of the upstream
  // image; single-source: every tile shares the same poster.
  const { nodes, edges } = useBoardStore.getState();
  const upstreamEdge = edges.find((e) => e.target === rfId);
  const upstreamNode = upstreamEdge
    ? nodes.find((n) => n.id === upstreamEdge.source)
    : undefined;
  const posterIds: (string | null)[] =
    upstreamNode?.data.mediaIds ??
    (upstreamNode?.data.mediaId ? [upstreamNode.data.mediaId] : []);

  const tiles: JSX.Element[] = [];
  for (let i = 0; i < tileCount; i++) {
    const rawMid = ids[i];
    const mid = typeof rawMid === "string" && rawMid ? rawMid : undefined;
    const slotError = data.slotErrors?.[i] ?? null;
    const slotBlocked = isPartial && rawMid === null;
    // Even blocked tiles get a click handler so the user can open the
    // detail viewer and read the full filter reason — without it the
    // tile is dead and the user has no way to understand why it's
    // empty.
    const onClick =
      mid || slotBlocked
        ? () => useGenerationStore.getState().openResultViewer(rfId, i)
        : undefined;
    // Pick the i-th source variant if available; fall back to the
    // first non-null source for single-source i2v where every video
    // shares it.
    const rawPoster = posterIds[i] ?? posterIds.find((p) => Boolean(p)) ?? null;
    const poster = typeof rawPoster === "string" ? rawPoster : undefined;
    tiles.push(
      <VideoTile
        key={i}
        mediaId={mid}
        posterMediaId={poster}
        isProcessing={isProcessing && !mid}
        isError={(isError && !mid) || slotBlocked}
        slotError={slotError}
        alt={data.title}
        onClick={onClick}
      />,
    );
  }

  const viaTab = data.videoUiUrl && data.status === "done";
  return (
    <div className="node-body node-body--video">
      {viaTab ? (
        <video className="node-card__thumbnail" src={data.videoUiUrl} controls preload="metadata" aria-label={data.title} />
      ) : (
        <div className={`video-grid video-grid--${tileCount}`}>
          {tiles}
        </div>
      )}
      {isProcessing && data.videoUiStep != null && (
        <span className="video-chip" title="Flow Video chạy trong tab Flow">
          Qua tab Flow · {Math.min(8, data.videoUiStep + 1)}/8 {data.videoUiLabel ?? ""}
        </span>
      )}
      {(isError || isPartial) && data.error && (
        <p
          className={`node-error${isPartial ? " node-error--partial" : ""}`}
          role={isError ? "alert" : "status"}
        >
          {data.error}
        </p>
      )}
      {data.status === "done" && data.modelNote && (
        <p className="node-error node-error--partial" role="status">
          {data.modelNote}
        </p>
      )}
    </div>
  );
}

function VisualAssetBody({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  const mediaId = data.mediaId;
  const isProcessing = data.status === "queued" || data.status === "running";
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refineOpen, setRefineOpen] = useState(false);
  const [refinePrompt, setRefinePrompt] = useState("");
  const [refRefreshKey, setRefRefreshKey] = useState(0);
  const [refMediaId, setRefMediaId] = useState<string | null>(null);
  const [linkMode, setLinkMode] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const refInputRef = useRef<HTMLInputElement>(null);

  function persistMedia(newMediaId: string, aspectRatio?: string) {
    const renderedAt = new Date().toISOString();
    useBoardStore.getState().updateNodeData(rfId, {
      renderedAt,
      mediaId: newMediaId,
      mediaIds: [newMediaId],
      variantCount: 1,
      status: "done",
      aiBrief: undefined,
      aspectRatio,
    });
    const dbId = parseInt(rfId, 10);
    if (!isNaN(dbId)) {
      // Backend merges `data`, so we only need to send the deltas.
      // `null` clears aiBrief explicitly (undefined would be dropped
      // by JSON.stringify and leave the stale brief in place).
      patchNode(dbId, {
        status: "done",
        data: {
          mediaId: newMediaId,
          mediaIds: [newMediaId],
          variantCount: 1,
          aiBrief: null,
          aspectRatio,
          renderedAt,
        },
      }).catch(() => {});
    }
  }

  // Returns whether the upload landed — the media picker keeps itself open
  // on `false` so the error message stays readable.
  async function uploadOwn(file: File): Promise<boolean> {
    setError(null);
    setUploading(true);
    try {
      const projectId = await useGenerationStore.getState().ensureProjectId();
      if (!projectId) {
        setError("no project");
        return false;
      }
      const dbId = parseInt(rfId, 10);
      const resp = await uploadImage(file, projectId, isNaN(dbId) ? undefined : dbId);
      persistMedia(resp.media_id, resp.aspect_ratio);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "upload failed");
      return false;
    } finally {
      setUploading(false);
    }
  }

  async function uploadFromLink(url: string) {
    const trimmed = url.trim();
    if (!trimmed) return;
    setError(null);
    setUploading(true);
    try {
      const projectId = await useGenerationStore.getState().ensureProjectId();
      if (!projectId) {
        setError("no project");
        return;
      }
      const dbId = parseInt(rfId, 10);
      const resp = await uploadImageFromUrl(
        trimmed,
        projectId,
        isNaN(dbId) ? undefined : dbId,
      );
      persistMedia(resp.media_id, resp.aspect_ratio);
      setLinkMode(false);
      setLinkValue("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "link upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function uploadRef(file: File) {
    setError(null);
    try {
      const projectId = await useGenerationStore.getState().ensureProjectId();
      if (!projectId) {
        setError("no project");
        return;
      }
      const resp = await uploadImage(file, projectId);
      setRefMediaId(resp.media_id);
      setRefRefreshKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "ref upload failed");
    }
  }

  async function submitRefine() {
    if (!mediaId) return;
    if (!refinePrompt.trim()) return;
    await useGenerationStore.getState().refineImage(rfId, {
      prompt: refinePrompt.trim(),
      refMediaIds: refMediaId ? [refMediaId] : [],
    });
    setRefineOpen(false);
    setRefinePrompt("");
    setRefMediaId(null);
  }

  function openGenerate() {
    useGenerationStore.getState().openGenerationDialog(rfId, data.prompt ?? "");
  }

  // Replace / Upload both open the media picker: pick something already
  // in the library (instant — the media id is reused as-is) or bring a
  // new file in from the right-hand panel.
  const mediaPicker = pickerOpen ? (
    <MediaPickerModal
      uploading={uploading}
      currentMediaId={mediaId}
      onClose={() => setPickerOpen(false)}
      onPickExisting={(pickedId, aspect) => {
        setPickerOpen(false);
        persistMedia(pickedId, aspect);
      }}
      onUploadFile={uploadOwn}
    />
  ) : null;

  if (!mediaId) {
    return (
      <div className="node-body node-body--visual-asset">
        <div
          className={`visual-asset__empty${isProcessing ? " visual-asset__empty--processing" : ""}`}
        >
          {isProcessing ? (
            <span className="visual-asset__hint">Generating…</span>
          ) : linkMode ? (
            <div className="visual-asset__link-row">
              <input
                type="url"
                className="visual-asset__link-input"
                placeholder="https://… (png/jpg/webp)"
                value={linkValue}
                onChange={(e) => setLinkValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") uploadFromLink(linkValue);
                  if (e.key === "Escape") {
                    setLinkMode(false);
                    setLinkValue("");
                    setError(null);
                  }
                }}
                disabled={uploading}
                autoFocus
              />
              <button
                type="button"
                className="visual-asset__action"
                onClick={() => uploadFromLink(linkValue)}
                disabled={uploading || !linkValue.trim()}
              >
                {uploading ? "Fetching…" : "Save"}
              </button>
              <button
                type="button"
                className="visual-asset__action"
                onClick={() => {
                  setLinkMode(false);
                  setLinkValue("");
                  setError(null);
                }}
                disabled={uploading}
              >
                ×
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="visual-asset__action"
                onClick={() => setPickerOpen(true)}
                disabled={uploading}
              >
                {uploading ? "Uploading…" : "Upload"}
              </button>
              <button
                type="button"
                className="visual-asset__action"
                onClick={() => {
                  setError(null);
                  setLinkMode(true);
                }}
                disabled={uploading}
              >
                Add link
              </button>
              <button
                type="button"
                className="visual-asset__action"
                onClick={openGenerate}
                disabled={uploading}
              >
                Generate
              </button>
            </>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) uploadOwn(f);
            e.target.value = "";
          }}
        />
        {mediaPicker}
        {error && <p className="visual-asset__error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="node-body node-body--visual-asset node-body--visual-asset-with-media">
      <div className="visual-asset__media">
        <img
          className="visual-asset__image"
          src={thumbUrl(mediaId, 800)}
          alt={data.title}
        />
        {!isProcessing && (
          <button
            type="button"
            className="visual-asset__refine-btn"
            onClick={() => setRefineOpen((o) => !o)}
            aria-label="Refine image"
          >
            Refine
          </button>
        )}
        {!isProcessing && (
          // Replace — swap the uploaded image in place (same affordance
          // as the Image node). Pins to the media area's bottom-left.
          <button
            type="button"
            className="image-replace-btn nodrag"
            onClick={(e) => {
              e.stopPropagation();
              setPickerOpen(true);
            }}
            disabled={uploading}
            style={{
              position: "absolute",
              bottom: 10,
              left: 10,
              zIndex: 2,
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 12px",
              background: "rgba(16, 16, 16, 0.85)",
              color: "#f5f5f5",
              border: "1px solid rgba(255, 255, 255, 0.15)",
              borderRadius: 8,
              fontSize: 12,
              cursor: uploading ? "not-allowed" : "pointer",
              fontFamily: "inherit",
              backdropFilter: "blur(8px)",
            }}
          >
            <IconReplace size={12} /> {uploading ? "Uploading…" : "Replace"}
          </button>
        )}
      </div>
      <BriefHint data={data} />
      {!isProcessing && (
        <button
          type="button"
          className="visual-asset__action"
          onClick={(e) => {
            e.stopPropagation();
            saveTileToLibrary({
              mediaId,
              nodeType: data.type,
              data,
            });
          }}
          title="Save this asset to the library"
          aria-label="Save to library"
        >
          ★ Save
        </button>
      )}
      {refineOpen && (
        <div className="visual-asset__refine-panel" role="region" aria-label="Refine">
          <textarea
            className="visual-asset__refine-textarea"
            placeholder="Describe the change…"
            rows={2}
            value={refinePrompt}
            onChange={(e) => setRefinePrompt(e.target.value)}
          />
          <div className="visual-asset__refine-actions">
            <button
              type="button"
              className="visual-asset__refine-ref"
              onClick={() => refInputRef.current?.click()}
            >
              {refMediaId ? `Ref ✓ (${refRefreshKey})` : "Add ref"}
            </button>
            <button
              type="button"
              className="visual-asset__refine-submit"
              disabled={!refinePrompt.trim()}
              onClick={submitRefine}
            >
              Refine →
            </button>
          </div>
          <input
            ref={refInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadRef(f);
              e.target.value = "";
            }}
          />
        </div>
      )}
      {/* Hidden file input for the in-place Replace button (the empty-state
          input is unmounted once media exists, so this branch needs its
          own). */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) uploadOwn(f);
          e.target.value = "";
        }}
      />
      {mediaPicker}
        {error && <p className="visual-asset__error">{error}</p>}
    </div>
  );
}

// Shared editable body for prompt + note nodes. Both store free-form text
// in `data.prompt`; only display markup differs. Double-click swaps to a
// textarea; blur or Cmd/Ctrl+Enter saves; Esc cancels.
function EditableTextBody({
  rfId,
  data,
  variant,
}: {
  rfId: string;
  data: FlowboardNodeData;
  variant: "prompt" | "note";
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.prompt ?? "");
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) {
      setDraft(data.prompt ?? "");
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      });
    }
  }, [editing]);

  function save() {
    const next = draft;
    if (next !== (data.prompt ?? "")) {
      useBoardStore.getState().updateNodeData(rfId, { prompt: next });
      const dbId = parseInt(rfId, 10);
      if (!isNaN(dbId)) {
        // Backend merges `data`, so only the prompt delta needs shipping.
        patchNode(dbId, { data: { prompt: next } }).catch(() => {});
      }
    }
    setEditing(false);
  }

  if (editing) {
    return (
      <div className={`node-body node-body--${variant} node-body--${variant}-edit`}>
        <textarea
          ref={taRef}
          className={`${variant}-editor`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
          placeholder={
            variant === "prompt"
              ? "Style direction (e.g. cinematic warm tone, magazine editorial mood). Connect into image/video to feed downstream auto-prompt."
              : "Note, TODO, label…"
          }
        />
      </div>
    );
  }

  const text = data.prompt ?? "";
  const placeholder =
    variant === "prompt"
      ? "Double-click to add direction…"
      : "Double-click to add note…";

  return (
    <div
      className={`node-body node-body--${variant}`}
      onDoubleClick={() => setEditing(true)}
      title="Double-click to edit"
    >
      {variant === "prompt" ? (
        <pre className="prompt-text">{text || placeholder}</pre>
      ) : (
        <p className="note-text">{text || placeholder}</p>
      )}
    </div>
  );
}

// ── Storyboard ────────────────────────────────────────────────────────────
// Storyboard is a thin image-node wrapper. It dispatches via the standard
// `gen_image` handler with a locked prompt template that asks Flow to render
// the user's topic as a single composite NxN grid (see
// frontend/src/lib/storyboardPrompt.ts). Rendering reuses `ImageBody` — up
// to 4 composite variants in the tile grid — with a small `2×2`/`2×3`/`2×4`
// corner badge (flipped for portrait composites) reminding the user of
// the active layout.

function StoryboardBody({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  // Show the concrete rows × cols (post-orientation flip), not the
  // user-picker key. So a node with grid="2x3" on a portrait composite
  // shows "3×2" — matches what Flow actually rendered.
  const g = normaliseStoryboardGrid(data.storyboardGrid);
  const { rows, cols } = resolveStoryboardLayout(g, data.aspectRatio);
  const label = `${rows}×${cols}`;
  return (
    <div className="storyboard-wrap">
      <span
        className="storyboard-grid-badge"
        title={`Composite layout: ${label} (${rows * cols} panels)`}
      >
        {label}
      </span>
      <ImageBody rfId={rfId} data={data} />
    </div>
  );
}

function NodeBody({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  switch (data.type) {
    case "character":
      return <CharacterBody rfId={rfId} data={data} />;
    case "image":
      return <ImageBody rfId={rfId} data={data} />;
    case "video":
      return <VideoBody rfId={rfId} data={data} />;
    case "prompt":
      return <EditableTextBody rfId={rfId} data={data} variant="prompt" />;
    case "note":
      return <EditableTextBody rfId={rfId} data={data} variant="note" />;
    case "visual_asset":
      return <VisualAssetBody rfId={rfId} data={data} />;
    case "Storyboard":
      return <StoryboardBody rfId={rfId} data={data} />;
  }
}


// Inline-rename for any node card. Double-click the title → edit mode;
// Enter / blur → save via patchNode; Esc → cancel without saving. The
// `title` field is the same one read by the @-mention dropdown's
// customTitle path, so renaming a node here surfaces immediately
// across the rest of the UI.
function EditableNodeTitle({
  rfId,
  title,
  fallback,
}: {
  rfId: string;
  title: string | undefined;
  fallback: string;
}) {
  const updateNodeData = useBoardStore((s) => s.updateNodeData);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title ?? "");

  const display = (title?.trim() || fallback);

  const commit = useCallback(async () => {
    const next = draft.trim();
    setEditing(false);
    if (next === (title?.trim() ?? "")) return;
    // Optimistic local update. `null` is the backend's explicit
    // "delete this key" sentinel — undefined gets stripped by
    // JSON.stringify and would leave the stale title in place.
    updateNodeData(rfId, { title: next || null });
    const dbId = parseInt(rfId, 10);
    if (!isNaN(dbId)) {
      try {
        await patchNode(dbId, { data: { title: next || null } });
      } catch (err) {
        console.error("Failed to save node rename", err);
      }
    }
  }, [rfId, draft, title, updateNodeData]);

  const cancel = useCallback(() => {
    setDraft(title ?? "");
    setEditing(false);
  }, [title]);

  if (editing) {
    return (
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // Stop ReactFlow from intercepting Backspace / Delete
          // (which would otherwise delete the node).
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          }
        }}
        autoFocus
        placeholder={fallback}
        className="nodrag node-title-edit"
        style={{
          flex: 1,
          minWidth: 0,
          background: "rgba(15, 17, 21, 0.95)",
          color: "#e4e7ec",
          border: "1px solid var(--accent, #5db97a)",
          borderRadius: 4,
          padding: "2px 6px",
          fontSize: "inherit",
          fontWeight: "inherit",
          fontFamily: "inherit",
          outline: "none",
        }}
      />
    );
  }
  return (
    <span
      className="node-title"
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraft(title ?? "");
        setEditing(true);
      }}
      title="Double-click to rename"
      style={{ cursor: "text" }}
    >
      {display}
    </span>
  );
}

// Weavy-style ordered image inputs: render N labeled target handles
// ("Image 1", "Image 2"…) down the node's left edge + an "Add another
// image input" button. The slot index is the handle id (`in-N`), so the
// connection order is explicit and matches prompts that say "ảnh 1/2/3".
function ImageInputHandles({ rfId, data }: { rfId: string; data: FlowboardNodeData }) {
  const inputs = Array.isArray(data.imageInputs) ? data.imageInputs : [];
  // Visible slot count: at least 3, and always one empty slot past the
  // last filled one so the user can keep adding.
  const filled = inputs.length;
  const count = Math.max(data.imageInputCount ?? 3, filled + (inputs[filled - 1] ? 1 : 0), 3);

  function addInput(e: React.MouseEvent) {
    e.stopPropagation();
    const next = count + 1;
    useBoardStore.getState().updateNodeData(rfId, { imageInputCount: next });
    const dbId = parseInt(rfId, 10);
    if (!isNaN(dbId)) patchNode(dbId, { data: { imageInputCount: next } }).catch(() => {});
  }

  // Create an Assistant node to the left of this image node and wire it
  // in — its text output becomes this node's prompt (resolveImagePrompt
  // reads a connected Assistant/Text/Note). Lets the user attach an AI
  // prompt-writer in one click.
  async function addAssistant(e: React.MouseEvent) {
    e.stopPropagation();
    const store = useBoardStore.getState();
    const me = store.nodes.find((n) => n.id === rfId);
    const pos = me
      ? { x: me.position.x - 460, y: me.position.y + 80 }
      : { x: 0, y: 0 };
    const newId = await store.addNodeOfType("assistant", pos);
    if (newId) await store.addEdgeFromConnection(newId, rfId);
  }

  return (
    <div className="image-inputs">
      {Array.from({ length: count }, (_, i) => (
        <div className="image-input-slot" key={i}>
          <span className="image-input-slot__label">
            Image <span className="image-input-slot__num">{i + 1}</span>
          </span>
          <Handle
            type="target"
            position={Position.Left}
            id={`in-${i}`}
            className="node-handle image-input-handle"
            style={{ top: "50%" }}
          />
        </div>
      ))}
      <button
        type="button"
        className="image-input-add nodrag"
        onClick={addInput}
        title="Thêm ô ảnh đầu vào"
      >
        + Add image input
      </button>
      <button
        type="button"
        className="image-input-add image-input-add--assistant nodrag"
        onClick={addAssistant}
        title="Tạo node Assistant và nối vào để viết prompt cho ảnh"
      >
        + Add Assistant
      </button>
    </div>
  );
}

/** Tiny outline rectangle drawn in the chosen ratio (1:1, 16:9, 3:4 …). */
function AspectGlyph({ ratio }: { ratio: string }) {
  const [w, h] = ratio.split(":").map(Number);
  const k = 10 / Math.max(w || 1, h || 1);
  const rw = Math.max(4, (w || 1) * k);
  const rh = Math.max(4, (h || 1) * k);
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect
        x={(12 - rw) / 2}
        y={(12 - rh) / 2}
        width={rw}
        height={rh}
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function downloadExt(type: string): string {
  if (type === "video") return "mp4";
  return "png";
}

export function NodeCard(props: NodeProps<FlowNode>) {
  const data = props.data;
  // Floating Magnific-style toolbar + Image Editor state.
  // Toolbar shows on Image / visual_asset nodes when selected
  // AND there's media to act on. Editor modal is portal'd so
  // it escapes any ReactFlow transform clipping.
  const [editorOpen, setEditorOpen] = useState(false);
  const showToolbar = (data.type === 'image' || data.type === 'visual_asset') && props.selected;
  const activeMediaId = (typeof data.mediaId === 'string' && data.mediaId)
    || (Array.isArray(data.mediaIds) && data.mediaIds.find((m): m is string => typeof m === 'string' && !!m))
    || null;
  const isNote = data.type === "note";
  const isGenerable = ["image", "prompt", "video", "visual_asset", "character", "Storyboard"].includes(data.type);
  const isRunning = data.status === "running";
  const llmBusy = isLLMBusy(data);
  const downloadable = !!data.mediaId && data.type !== "prompt" && data.type !== "note";

  function handleGenerate(e: React.MouseEvent) {
    e.stopPropagation();
    if (llmBusy) return; // guard: backend still composing for this node
    useGenerationStore.getState().openGenerationDialog(props.id, data.prompt ?? "");
  }

  function handleDownload(e: React.MouseEvent) {
    e.stopPropagation();
    // Download every variant, not just the first. `mediaIds` is the full
    // list — `mediaId` is just the active variant — so a 4-variant image
    // node was previously losing 3 of its 4 outputs. Filter out null
    // placeholders that the partial-batch path may leave in `mediaIds`.
    const rawIds =
      data.mediaIds && data.mediaIds.length > 0
        ? data.mediaIds
        : data.mediaId
          ? [data.mediaId]
          : [];
    const ids = rawIds.filter((m): m is string => typeof m === "string" && m.length > 0);
    if (ids.length === 0) return;
    const safeTitle = (data.title || data.type).replace(/[^A-Za-z0-9_-]+/g, "_");
    const ext = downloadExt(data.type);
    // `<a download>` only honours the suggested filename when the resource
    // is same-origin — `/media/<id>` *is* same-origin (proxied by FastAPI),
    // so the title-based filename sticks.
    requestDownload(
      ids.map((mid, i) => ({
        kind: data.type === "video" ? ("video" as const) : ("image" as const),
        url: mediaUrl(mid),
        name: `${safeTitle}-${data.shortId}${ids.length > 1 ? `-${i + 1}` : ""}.${ext}`,
        label: `#${data.shortId}${ids.length > 1 ? ` · biến thể ${i + 1}` : ""}`,
        nodeId: props.id,
      })),
    );
  }

  // Magnific-style chip footer — shown on generator nodes (image /
  // Storyboard / video). Variant stepper persists to the node so the
  // next Generate picks it up; the other chips open the gen dialog.
  const isImageGen = data.type === "image" || data.type === "Storyboard";
  const isVideoGen = data.type === "video";
  const showChipFooter = isImageGen || isVideoGen;
  const variantCount = Math.max(1, Math.min(data.variantCount ?? 1, 4));
  const hasAnyMedia = Boolean(
    data.mediaId || (data.mediaIds ?? []).some((m) => typeof m === "string" && m),
  );

  // Inline prompt editing — Magnific-style: the prompt line in the card
  // is a real input, not a shortcut to the dialog. Supports @-mentions
  // (same component as the gen dialog / Assistant) — picking a node
  // auto-wires it as an upstream ref.
  const [promptEditing, setPromptEditing] = useState(false);
  const [promptDraft, setPromptDraft] = useState("");
  // Video duration (Omni Flash) — global setting, surfaced as a footer
  // dropdown on video nodes. Subscribed reactively so the chip reflects the
  // current value and re-renders when changed.
  const omniFlashDuration = useSettingsStore((s) => s.omniFlashDuration);
  const setOmniFlashDuration = useSettingsStore((s) => s.setOmniFlashDuration);
  // Video model family + Veo quality — global settings, exposed as a real
  // footer dropdown on video nodes (replacing the old display-only "Veo 3.1"
  // label that didn't reflect the actual model). Lets the user pick a faster
  // model (Veo Lite/Fast) vs the heavier Omni Flash without opening Settings.
  const videoModelFamily = useSettingsStore((s) => s.videoModel);
  const videoQuality = useSettingsStore((s) => s.videoQuality);
  const setVideoModel = useSettingsStore((s) => s.setVideoModel);
  const setVideoQuality = useSettingsStore((s) => s.setVideoQuality);
  const imageModel = useSettingsStore((s) => s.imageModel);
  const setImageModel = useSettingsStore((s) => s.setImageModel);
  const imageModelAuto = useSettingsStore((s) => s.imageModelAuto);
  const setImageModelAuto = useSettingsStore((s) => s.setImageModelAuto);
  const pickImageModel = (v: ImageModelPick) => (v === AUTO_MODEL ? setImageModelAuto(true) : setImageModel(v));
  const hasOpenAiKey = useHasOpenAiKey();
  const openAiModels = useOpenAiModels();
  const [mentions, setMentions] = useState<{
    connected: MentionNode[];
    disconnected: MentionNode[];
  }>({ connected: [], disconnected: [] });
  const promptEditorRef = useRef<MentionAutocompleteHandle>(null);
  const promptWrapRef = useRef<HTMLDivElement>(null);

  // Focus the editor when it opens (replaces the old textarea autoFocus).
  useEffect(() => {
    if (promptEditing) {
      requestAnimationFrame(() => promptEditorRef.current?.focus());
    }
  }, [promptEditing]);

  function buildMentions() {
    const { nodes, edges } = useBoardStore.getState();
    const connectedIds = new Set(
      edges.filter((e) => e.target === props.id).map((e) => e.source),
    );
    const shape = (n: (typeof nodes)[number]): MentionNode => {
      const d = n.data as Record<string, unknown>;
      const ty =
        (d.type as string | undefined) === "visual_asset"
          ? "VisualAsset"
          : ((d.type as string | undefined) ?? "Node").replace(/^[a-z]/, (c) =>
              c.toUpperCase(),
            );
      const rawLabel =
        (typeof d.aiBrief === "string" && d.aiBrief) ||
        (typeof d.prompt === "string" && d.prompt) ||
        (typeof d.assistantResponse === "string" && d.assistantResponse) ||
        "";
      const thumbId =
        (typeof d.mediaId === "string" && d.mediaId) ||
        (Array.isArray(d.mediaIds)
          ? (d.mediaIds as unknown[]).find((m): m is string => typeof m === "string" && !!m)
          : undefined);
      return {
        id: n.id,
        type: ty,
        shortId: (d.shortId as string) ?? n.id,
        thumbUrl: thumbId ? mediaUrl(thumbId) : undefined,
        label: rawLabel.replace(/\s+/g, " ").slice(0, 60),
        customTitle:
          typeof d.title === "string" && d.title.trim()
            ? d.title.trim()
            : undefined,
      };
    };
    return {
      connected: nodes
        .filter((n) => n.id !== props.id && connectedIds.has(n.id))
        .map(shape),
      disconnected: nodes
        .filter((n) => n.id !== props.id && !connectedIds.has(n.id))
        .map(shape),
    };
  }

  function handleMentionPick(sourceNodeId: string, isConnected: boolean) {
    if (isConnected) return;
    // Auto-wire the edge so dispatch sees the mentioned node as a
    // first-class upstream source (same as the gen dialog).
    void useBoardStore.getState().addEdgeFromConnection(sourceNodeId, props.id);
  }

  function startPromptEdit(e: React.MouseEvent) {
    e.stopPropagation();
    setPromptDraft(data.prompt ?? "");
    setMentions(buildMentions());
    setPromptEditing(true);
  }

  function savePrompt() {
    setPromptEditing(false);
    const next = promptDraft;
    if (next === (data.prompt ?? "")) return;
    useBoardStore.getState().updateNodeData(props.id, { prompt: next });
    const dbId = parseInt(props.id, 10);
    if (!isNaN(dbId)) {
      patchNode(dbId, { data: { prompt: next || null } }).catch(() => {});
    }
  }

  // One-click video generate — same UX as the image node: dispatch straight
  // to Flow from the footer ▶ with no popup. Pulls the motion prompt from the
  // node's own box (or a connected Assistant / Text / Note), optionally
  // rewrites it via the Veo-tuned AI prompt, appends the camera constraint,
  // resolves the upstream source image, and reads model / duration / quality
  // from the global Settings store (same values the old dialog used).
  async function runVideoNow() {
    // Static camera by default (locked-off, best for product shots) — mirrors
    // the dialog's default. Stored on node.data.camera; "dynamic" → no
    // constraint so the prompt drives any movement.
    const STATIC_CAMERA =
      "Camera: locked-off static frame, no zoom and no pan. Keep the full " +
      "subject and any product clearly visible in the frame for the entire " +
      "clip. Background and crop must not change.";

    // Storyboard → video still needs the dialog's panel-animation template,
    // so fall back to it when a Storyboard feeds this node.
    {
      const { nodes: upNodes, edges: upEdges } = useBoardStore.getState();
      const hasStoryboardUpstream = upEdges
        .filter((ed) => ed.target === props.id)
        .some(
          (ed) => upNodes.find((n) => n.id === ed.source)?.data.type === "Storyboard",
        );
      if (hasStoryboardUpstream) {
        useGenerationStore.getState().openGenerationDialog(props.id, data.prompt ?? "");
        return;
      }
    }

    const ownPrompt = promptEditing
      ? promptDraft
      : (useBoardStore.getState().nodes.find((n) => n.id === props.id)?.data
          .prompt as string | undefined) ?? data.prompt ?? "";
    let prompt = resolveImagePrompt(props.id, ownPrompt);
    if (!prompt) {
      useGenerationStore.setState({
        error:
          "Node video cần prompt: nhập vào ô prompt của node, hoặc nối với một node Assistant / Text / Note.",
      });
      return;
    }

    // AI prompt toggle — optimise via Claude (Veo system prompt) and persist.
    if (data.aiPrompt) {
      useBoardStore.getState().updateNodeData(props.id, { autoPromptStatus: "pending" });
      try {
        const improved = await enhancePrompt(prompt, "video");
        prompt = improved;
        useBoardStore.getState().updateNodeData(props.id, {
          prompt: improved,
          autoPromptStatus: undefined,
        });
        const dbId = parseInt(props.id, 10);
        if (!isNaN(dbId)) patchNode(dbId, { data: { prompt: improved } }).catch(() => {});
      } catch (err) {
        useBoardStore.getState().updateNodeData(props.id, { autoPromptStatus: undefined });
        useGenerationStore.setState({
          error:
            err instanceof Error ? `AI prompt thất bại: ${err.message}` : "AI prompt thất bại",
        });
        return;
      }
    }

    // Append the camera constraint last so it dominates (default = static).
    // First strip any camera instruction already baked into the prompt —
    // dispatchGeneration persists the dispatched prompt back onto the node, so
    // without this the instruction would accumulate every time ▶ is pressed
    // (we saw it tripled in a failed request).
    const camera = (data.camera as string) === "dynamic" ? "dynamic" : "static";
    const base = prompt
      .split(STATIC_CAMERA)
      .join(" ")
      .replace(/\s+/g, " ")
      .replace(/(\s*\.)+\s*$/, "")
      .trim();
    const finalPrompt = camera === "static" ? `${base}. ${STATIC_CAMERA}` : base;

    const aspect =
      typeof data.aspectRatio === "string" && data.aspectRatio.startsWith("VIDEO_")
        ? data.aspectRatio
        : "VIDEO_ASPECT_RATIO_PORTRAIT";

    const settings = useSettingsStore.getState();
    const isOmni = settings.videoModel === "omni_flash";
    const dispatch = useGenerationStore.getState().dispatchGeneration;

    if (isOmni) {
      // Omni Flash collects its own ingredients from every upstream ref edge.
      void dispatch(props.id, { prompt: finalPrompt, aspectRatio: aspect, kind: "video" });
      return;
    }

    // Veo i2v needs a literal start frame from the upstream image node.
    const { nodes, edges } = useBoardStore.getState();
    const srcEdge = edges.find((ed) => ed.target === props.id);
    const srcNode = srcEdge ? nodes.find((n) => n.id === srcEdge.source) : undefined;
    const srcSingle = (srcNode?.data.mediaId as string | undefined) ?? null;
    const srcIds = ((srcNode?.data.mediaIds as (string | null)[] | undefined) ??
      (srcSingle ? [srcSingle] : [])
    ).filter((m): m is string => typeof m === "string" && m.length > 0);
    if (srcIds.length === 0) {
      useGenerationStore.setState({
        error:
          "Veo cần ảnh nguồn: nối node video với một node ảnh đã tạo xong (hoặc đổi model sang Omni Flash trong Settings).",
      });
      return;
    }
    const useMulti = srcIds.length > 1;
    void dispatch(props.id, {
      prompt: finalPrompt,
      aspectRatio: aspect,
      kind: "video",
      sourceMediaId: useMulti ? undefined : srcIds[0],
      sourceMediaIds: useMulti ? srcIds : undefined,
      variantCount: srcIds.length,
    });
  }

  // One-click generate from the footer ▶ — dispatches straight to Flow
  // using the node's own prompt + footer settings, no dialog. Falls back
  // to the dialog when there's no prompt yet (nothing to dispatch), or
  // for Storyboard nodes whose dispatch needs the dialog's extra
  // wiring (composite templates, source-variant selection).
  async function handleRunNow(e: React.MouseEvent) {
    e.stopPropagation();
    if (llmBusy || isRunning) return;
    if (data.type === "video") {
      await runVideoNow();
      return;
    }
    if (data.type !== "image") {
      handleGenerate(e);
      return;
    }
    // Image node only generates with a REAL prompt: typed in its own box,
    // or supplied by a connected Assistant / Prompt / Note node. No prompt
    // source → block (no vision auto-synth).
    // Read the OWN prompt fresh from the store (not the render closure) so
    // a just-typed prompt isn't missed if the inline editor's debounced
    // save hasn't committed yet (was: error on first click, ok on second).
    const ownPrompt =
      promptEditing
        ? promptDraft
        : (useBoardStore.getState().nodes.find((n) => n.id === props.id)?.data
            .prompt as string | undefined) ?? data.prompt ?? "";
    let prompt = resolveImagePrompt(props.id, ownPrompt);
    if (!prompt) {
      useGenerationStore.setState({
        error:
          "Node ảnh cần prompt: nhập vào ô prompt của node, hoặc nối với một node Assistant / Text / Note.",
      });
      return;
    }
    // AI prompt toggle: rewrite/optimise the prompt via the LLM before
    // generating. The improved prompt is saved back onto the node so the
    // user sees exactly what produced the image.
    if (data.aiPrompt) {
      useBoardStore.getState().updateNodeData(props.id, { autoPromptStatus: "pending" });
      try {
        const improved = await enhancePrompt(prompt);
        prompt = improved;
        useBoardStore.getState().updateNodeData(props.id, {
          prompt: improved,
          autoPromptStatus: undefined,
        });
        const dbId = parseInt(props.id, 10);
        if (!isNaN(dbId)) patchNode(dbId, { data: { prompt: improved } }).catch(() => {});
      } catch (err) {
        useBoardStore.getState().updateNodeData(props.id, { autoPromptStatus: undefined });
        useGenerationStore.setState({
          error: err instanceof Error ? `AI prompt thất bại: ${err.message}` : "AI prompt thất bại",
        });
        return;
      }
    }
    void useGenerationStore.getState().dispatchGeneration(props.id, {
      prompt,
      kind: "image",
      aspectRatio: data.aspectRatio ?? "IMAGE_ASPECT_RATIO_SQUARE",
      variantCount,
    });
  }

  function toggleAiPrompt(e: React.MouseEvent) {
    e.stopPropagation();
    const next = !data.aiPrompt;
    useBoardStore.getState().updateNodeData(props.id, { aiPrompt: next });
    const dbId = parseInt(props.id, 10);
    if (!isNaN(dbId)) patchNode(dbId, { data: { aiPrompt: next } }).catch(() => {});
  }

  function setVariantCount(e: React.MouseEvent, next: number) {
    e.stopPropagation();
    const clamped = Math.max(1, Math.min(next, 4));
    if (clamped === variantCount) return;
    useBoardStore.getState().updateNodeData(props.id, { variantCount: clamped });
    const dbId = parseInt(props.id, 10);
    if (!isNaN(dbId)) {
      patchNode(dbId, { data: { variantCount: clamped } }).catch(() => {});
    }
  }

  // Aspect-ratio selector — persists the Flow enum on the node; the next
  // Generate reads it as the dialog default.
  const aspectOptions = isVideoGen
    ? [
        { v: "VIDEO_ASPECT_RATIO_PORTRAIT", label: "9:16" },
        { v: "VIDEO_ASPECT_RATIO_LANDSCAPE", label: "16:9" },
      ]
    : [
        { v: "IMAGE_ASPECT_RATIO_SQUARE", label: "1:1" },
        { v: "IMAGE_ASPECT_RATIO_LANDSCAPE", label: "16:9" },
        { v: "IMAGE_ASPECT_RATIO_LANDSCAPE_FOUR_THREE", label: "4:3" },
        { v: "IMAGE_ASPECT_RATIO_PORTRAIT_THREE_FOUR", label: "3:4" },
        { v: "IMAGE_ASPECT_RATIO_PORTRAIT", label: "9:16" },
      ];
  const aspectValue =
    aspectOptions.find((o) => o.v === data.aspectRatio)?.v ?? aspectOptions[0].v;

  function onAspectChange(v: string) {
    useBoardStore.getState().updateNodeData(props.id, { aspectRatio: v });
    const dbId = parseInt(props.id, 10);
    if (!isNaN(dbId)) {
      patchNode(dbId, { data: { aspectRatio: v } }).catch(() => {});
    }
  }

  return (
    // Magnific-style layout: type label ("eyebrow") floats above the
    // card; the card itself is a clean rounded surface with a blue
    // selection ring; generator nodes get a chip footer + round run.
    <div className={`node-shell${props.selected ? " node-shell--selected" : ""}`}>
      <div className="node-eyebrow">
        <span className="node-icon" aria-hidden="true"><NodeTypeIcon type={data.type} /></span>
        <EditableNodeTitle
          rfId={props.id}
          title={data.title as string | undefined}
          fallback={`${data.type[0].toUpperCase()}${data.type.slice(1)} #${data.shortId}`}
        />
        <span className="node-short-id">#{data.shortId}</span>
        {llmBusy && (
          // Compact pill so the busy state reads at a glance even if the
          // body is collapsed. Title is contextual: composing vs. analysing.
          <span className="node-header__llm-pill" aria-live="polite">
            <span className="node-header__llm-spinner" aria-hidden="true" />
            {data.autoPromptStatus === "pending" ? "Composing…" : "Analyzing…"}
          </span>
        )}
        <div className="node-header__actions">
          {downloadable && (
            <button
              className="node-header__btn"
              onClick={handleDownload}
              aria-label="Download media"
              title="Download"
              tabIndex={0}
            >
              <IconDownload size={13} />
            </button>
          )}
          {isGenerable && !showChipFooter && (
            <button
              className={`node-header__btn${isRunning ? " node-header__btn--running" : ""}`}
              onClick={handleRunNow}
              aria-label="Generate from this node"
              title={llmBusy ? "Backend is still composing — try again in a moment" : "Generate"}
              tabIndex={0}
              disabled={llmBusy}
            >
              <IconPlay size={12} />
            </button>
          )}
        </div>
      </div>

      <div
        data-node-card-rel-marker="1" style={{ position: "relative" }} className={`node-card${isNote ? " node-card--note" : ""}${
          props.selected ? " node-card--selected" : ""
        }${llmBusy ? " node-card--llm-busy" : ""}${showChipFooter ? " node-card--generator" : ""}`}
      >
        {showToolbar && activeMediaId && (
          <ImageNodeToolbar
            rfId={props.id}
            hasMedia={!!activeMediaId}
            onOpenEditor={() => setEditorOpen(true)}
          />
        )}
        {editorOpen && activeMediaId && (
          <ImageEditModal
            rfId={props.id}
            mediaId={activeMediaId}
            onClose={() => setEditorOpen(false)}
          />
        )}
        <StatusStrip status={data.status} />
        {data.type === "image" ? (
          <ImageInputHandles rfId={props.id} data={data} />
        ) : (
          <Handle type="target" position={Position.Left} className="node-handle" />
        )}

        <NodeBody rfId={props.id} data={data} />

        {showChipFooter && (
          // Magnific-style prompt line — click to edit in place; blur or
          // Cmd/Ctrl+Enter saves, Esc cancels.
          promptEditing ? (
            <div
              ref={promptWrapRef}
              // Save when focus truly leaves the editor. The mention
              // popover portals to <body>, so we defer and re-check the
              // active element — after a pick the textarea regains focus
              // before the timeout fires, so no premature save.
              onBlur={() => {
                setTimeout(() => {
                  const el = document.activeElement;
                  if (
                    promptWrapRef.current &&
                    el instanceof Node &&
                    promptWrapRef.current.contains(el)
                  ) {
                    return;
                  }
                  savePrompt();
                }, 120);
              }}
            >
              <MentionAutocomplete
                ref={promptEditorRef}
                value={promptDraft}
                onChange={setPromptDraft}
                onMention={handleMentionPick}
                connectedNodes={mentions.connected}
                disconnectedNodes={mentions.disconnected}
                onKeyDownPassthrough={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setPromptEditing(false);
                  } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    savePrompt();
                  }
                }}
                placeholder={
                  isVideoGen
                    ? "Describe the video — gõ @ để tag node…"
                    : "Describe the image — gõ @ để tag node…"
                }
                rows={3}
                className="node-genprompt-editor nodrag nowheel"
              />
              {/@[^@\n#]+?\s?#[A-Za-z0-9_-]+/.test(promptDraft) && (
                <div className="node-genprompt-hint">Bấm vào tag để đổi sang ảnh / node khác</div>
              )}
            </div>
          ) : (
            <div
              className={`node-genprompt nodrag${data.prompt?.trim() ? "" : " node-genprompt--empty"}`}
              onClick={startPromptEdit}
              title={data.prompt?.trim() || "Click to write a prompt"}
              role="button"
              tabIndex={0}
            >
              {data.prompt?.trim()
                ? renderPromptWithTags(data.prompt)
                : isVideoGen
                  ? "Describe the video you want to generate…"
                  : "Describe the image you want to generate…"}
            </div>
          )
        )}
        {/* AI prompt toggle — image + video nodes (LLM rewrites the prompt
            before generating; video uses the Veo-tuned system prompt). */}
        {(isImageGen || isVideoGen) && (
          <button
            type="button"
            className={`ai-prompt-toggle nodrag${data.aiPrompt ? " ai-prompt-toggle--on" : ""}`}
            onClick={toggleAiPrompt}
            title="Khi bật: prompt của bạn được AI (Claude) viết lại tối ưu trước khi gen"
          >
            <span className="ai-prompt-toggle__switch" aria-hidden="true">
              <span className="ai-prompt-toggle__knob" />
            </span>
            <span className="ai-prompt-toggle__label">
              <IconSparkles size={11} /> AI prompt
            </span>
          </button>
        )}
        {showChipFooter && (
          // Magnific-style footer: [- x1 +] [model ⌄] [1:1 ⌄] [⚙] … (▶)
          <div className="node-genfooter">
            <span className="node-chip node-chip--stepper" title="Variants per generation">
              <button
                type="button"
                className="node-chip__step nodrag"
                onClick={(e) => setVariantCount(e, variantCount - 1)}
                disabled={llmBusy || variantCount <= 1}
                aria-label="Fewer variants"
              >
                –
              </button>
              <span className="node-chip__step-value">x{variantCount}</span>
              <button
                type="button"
                className="node-chip__step nodrag"
                onClick={(e) => setVariantCount(e, variantCount + 1)}
                disabled={llmBusy || variantCount >= 4}
                aria-label="More variants"
              >
                +
              </button>
            </span>
            {isVideoGen ? (
              <ChipSelect
                value={videoModelFamily === "omni_flash" ? "omni" : `veo:${videoQuality}`}
                heading="Model video"
                options={[
                  { value: "veo:lite", label: "Veo Lite", menuLabel: "Veo 3.1 Lite", hint: "Nhanh nhất" },
                  { value: "veo:fast", label: "Veo Fast", menuLabel: "Veo 3.1 Fast", hint: "Cân bằng" },
                  { value: "veo:quality", label: "Veo Quality", menuLabel: "Veo 3.1 Quality", hint: "Đẹp nhất, chậm" },
                  { value: "omni", label: "Omni Flash", menuLabel: "Omni Flash", hint: "Từ ảnh tham chiếu" },
                ]}
                onChange={(v) => {
                  if (v === "omni") {
                    setVideoModel("omni_flash");
                  } else {
                    const q = v.slice("veo:".length) as
                      | "lite"
                      | "fast"
                      | "quality";
                    setVideoModel("veo");
                    setVideoQuality(q);
                  }
                }}
                title="Model video — Veo Lite/Fast nhanh hơn Omni Flash"
                ariaLabel="Video model"
              />
            ) : (
              <ChipSelect<ImageModelPick>
                value={imageModelAuto ? AUTO_MODEL : imageModel}
                heading="Model ảnh"
                options={[AUTO_CHIP_OPTION, ...imageModelChipOptions(hasOpenAiKey, true, openAiModels)]}
                onChange={pickImageModel}
                title="Model tạo ảnh — áp dụng cho các lần tạo ảnh tiếp theo (giống mục Cài đặt)"
                ariaLabel="Image model"
              />
            )}
            <ChipSelect
              value={aspectValue}
              heading="Tỉ lệ khung"
              options={aspectOptions.map((o) => ({
                value: o.v,
                label: (
                  <>
                    <AspectGlyph ratio={o.label} /> {o.label}
                  </>
                ),
              }))}
              onChange={onAspectChange}
              title="Aspect ratio"
              ariaLabel="Aspect ratio"
            />
            {isVideoGen && videoModelFamily === "omni_flash" && (
              <ChipSelect<OmniFlashDuration>
                value={omniFlashDuration}
                heading="Thời lượng"
                options={OMNI_FLASH_DURATIONS.map((d) => ({ value: d, label: `⏱ ${d}s` }))}
                onChange={setOmniFlashDuration}
                title="Thời lượng video (Omni Flash)"
                ariaLabel="Duration"
              />
            )}
            <span className="node-genfooter__spacer" />
            <button
              type="button"
              className={`node-genfooter__run nodrag${isRunning ? " node-genfooter__run--running" : ""}`}
              onClick={handleRunNow}
              aria-label="Generate from this node"
              title={llmBusy ? "Backend is still composing — try again in a moment" : "Generate"}
              disabled={llmBusy}
            >
              {hasAnyMedia && !isRunning ? <IconRefresh size={13} /> : <IconPlay size={12} />}
            </button>
          </div>
        )}

        <Handle type="source" position={Position.Right} className="node-handle" />
      </div>
    </div>
  );
}
