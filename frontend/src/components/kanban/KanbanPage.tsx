import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as RPointerEvent } from "react";
import { IconClose, IconPlus, IconTrash, IconUpload, IconExternal } from "../../canvas/icons";
import { thumbUrl, uploadImageLocal } from "../../api/client";
import { useBoardStore } from "../../store/board";
import { useViewStore } from "../../store/view";
import { useSessionStore } from "../../store/session";
import {
  AUTO_LABEL, REJECT_CHIPS, avatarColor, fmtDue, fmtTime, initials, kb, labelColor,
  type KbBoard, type KbBoardSummary, type KbCard, type KbPhoto,
} from "./api";
import { NewCardDialog } from "./NewCardDialog";
import { BatchDialog } from "./BatchDialog";
/** Owner 11/12: ảnh tay + hộp CHỈ Nano Banana 3 — không còn ô chọn model ở ảnh SP. */
const NB3_CHIP = <span className="kb-nb3chip" title="Ảnh tay + hộp chỉ tạo bằng Nano Banana 3. Hết lượt thì tự đổi tài khoản Flow còn lượt NB3, hết cả thì chờ reset — không hạ model.">Nano Banana 3</span>;

/** Tên model ngắn hiện trên ảnh. */
function modelShort(m?: string | null): string {
  if (!m) return "Model: chưa rõ";
  const t = m.split(" (")[0].split(" · ")[0];
  return t.replace("Nano Banana", "NB");
}
import "./kanban.css";
import { IMAGE_ACCEPT } from "../../lib/imageFiles";

// Owner 09/12: on a board this account may only view, every edit control is locked
// (the API answers 403 anyway). Controls marked data-ro-ok stay live: close,
// photo navigation, opening the node, and the comment box (anyone may comment).
function useReadOnly(ref: React.RefObject<HTMLElement | null>, ro: boolean) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !ro) return;
    root.querySelectorAll<HTMLElement>("button, input, select, textarea").forEach((el) => {
      if (el.closest("[data-ro-ok]")) return;
      (el as HTMLButtonElement).disabled = true;
      el.title = "Chỉ xem — bảng của người khác";
    });
  });
}

// Kanban (Owner 02/12/2026) — Trello-style board. Layout follows the mockup
// Owner approved (docs/design/kanban, v2). Cards tied to a Flowboard node
// show live progress; product photos can be approved or rejected with a
// reason (AI analyses it and regenerates that photo).

const POLL_MS = 5000;
const LS_BOARD = "flowboard:kanbanBoard";

function Ic({ d, size = 12, style }: { d: string; size?: number; style?: React.CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, ...style }}>
      <path d={d} />
    </svg>
  );
}
const P = {
  cal: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  check: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  tick: "M20 6 9 17l-5-5",
  msg: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  zap: "M13 2 3 14h9l-1 8 10-12h-9z",
  chev: "m6 9 6 6 6-6",
  left: "m15 18-6-6 6-6",
  right: "m9 18 6-6-6-6",
  x: "M18 6 6 18M6 6l12 12",
  bot: "M12 4v4M5 8h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM9 14h.01M15 14h.01",
  star: "m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2L7 14.2 2 9.3l6.9-1z",
};

function Avatar({ name, agent }: { name: string; agent?: boolean }) {
  const isBot = agent || /agent|bot|phòng/i.test(name);
  return (
    <span className="kb-av" title={name} style={{ background: isBot ? "#4a4a4a" : avatarColor(name) }}>
      {isBot ? <Ic d={P.bot} /> : initials(name)}
    </span>
  );
}

function Label({ text, color }: { text: string; color: string }) {
  return <span className="kb-label" style={{ color, background: `${color}22` }}>{text}</span>;
}

function genView(c: KbCard): { st: string; txt: string; right: string; pct: number } | null {
  const pc = c.photo_counts;
  const ps = c.photoset;
  if (ps && (ps.status === "queued" || ps.status === "running")) {
    const made = pc.total - pc.regenerating - pc.failed;
    return { st: "run", txt: ps.step || "Đang tạo bộ ảnh", right: `${made}/${pc.total}`, pct: Math.max(5, Math.round((made / Math.max(1, pc.total)) * 100)) };
  }
  // Owner 09/12: out of Flow quota is not an error — the server re-queues it by itself
  if (ps?.status === "waiting_quota" || pc.waiting) {
    const at = c.quota_retry_at ?? ps?.retry_at;
    const hhmm = at ? new Date(at * 1000).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Ho_Chi_Minh" }) : "";
    const made = pc.approved + pc.pending;
    return { st: "wait", txt: hhmm ? `Chờ lượt, tự tạo lại lúc ${hhmm}` : "Chờ lượt, tự tạo lại khi có tài khoản còn lượt", right: `${made}/${pc.total}`, pct: Math.round((made / Math.max(1, pc.total)) * 100) };
  }
  if (pc.total > 0) {
    const pct = Math.round((pc.approved / pc.total) * 100);
    if (pc.regenerating) return { st: "run", txt: `Đang tạo lại ${pc.regenerating} ảnh`, right: `${pc.approved}/${pc.total} đạt`, pct };
    if (pc.failed) return { st: "err", txt: `Lỗi tạo lại ${pc.failed} ảnh`, right: `${pc.approved}/${pc.total} đạt`, pct };
    if (pc.approved === pc.total) return { st: "ok", txt: `Đủ ${pc.total}/${pc.total} ảnh đạt`, right: "", pct: 100 };
    return { st: "wait", txt: `${pc.pending} ảnh chờ duyệt`, right: `${pc.approved}/${pc.total} đạt`, pct };
  }
  const g = c.gen;
  if (!g) return null;
  if (g.status === "running") return { st: "run", txt: g.request_status === "queued" ? "Đang xếp hàng" : "Đang tạo ảnh", right: g.type || "", pct: g.request_status === "queued" ? 5 : 55 };
  if (g.status === "done") return { st: "ok", txt: "Tạo xong", right: fmtTime(g.finished_at), pct: 100 };
  if (g.status === "failed") return { st: "err", txt: `Lỗi: ${(g.error || "failed").slice(0, 40)}`, right: "", pct: 30 };
  if (g.status === "missing") return { st: "err", txt: "Node đã bị xoá", right: "", pct: 0 };
  return null;
}

function GenBox({ v }: { v: NonNullable<ReturnType<typeof genView>> }) {
  const bar = v.st === "err" ? "#f66950" : v.st === "ok" ? "#60dbb0" : undefined;
  return (
    <div className={`kb-gen${v.st === "err" ? " kb-gen--err" : ""}`}>
      <div className="kb-gen__row">
        <span className={`kb-dot kb-dot--${v.st}`} />
        <b>{v.txt}</b>
        {v.right && <span className="kb-gen__pct">{v.right}</span>}
      </div>
      <div className="kb-bar"><i style={{ width: `${v.pct}%`, background: bar }} /></div>
    </div>
  );
}

function CardTile({ c, onOpen, onDragStart, dragging }: {
  c: KbCard; onOpen(): void; onDragStart(e: React.DragEvent): void; dragging: boolean;
}) {
  const due = fmtDue(c.due);
  const done = c.checklist.filter((x) => x.done).length;
  const g = genView(c);
  return (
    <div
      className={`kb-card${dragging ? " kb-card--lift" : ""}`}
      draggable
      onDragStart={onDragStart}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
      data-card={c.id}
    >
      {c.cover_media_id && <img className="kb-card__img" src={thumbUrl(c.cover_media_id, 480)} alt="" loading="lazy" draggable={false} />}
      <div className="kb-card__body">
        {c.labels.length > 0 && (
          <div className="kb-labels">{c.labels.map((l, i) => <Label key={i} text={l.text} color={labelColor(l)} />)}</div>
        )}
        <div>
          {c.code && <div className="kb-card__code">{c.code}</div>}
          <div className="kb-card__title">{c.title}</div>
        </div>
        {g && <GenBox v={g} />}
        <div className="kb-meta">
          {due.text && <span className={due.cls}><Ic d={P.cal} />{due.text}</span>}
          {c.checklist.length > 0 && <span><Ic d={P.check} />{done}/{c.checklist.length}</span>}
          {c.comment_count > 0 && <span><Ic d={P.msg} />{c.comment_count}</span>}
          {c.assignees[0] && <Avatar name={c.assignees[0]} />}
        </div>
      </div>
    </div>
  );
}

export function KanbanPage() {
  const user = useSessionStore((s) => s.user);
  const isAdmin = user?.role === "admin";
  const [boards, setBoards] = useState<KbBoardSummary[] | null>(null);
  const [boardId, setBoardId] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(LS_BOARD);
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });
  const [board, setBoard] = useState<KbBoard | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [openCard, setOpenCard] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ card: number; list: number | null; index: number } | null>(null);
  const [addingIn, setAddingIn] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [tab, setTab] = useState<number | null>(null);
  const [newCard, setNewCard] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const boardRef = useRef<HTMLDivElement>(null);

  const loadBoards = useCallback(async () => {
    try {
      const list = await kb.boards(isAdmin);
      setBoards(list);
      if (list.length && (boardId === null || !list.some((b) => b.id === boardId))) setBoardId(list[0].id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [isAdmin, boardId]);

  const loadBoard = useCallback(async () => {
    if (boardId === null) return;
    try {
      setBoard(await kb.board(boardId));
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [boardId]);

  useEffect(() => { void loadBoards(); }, [loadBoards]);
  useEffect(() => {
    if (boardId === null) return;
    try { localStorage.setItem(LS_BOARD, String(boardId)); } catch { /* ignore */ }
    void loadBoard();
    const t = window.setInterval(() => { if (!document.hidden) void loadBoard(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [boardId, loadBoard]);

  const lists = useMemo(() => [...(board?.lists ?? [])].sort((a, b) => a.pos - b.pos || a.id - b.id), [board]);
  // Owner 09/12: every account sees every board; only the board's owner or an admin edits it.
  const ro = board?.can_edit === false;
  const cardsByList = useMemo(() => {
    const m = new Map<number, KbCard[]>();
    const needle = q.trim().toLowerCase();
    for (const l of lists) m.set(l.id, []);
    for (const c of board?.cards ?? []) {
      if (needle) {
        const hay = [c.title, c.code, ...c.labels.map((l) => l.text), ...c.assignees].join(" ").toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      m.get(c.list_id)?.push(c);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.pos - b.pos || a.id - b.id);
    return m;
  }, [board, lists, q]);
  const people = useMemo(() => {
    const s = new Set<string>();
    for (const c of board?.cards ?? []) c.assignees.forEach((a) => s.add(a));
    return [...s].slice(0, 5);
  }, [board]);

  async function newBoard() {
    const name = window.prompt("Tên bảng Kanban mới", "Bảng mới");
    if (!name?.trim()) return;
    const b = await kb.createBoard(name.trim());
    setBoardId(b.id);
    setBoard(b);
    void loadBoards();
    setMenu(false);
  }

  async function renameBoard() {
    if (!board) return;
    const name = window.prompt("Đổi tên bảng", board.name);
    if (!name?.trim()) return;
    setBoard(await kb.renameBoard(board.id, name.trim()));
    void loadBoards();
    setMenu(false);
  }

  async function deleteBoard() {
    if (!board || !window.confirm(`Xoá bảng "${board.name}" và toàn bộ thẻ?`)) return;
    await kb.deleteBoard(board.id);
    setBoard(null);
    setBoardId(null);
    setMenu(false);
    void loadBoards();
  }

  async function addList() {
    if (!board) return;
    const name = window.prompt("Tên cột mới");
    if (!name?.trim()) return;
    await kb.createList(board.id, name.trim());
    void loadBoard();
  }

  async function addCard(listId: number, title: string) {
    if (!board || !title.trim()) return;
    await kb.createCard(board.id, listId, title.trim());
    void loadBoard();
  }

  // ── drag & drop (native HTML5) ──
  function dropIndex(listEl: HTMLElement, y: number, cardId: number): number {
    const tiles = [...listEl.querySelectorAll<HTMLElement>("[data-card]")].filter((t) => Number(t.dataset.card) !== cardId);
    let i = 0;
    for (const t of tiles) {
      const r = t.getBoundingClientRect();
      if (y > r.top + r.height / 2) i++;
    }
    return i;
  }

  async function onDrop(listId: number) {
    const d = drag;
    setDrag(null);
    if (!d || !board) return;
    const card = board.cards.find((c) => c.id === d.card);
    if (!card) return;
    // optimistic
    setBoard({ ...board, cards: board.cards.map((c) => (c.id === d.card ? { ...c, list_id: listId, pos: d.index - 0.5 } : c)) });
    try {
      await kb.moveCard(d.card, listId, d.index);
    } finally {
      void loadBoard();
    }
  }

  const showTabs = lists.length > 0;

  return (
    <div className="page page--kanban">
      <div className="kb-head">
        <h1 className="page__title">Kanban</h1>
        <div style={{ position: "relative" }}>
          <button type="button" className="kb-boardsel" onClick={() => setMenu((v) => !v)}>
            {board?.name ?? (boards?.length === 0 ? "Chưa có bảng" : "…")} <Ic d={P.chev} />
          </button>
          {menu && (
            <div className="kb-menu" onMouseLeave={() => setMenu(false)}>
              {(boards ?? []).map((b) => (
                <button key={b.id} type="button" className={`kb-menu__it${b.id === boardId ? " kb-menu__it--on" : ""}`}
                  onClick={() => { setBoardId(b.id); setMenu(false); }}>
                  <span>{b.name}{b.owner_name ? <span className="kb-menu__owner"> · {b.owner_name}</span> : null}</span>
                  <span className="kb-col__count">{b.card_count}</span>
                </button>
              ))}
              <div className="kb-menu__sep" />
              <button type="button" className="kb-menu__it" onClick={() => void newBoard()}><IconPlus size={12} /> Bảng mới</button>
              {board && !ro && <button type="button" className="kb-menu__it" onClick={() => void renameBoard()}>Đổi tên bảng</button>}
              {board && !ro && board.can_delete !== false && <button type="button" className="kb-menu__it kb-menu__it--bad" onClick={() => void deleteBoard()}>Xoá bảng</button>}
            </div>
          )}
        </div>
        <span className="kb-spacer" />
        <input className="kb-search" placeholder="Tìm thẻ theo tên, mã, nhãn…" value={q} onChange={(e) => setQ(e.target.value)} />
        {people.length > 0 && <div className="kb-avatars">{people.map((p) => <Avatar key={p} name={p} />)}</div>}
        {board && lists[0] && (
          <button type="button" className="accounts-btn" onClick={() => setBatchOpen(true)} title="Redesign hàng loạt: nhiều ảnh mẫu → mỗi ảnh 1 SKU × 6 ảnh">
            Hàng loạt
          </button>
        )}
        {board && lists[0] && (
          <button type="button" className="page__cta" onClick={() => setNewCard(true)}>
            <IconPlus size={13} /> <span className="kb-cta-txt">Thẻ mới</span>
          </button>
        )}
      </div>

      {err && <div className="page__empty" style={{ color: "#f66950" }}>{err}</div>}

      {boards && boards.length === 0 && (
        <div className="page__empty">
          Chưa có bảng Kanban nào.{" "}
          <button type="button" className="accounts-btn" onClick={() => void newBoard()}>Tạo bảng đầu tiên</button>
        </div>
      )}

      {board && showTabs && (
        <div className="kb-tabs">
          {lists.map((l) => (
            <button key={l.id} type="button" className={`footer-tab${(tab ?? lists[0].id) === l.id ? " footer-tab--active" : ""}`}
              onClick={() => {
                setTab(l.id);
                boardRef.current?.querySelector<HTMLElement>(`[data-list="${l.id}"]`)?.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
              }}>
              {l.name} {cardsByList.get(l.id)?.length ?? 0}
            </button>
          ))}
        </div>
      )}

      {board && (
        <div className="kb-board" ref={boardRef}>
          {lists.map((l) => {
            const cards = cardsByList.get(l.id) ?? [];
            const over = drag?.list === l.id;
            return (
              <div
                key={l.id}
                data-list={l.id}
                className={`kb-col${over ? " kb-col--drop" : ""}`}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  const idx = dropIndex(e.currentTarget, e.clientY, drag.card);
                  if (drag.list !== l.id || drag.index !== idx) setDrag({ ...drag, list: l.id, index: idx });
                }}
                onDrop={(e) => { e.preventDefault(); void onDrop(l.id); }}
              >
                <ListHead list={l} count={cards.length} canDelete={board.can_delete !== false} onChanged={loadBoard} />
                <div className="kb-col__body">
                  {cards.map((c, i) => (
                    <FragmentWithGhost key={c.id} show={over && drag?.index === i && drag.card !== c.id}>
                      <CardTile
                        c={c}
                        dragging={drag?.card === c.id}
                        onOpen={() => setOpenCard(c.id)}
                        onDragStart={(e) => {
                          if (ro) { e.preventDefault(); return; }
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", String(c.id));
                          setDrag({ card: c.id, list: null, index: i });
                        }}
                      />
                    </FragmentWithGhost>
                  ))}
                  {over && drag && drag.index >= cards.filter((c) => c.id !== drag.card).length && <div className="kb-card kb-card--ghost" />}
                </div>
                {addingIn === l.id ? (
                  <AddCard onAdd={(t) => void addCard(l.id, t)} onClose={() => setAddingIn(null)} />
                ) : (
                  <button type="button" className="kb-col__add" onClick={() => setNewCard(true)}
                    onContextMenu={(e) => { e.preventDefault(); if (!ro) setAddingIn(l.id); }}
                    title="Tạo thẻ + bộ ảnh SP (chuột phải: thẻ trống chỉ có tên)">
                    <IconPlus size={12} /> Thêm thẻ
                  </button>
                )}
              </div>
            );
          })}
          {!ro && (
            <div className="kb-col kb-col--new">
              <button type="button" className="kb-col__add" style={{ margin: "10px 8px" }} onClick={() => void addList()}>
                <IconPlus size={12} /> Thêm cột
              </button>
            </div>
          )}
        </div>
      )}

      {batchOpen && board && (
        <BatchDialog boardId={board.id} onClose={() => setBatchOpen(false)}
          onCreated={() => { void loadBoards(); void loadBoard(); }} />
      )}

      {newCard && board && (
        <NewCardDialog
          boardId={board.id}
          boardName={board.name}
          onClose={() => setNewCard(false)}
          onCreated={(c) => { setNewCard(false); void loadBoards();
            if (c.board_id !== boardId) setBoardId(c.board_id); else void loadBoard();
            setOpenCard(c.id); }}
        />
      )}

      {openCard !== null && board && (
        <CardDetail
          cardId={openCard}
          board={board}
          onClose={() => setOpenCard(null)}
          onChanged={loadBoard}
        />
      )}
    </div>
  );
}

function FragmentWithGhost({ show, children }: { show: boolean; children: ReactNode }) {
  return (
    <>
      {show && <div className="kb-card kb-card--ghost" />}
      {children}
    </>
  );
}

function ListHead({ list, count, canDelete = true, onChanged }: { list: KbBoard["lists"][number]; count: number; canDelete?: boolean; onChanged(): void }) {
  const [menu, setMenu] = useState(false);
  async function rename() {
    const name = window.prompt("Đổi tên cột", list.name);
    if (name?.trim()) await kb.updateList(list.id, { name: name.trim() });
    setMenu(false);
    onChanged();
  }
  async function setAuto(v: string) {
    await kb.updateList(list.id, { auto_status: v });
    setMenu(false);
    onChanged();
  }
  async function del() {
    try {
      await kb.deleteList(list.id);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
    setMenu(false);
    onChanged();
  }
  return (
    <div className="kb-col__head" style={{ position: "relative" }}>
      <button type="button" className="kb-col__name" onClick={() => setMenu((v) => !v)} title="Đổi tên, luật tự chuyển, xoá cột">
        {list.name}
      </button>
      <span className="kb-col__count">{count}</span>
      {list.auto_status && (
        <span className="kb-col__auto" title={`Thẻ có luồng tạo ảnh tự chuyển vào cột này khi: ${AUTO_LABEL[list.auto_status]}`}>
          <Ic d={P.zap} />{AUTO_LABEL[list.auto_status]}
        </span>
      )}
      {menu && (
        <div className="kb-menu" style={{ top: 36, left: 8 }} onMouseLeave={() => setMenu(false)}>
          <button type="button" className="kb-menu__it" onClick={() => void rename()}>Đổi tên cột</button>
          <div className="kb-menu__sep" />
          <div className="kb-menu__t">Tự chuyển thẻ vào cột khi</div>
          {(["", "running", "done", "failed", "complete"] as const).map((k) => (
            <button key={k} type="button" className={`kb-menu__it${(list.auto_status ?? "") === k ? " kb-menu__it--on" : ""}`} onClick={() => void setAuto(k)}>
              {k ? <><Ic d={P.zap} />{AUTO_LABEL[k]}</> : "Không tự chuyển"}
            </button>
          ))}
          {canDelete && <div className="kb-menu__sep" />}
          {canDelete && <button type="button" className="kb-menu__it kb-menu__it--bad" onClick={() => void del()}>Xoá cột</button>}
        </div>
      )}
    </div>
  );
}

function AddCard({ onAdd, onClose }: { onAdd(t: string): void; onClose(): void }) {
  const [t, setT] = useState("");
  return (
    <div style={{ padding: "0 8px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
      <input
        autoFocus
        className="kb-input"
        placeholder="Tên thẻ…"
        value={t}
        onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && t.trim()) { onAdd(t); setT(""); }
          if (e.key === "Escape") onClose();
        }}
      />
      <div className="kb-btnrow">
        <button type="button" className="accounts-btn" onClick={onClose}>Huỷ</button>
        <button type="button" className="page__cta" style={{ justifyContent: "center" }} onClick={() => { if (t.trim()) { onAdd(t); setT(""); } }}>Thêm</button>
      </div>
    </div>
  );
}

// ── Card detail ───────────────────────────────────────────────────────────

const PH_TAG: Record<KbPhoto["status"], [string, string, string]> = {
  approved: ["Đạt", "kb-ph__tag--ok", P.tick],
  rejected: ["Từ chối", "kb-ph__tag--bad", P.x],
  regenerating: ["Đang tạo lại", "kb-ph__tag--run", P.zap],
  failed: ["Lỗi tạo lại", "kb-ph__tag--bad", P.x],
  pending: ["Chờ duyệt", "", P.cal],
};

function CardDetail({ cardId, board, onClose, onChanged }: {
  cardId: number; board: KbBoard; onClose(): void; onChanged(): void;
}) {
  const [c, setC] = useState<KbCard | null>(null);
  const [lb, setLb] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newPerson, setNewPerson] = useState("");
  const [newCheck, setNewCheck] = useState("");
  const [comment, setComment] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const ro = board.can_edit === false;
  const boxRef = useRef<HTMLDivElement>(null);
  useReadOnly(boxRef, ro);
  const setView = useViewStore((s) => s.setView);
  const switchBoard = useBoardStore((s) => s.switchBoard);

  // 09/12 perf: approving 5 photos in a row fired card + board refetches per click
  // (each re-syncing the whole board). Now: optimistic update, one debounced
  // refresh after the burst, and polls never overwrite an action still in flight.
  const inflight = useRef(0);
  const load = useCallback(async () => {
    try {
      const out = await kb.card(cardId);
      if (inflight.current === 0) setC(out);
    } catch {
      onClose();
    }
  }, [cardId, onClose]);
  const refreshT = useRef<number | null>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const refreshSoon = useCallback(() => {
    if (refreshT.current !== null) window.clearTimeout(refreshT.current);
    refreshT.current = window.setTimeout(() => {
      refreshT.current = null;
      void load();
      onChangedRef.current();
    }, 1200);
  }, [load]);
  useEffect(() => () => { if (refreshT.current !== null) window.clearTimeout(refreshT.current); }, []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && lb === null) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [lb, onClose]);

  const [doing, setDoing] = useState<Set<number>>(new Set());
  function putPhoto(np: KbPhoto) {
    setC((cc) => (cc ? { ...cc, photos: (cc.photos ?? []).map((x) => (x.id === np.id ? np : x)) } : cc));
  }
  // Owner 09/12: "bấm 1 lần chưa ăn" — every photo action locks its button,
  // shows the new state at once, then refreshes card + board.
  async function act(id: number, fn: () => Promise<KbPhoto>, optimistic?: Partial<KbPhoto>) {
    if (doing.has(id)) return;
    const before = c?.photos?.find((x) => x.id === id);
    if (optimistic && before) putPhoto({ ...before, ...optimistic });
    setDoing((d) => new Set(d).add(id));
    inflight.current += 1;
    try {
      putPhoto(await fn());
    } catch (e) {
      if (optimistic && before) putPhoto(before);
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      inflight.current -= 1;
      setDoing((d) => { const n = new Set(d); n.delete(id); return n; });
      refreshSoon();
    }
  }

  async function patch(p: Record<string, unknown>) {
    const out = await kb.updateCard(cardId, p);
    setC(out);
    onChanged();
  }

  if (!c) return null;
  const list = board.lists.find((l) => l.id === c.list_id);
  const wr = (p: KbPhoto) => (p.is_reference ? 0 : p.is_white ? 1 : 2);
  const photos = (c.photos ?? []).slice().sort((a, b) => wr(a) - wr(b) || a.pos - b.pos || a.id - b.id);
  const pc = c.photo_counts;
  const doneCheck = c.checklist.filter((x) => x.done).length;
  const rejects = photos.filter((p) => p.reject?.reason || p.reject?.chips?.length);
  const g = genView(c);
  const due = fmtDue(c.due);

  async function uploadPhotos(files: FileList) {
    setBusy(true);
    try {
      for (const f of Array.from(files)) {
        const up = await uploadImageLocal(f);
        await kb.addPhoto(cardId, f.name.replace(/\.[^.]+$/, ""), up.media_id);
      }
      await load();
      onChanged();
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function openNode() {
    if (!c?.gen?.flow_board_id) return;
    await switchBoard(c.gen.flow_board_id);
    setView("canvas");
  }

  return (
    <div className="tpl-dialog__backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tpl-dialog kb-detail" role="dialog" aria-label={c.title} ref={boxRef}>
        <div className="kb-detail__head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <input
              className="kb-title-input tpl-dialog__title"
              defaultValue={c.title}
              key={`t${c.id}-${c.updated_at}`}
              onBlur={(e) => e.target.value.trim() && e.target.value !== c.title && void patch({ title: e.target.value.trim() })}
            />
            <div className="kb-detail__sub">
              {c.code ? `${c.code} · ` : ""}cột <b style={{ color: "var(--fg-2)" }}>{list?.name}</b>
              {c.created_by ? ` · tạo bởi ${c.created_by}` : ""}
            </div>
          </div>
          <span data-ro-ok><button type="button" className="kb-x" onClick={onClose} aria-label="Đóng"><IconClose size={14} /></button></span>
        </div>

        <div className="kb-detail__grid">
          <div>
            <div className="kb-sec">
              <div className="kb-sec__t">
                Ảnh sản phẩm
                <span className="kb-sec__r">
                  {pc.total ? `${pc.total} ảnh · ${pc.approved} đạt` : `${photos.length} ảnh`}
                  {pc.rejected + pc.failed ? ` · ${pc.rejected + pc.failed} từ chối/lỗi` : ""}
                  {pc.regenerating ? ` · ${pc.regenerating} ${c.photoset?.status === "waiting_quota" || c.photoset?.status === "queued" ? "chờ tạo lại" : "đang tạo lại"}` : ""}
                  {pc.pending ? ` · ${pc.pending} chờ duyệt` : ""}
                </span>
              </div>
              {c.photoset && (
                <div className="kb-pset">
                  <span className={`kb-dot kb-dot--${c.photoset.status === "done" ? "ok" : c.photoset.status === "failed" || c.photoset.status === "partial" ? "err" : "run"}`} />
                  <span className="kb-pset__t">
                    <b>{c.photoset.step || "Bộ ảnh SP"}</b>
                    {c.photoset.folder && <small title={c.photoset.folder}>Thư mục: {c.photoset.folder}</small>}
                    {(c.photoset.ai_guessed?.length ?? 0) > 0 && <small>AI tự đoán: {c.photoset.ai_guessed!.join(", ")}</small>}
                  </span>
                  {(c.photoset.status === "partial" || c.photoset.status === "failed") && (
                    <button type="button" className="accounts-btn" onClick={async () => { await kb.retryPhotoset(c.id); void load(); onChanged(); }}>Chạy lại ảnh lỗi</button>
                  )}
                  {c.photoset.kind === "toe" && (
                    <button type="button" className="accounts-btn" disabled={c.photoset.status === "toe_running"} onClick={async () => { await kb.toePhotos(c.id); void load(); onChanged(); }}>Tạo bộ ảnh chân</button>
                  )}
                  {(c.photoset.files?.length ?? 0) > 0 && (
                    <a className="accounts-btn" href={kb.photosetZipUrl(c.id)} download>Tải bộ ảnh (.zip)</a>
                  )}
                </div>
              )}
              {c.photoset?.thumb && (
                <div className="kb-pset">
                  <span className={`kb-dot kb-dot--${c.photoset.thumb.status === "done" ? "ok" : c.photoset.thumb.status === "failed" || c.photoset.thumb.status === "canva_down" ? "err" : "run"}`} />
                  <span className="kb-pset__t">
                    <b>Thumbnail Canva: {c.photoset.thumb.step || c.photoset.thumb.status}</b>
                    {c.photoset.thumb.error && <small>{c.photoset.thumb.error}</small>}
                    {c.photoset.thumb.status === "canva_down" && (
                      <small>Kết nối lại Canva: máy chính → Orca, phiên Claude Code gõ /mcp → canva → Authenticate (hoặc claude.ai → Settings → Connectors → Canva), rồi bấm Chạy lại.</small>
                    )}
                  </span>
                  {(c.photoset.thumb.status === "failed" || c.photoset.thumb.status === "canva_down") && (
                    <button type="button" className="accounts-btn" onClick={async () => { await kb.retryThumb(c.id); void load(); onChanged(); }}>Chạy lại thumbnail</button>
                  )}
                </div>
              )}
              <div className="kb-ph">
                {photos.map((p, i) => {
                  const waiting = !!c.photoset && !p.media_id && !p.is_reference && (p.status === "regenerating" || c.photoset?.status === "waiting_quota");
                  if (waiting) return (
                    <div key={p.id} className="kb-ph__it" style={{ aspectRatio: "1", display: "grid", placeContent: "center", textAlign: "center", background: "#f1f5f9", color: "#334155", cursor: "default" }}>
                      <b>{p.label}</b>
                      <span>{p.request_id && c.photoset?.status === "running" ? "Đang tạo" : "Chờ tạo lại"} · NB3</span>
                    </div>
                  );
                  const tag = p.is_reference ? (["Ảnh chuẩn", "kb-ph__tag--ok", P.star] as const) : PH_TAG[p.status];
                  return (
                    <div key={p.id}
                      className={`kb-ph__it${p.status === "rejected" || p.status === "failed" ? " kb-ph__it--bad" : ""}${p.status === "regenerating" ? " kb-ph__it--run" : ""}`}
                      onClick={() => setLb(i)}>
                      {p.media_id ? <img src={thumbUrl(p.media_id, 480)} alt="" loading="lazy" /> : <div style={{ aspectRatio: "1" }} />}
                      <span className={`kb-ph__tag ${tag[1]}`}><Ic d={tag[2]} />{tag[0]}</span>
                      {p.status === "pending" && !p.is_reference && (
                        <span className="kb-ph__acts" onClick={(e) => e.stopPropagation()}>
                          <button type="button" title="Duyệt ảnh này" disabled={doing.has(p.id)} onClick={() => void act(p.id, () => kb.approve(p.id), { status: "approved" })}>
                            <Ic d={P.tick} style={{ color: "#60dbb0" }} />
                          </button>
                          <button type="button" title="Từ chối, yêu cầu làm lại" onClick={() => setLb(i)}>
                            <Ic d={P.x} style={{ color: "#f66950" }} />
                          </button>
                        </span>
                      )}
                      {p.status === "regenerating" && <div className="kb-bar"><i style={{ width: p.request_id ? "55%" : "15%" }} /></div>}
                      {!p.is_reference && !p.is_white && p.media_id && (
                        <span className={`kb-ph__model${p.model_nb3 === false || p.needs_nb3 ? " kb-ph__model--bad" : p.model_nb3 ? " kb-ph__model--ok" : ""}`}
                          title={(p.model ? `Tạo bằng ${p.model}` : "Ảnh cũ chưa ghi model") + (p.model_nb3 === false || p.needs_nb3 ? " — cần tạo lại bằng Nano Banana 3" : "")
                            + (p.edits_used ? ` · đã sửa ${p.edits_used} lần` : "")}>
                          {modelShort(p.model)}{p.model_nb3 === false || p.needs_nb3 ? " · cần tạo lại NB3" : ""}{p.edits_used ? " · đã sửa" : ""}
                        </span>
                      )}
                      <span className="kb-ph__type">{i + 1}/{photos.length}{p.label ? ` · ${p.label}` : ""}</span>
                    </div>
                  );
                })}
                <button type="button" className="kb-up" onClick={() => fileRef.current?.click()} disabled={busy}>
                  <IconUpload size={15} />{busy ? "Đang tải…" : "Thêm ảnh"}
                </button>
                <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} multiple style={{ display: "none" }}
                  onChange={(e) => { if (e.target.files?.length) void uploadPhotos(e.target.files); e.target.value = ""; }} />
              </div>
            </div>

            {rejects.length > 0 && (
              <div className="kb-sec">
                <div className="kb-sec__t">Yêu cầu làm lại</div>
                {rejects.map((p) => {
                  const idx = photos.indexOf(p) + 1;
                  const run = p.status === "regenerating";
                  return (
                    <div key={p.id} className="kb-rej" style={run ? { borderColor: "var(--accent-tint)" } : undefined}>
                      <div className="kb-rej__h">
                        <Ic d={run ? P.zap : P.x} style={{ color: run ? "var(--accent-0)" : "#f66950" }} />
                        Ảnh {idx}{p.label ? ` · ${p.label}` : ""}
                        <small>{p.reject.by} · {fmtTime(p.reject.at)}</small>
                      </div>
                      <div className="kb-rej__r">“{[...(p.reject.chips ?? []), p.reject.reason].filter(Boolean).join("; ")}”</div>
                      {p.reject.analysis && (
                        <div className="kb-rej__ai"><b style={{ color: "var(--fg-1)" }}>AI phân tích:</b> {p.reject.analysis}</div>
                      )}
                      <div className="kb-gen__row" style={{ color: "var(--fg-3)" }}>
                        <span className={`kb-dot kb-dot--${run ? "run" : p.status === "failed" ? "err" : p.status === "pending" ? "wait" : "ok"}`} />
                        {run ? (p.request_id ? <b>Đang tạo lại</b> : <b>AI đang phân tích…</b>)
                          : p.status === "failed" ? <>Lỗi: {p.reject.error}</>
                          : p.status === "pending" ? <>Đã tạo lại, chờ anh duyệt</>
                          : p.status === "approved" ? <>Đã duyệt bản mới</> : <>Đã từ chối</>}
                        {p.status === "failed" && <span style={{ marginLeft: "auto" }}>{NB3_CHIP}</span>}
                        {p.status === "failed" && (
                          <button type="button" className="accounts-btn" style={{ height: 26 }}
                            disabled={doing.has(p.id)} onClick={() => void act(p.id, () => kb.regenerate(p.id))}>
                            {doing.has(p.id) ? "Đang gửi…" : "Thử lại"}
                          </button>
                        )}
                        {run && <span className="kb-gen__pct">lần {p.history.length}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="kb-sec">
              <div className="kb-sec__t">Mô tả</div>
              <textarea
                className="kb-ta"
                key={`d${c.id}-${c.updated_at}`}
                defaultValue={c.description}
                placeholder="Thêm mô tả…"
                onBlur={(e) => e.target.value !== c.description && void patch({ description: e.target.value })}
              />
            </div>

            <div className="kb-sec">
              <div className="kb-sec__t">Checklist <span className="kb-sec__r">{doneCheck}/{c.checklist.length}</span></div>
              {c.checklist.length > 0 && <div className="kb-bar"><i style={{ width: `${(doneCheck / c.checklist.length) * 100}%` }} /></div>}
              {c.checklist.map((x, i) => (
                <div key={i} className={`kb-check${x.done ? " kb-check--done" : ""}`}>
                  <button type="button" className={`kb-box${x.done ? " kb-box--on" : ""}`}
                    onClick={() => void patch({ checklist: c.checklist.map((y, j) => (j === i ? { ...y, done: !y.done } : y)) })}>
                    {x.done && <Ic d={P.tick} style={{ color: "#fff" }} />}
                  </button>
                  <span>{x.text}</span>
                  {x.can_delete !== false && (
                    <button type="button" className="kb-mini" title="Xoá" onClick={() => void patch({ checklist: c.checklist.filter((_, j) => j !== i) })}>
                      <IconTrash size={12} />
                    </button>
                  )}
                </div>
              ))}
              <input className="kb-input" placeholder="Thêm việc, Enter để lưu…" value={newCheck} onChange={(e) => setNewCheck(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newCheck.trim()) { void patch({ checklist: [...c.checklist, { text: newCheck.trim(), done: false }] }); setNewCheck(""); }
                }} />
            </div>

            <div className="kb-sec">
              <div className="kb-sec__t">Bình luận</div>
              {(c.comments ?? []).map((m) => (
                <div key={m.id} className={`kb-cmt${m.is_agent ? " kb-cmt--bot" : ""}`}>
                  <Avatar name={m.author} agent={m.is_agent} />
                  <div className="kb-cmt__b">
                    <div className="kb-cmt__n">{m.author}<small>{fmtTime(m.created_at)}</small></div>
                    <div className="kb-cmt__t">{m.text}</div>
                  </div>
                  {m.can_delete && (
                    <button type="button" className="kb-mini" title="Xoá bình luận"
                      onClick={async () => { if (window.confirm("Xoá bình luận này?")) { await kb.deleteComment(m.id); void load(); onChanged(); } }}>
                      <IconTrash size={12} />
                    </button>
                  )}
                </div>
              ))}
              <input data-ro-ok className="kb-input" placeholder="Viết bình luận, Enter để gửi…" value={comment} onChange={(e) => setComment(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === "Enter" && comment.trim()) { await kb.comment(cardId, comment.trim()); setComment(""); void load(); onChanged(); }
                }} />
            </div>

            {(c.activity ?? []).length > 0 && (
              <div className="kb-sec">
                <div className="kb-sec__t">Lịch sử sửa</div>
                {[...(c.activity ?? [])].reverse().slice(0, 30).map((a, i) => (
                  <div key={i} className="kb-act"><b>{a.by}</b> {a.what}<small>{fmtTime(a.at)}</small></div>
                ))}
              </div>
            )}
          </div>

          <div className="kb-side">
            {(c.gen || pc.total > 0) && (
              <div className="kb-flow">
                <div className="kb-flow__t"><Ic d={P.zap} style={{ color: "var(--accent-0)" }} />Luồng tạo ảnh</div>
                {c.gen && (
                  <div className="kb-flow__l">
                    Node <b style={{ color: "var(--fg-1)" }}>#{c.gen.node_short_id ?? c.gen.node_id}</b>
                    {c.gen.type ? ` (${c.gen.type})` : ""}
                  </div>
                )}
                {g && <GenBox v={g} />}
                {c.gen?.request_id && (
                  <div className="kb-gen__row" style={{ color: "var(--fg-4)" }}>
                    Request #{c.gen.request_id}{c.gen.started_at ? ` · bắt đầu ${fmtTime(c.gen.started_at)}` : ""}
                  </div>
                )}
                {board.lists.filter((l) => l.auto_status).map((l) => (
                  <div key={l.id} className="kb-flow__rule" style={l.auto_status === "failed" ? { color: "#f66950" } : undefined}>
                    <Ic d={P.zap} />{AUTO_LABEL[l.auto_status!]} → {l.name}
                  </div>
                ))}
                <div className="kb-flow__rule" style={{ color: "#f66950" }}><Ic d={P.zap} />Từ chối ảnh → AI phân tích + tạo lại</div>
                {c.gen?.flow_board_id && (
                  <button type="button" data-ro-ok className="accounts-btn" style={{ gap: 6 }} onClick={() => void openNode()}>
                    <IconExternal size={12} /> Mở Flow trên canvas
                  </button>
                )}
              </div>
            )}

            <div className="kb-field">
              <span className="kb-field__l">Cột</span>
              <select className="kb-field__v kb-select" value={c.list_id}
                onChange={async (e) => { await kb.moveCard(c.id, Number(e.target.value), 9999); void load(); onChanged(); }}>
                {board.lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </div>

            <div className="kb-field">
              <span className="kb-field__l">Người phụ trách</span>
              <div className="kb-field__v" style={{ padding: "6px 8px" }}>
                {c.assignees.map((a) => (
                  <span key={a} className="kb-person">
                    <Avatar name={a} />{a}
                    <button type="button" className="kb-mini" onClick={() => void patch({ assignees: c.assignees.filter((x) => x !== a) })}><Ic d={P.x} size={10} /></button>
                  </span>
                ))}
                <input className="kb-inline" placeholder="+ Thêm" value={newPerson} onChange={(e) => setNewPerson(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newPerson.trim()) { void patch({ assignees: [...c.assignees, newPerson.trim()] }); setNewPerson(""); }
                  }} />
              </div>
            </div>

            <div className="kb-field">
              <span className="kb-field__l">Hạn</span>
              <div className={`kb-field__v ${due.cls}`}>
                <Ic d={P.cal} />
                <input type="date" className="kb-inline" value={c.due ?? ""} onChange={(e) => void patch({ due: e.target.value || "" })} />
              </div>
            </div>

            <div className="kb-field">
              <span className="kb-field__l">Nhãn</span>
              <div className="kb-field__v" style={{ padding: "6px 8px" }}>
                {c.labels.map((l, i) => (
                  <button key={i} type="button" className="kb-label" style={{ color: labelColor(l), background: `${labelColor(l)}22`, cursor: "pointer" }}
                    title="Bấm để xoá nhãn" onClick={() => void patch({ labels: c.labels.filter((_, j) => j !== i) })}>
                    {l.text}
                  </button>
                ))}
                <input className="kb-inline" placeholder="+ Nhãn" value={newLabel} onChange={(e) => setNewLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newLabel.trim()) { void patch({ labels: [...c.labels, { text: newLabel.trim(), color: "" }] }); setNewLabel(""); }
                  }} />
              </div>
            </div>

            <div className="kb-field">
              <span className="kb-field__l">Gắn node tạo ảnh (id)</span>
              <input className="kb-input" key={`n${c.id}-${c.node_id}`} defaultValue={c.node_id ?? ""} placeholder="Ví dụ 1234"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  const n = v ? Number(v) : 0;
                  if ((n || null) !== c.node_id && !Number.isNaN(n)) void patch({ node_id: n }).catch((er) => window.alert(String(er)));
                }} />
            </div>

            <div className="kb-field">
              <span className="kb-field__l">API / MCP cho agent</span>
              <div className="kb-api">{`PATCH /api/kanban/cards/${c.code || c.id}\nMCP: kanban_upsert_card`}</div>
            </div>

            {c.can_delete !== false && (
              <button type="button" className="accounts-btn" style={{ color: "#f66950" }}
                onClick={async () => { if (window.confirm("Xoá thẻ này?")) { await kb.deleteCard(c.id); onChanged(); onClose(); } }}>
                Xoá thẻ
              </button>
            )}
          </div>
        </div>
      </div>

      {lb !== null && photos[lb] && (
        <PhotoViewer ro={ro} photos={photos} index={lb} code={c.code} onIndex={setLb} onClose={() => setLb(null)}
          onChanged={refreshSoon} onPhoto={putPhoto} onApprove={(id) => act(id, () => kb.approve(id), { status: "approved" })} />
      )}
    </div>
  );
}

function PhotoViewer({ ro = false, photos, index, code, onIndex, onClose, onChanged, onPhoto, onApprove }: {
  ro?: boolean; photos: KbPhoto[]; index: number; code: string | null; onIndex(i: number): void; onClose(): void; onChanged(): void;
  onApprove(id: number): Promise<void>;
  onPhoto(p: KbPhoto): void;
}) {
  const lbRef = useRef<HTMLDivElement>(null);
  useReadOnly(lbRef, ro);
  const p = photos[index];
  const [chips, setChips] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setChips([]); setReason(""); setFix(null); }, [p.id]);
  // "Sửa móng này" (Owner 09/12): box 1 nail on the photo → pick the matching flat-lay nail → NB3 region edit
  type Box = { x: number; y: number; w: number; h: number };
  const [fix, setFix] = useState<null | { sel: Box | null; pick: { row: number; col: number } | null; note: string }>(null);
  const [picker, setPicker] = useState<null | { media_id: string; cells: { row: number; col: number; x: number; y: number; w: number; h: number }[] }>(null);
  const [pickErr, setPickErr] = useState("");
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [, force] = useState(0);
  useEffect(() => {
    if (!fix || picker) return;
    kb.nailPicker(p.card_id).then(setPicker).catch((e) => setPickErr(e instanceof Error ? e.message : String(e)));
  }, [fix, picker, p.card_id]);
  const fixOn = !!fix;
  useEffect(() => { // phone: the side panel sits below the photo — bring the photo back to box the nail
    if (fixOn) imgRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [fixOn]);
  useEffect(() => {
    const r = () => force((n) => n + 1);
    window.addEventListener("resize", r);
    return () => window.removeEventListener("resize", r);
  }, []);
  function relPt(e: RPointerEvent) {
    const r = imgRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }
  const fixing = p.reject?.fix?.status === "running";
  async function sendFix() {
    if (!fix?.sel || !fix.pick) return;
    setBusy(true);
    try {
      onPhoto(await kb.fixNail(p.id, { ...fix.sel, ...fix.pick, note: fix.note }));
      setFix(null);
      onChanged();
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const im = imgRef.current;
  const selStyle = fix?.sel && im ? {
    left: im.offsetLeft + fix.sel.x * im.offsetWidth, top: im.offsetTop + fix.sel.y * im.offsetHeight,
    width: fix.sel.w * im.offsetWidth, height: fix.sel.h * im.offsetHeight,
  } : null;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") onIndex((index - 1 + photos.length) % photos.length);
      if (e.key === "ArrowRight") onIndex((index + 1) % photos.length);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [index, photos.length, onClose, onIndex]);

  async function reject() {
    if (!chips.length && !reason.trim()) return;
    setBusy(true);
    try {
      onPhoto(await kb.reject(p.id, reason.trim(), chips));
      onChanged();
      onIndex((index + 1) % photos.length);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function approve() {
    // 09/12 perf: optimistic — no lock, no refetch per click (act() refreshes once after the burst).
    void onApprove(p.id);
  }

  const canReview = !p.is_reference && p.status !== "regenerating";
  return (
    <div className="kb-lb" ref={lbRef} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="kb-lb__stage">
        {p.media_id && <img ref={imgRef} src={thumbUrl(p.media_id, 1600)} alt="" draggable={false} onLoad={() => force((n) => n + 1)}
          className={fix ? "kb-fix-img" : undefined}
          onPointerDown={(e) => { if (!fix) return; e.preventDefault(); (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = relPt(e); setFix({ ...fix, sel: null }); }}
          onPointerMove={(e) => {
            if (!fix || !drag.current) return;
            const a = drag.current, b = relPt(e);
            setFix({ ...fix, sel: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) } });
          }}
          onPointerUp={() => { drag.current = null; if (fix?.sel && (fix.sel.w < 0.02 || fix.sel.h < 0.02)) setFix({ ...fix, sel: null }); }} />}
        {selStyle && <div className="kb-fix-sel" style={selStyle} />}
        <button type="button" data-ro-ok className="kb-lb__nav" style={{ left: 16 }} onClick={() => onIndex((index - 1 + photos.length) % photos.length)} aria-label="Ảnh trước">
          <Ic d={P.left} size={16} />
        </button>
        <button type="button" data-ro-ok className="kb-lb__nav" style={{ right: 16 }} onClick={() => onIndex((index + 1) % photos.length)} aria-label="Ảnh sau">
          <Ic d={P.right} size={16} />
        </button>
        <div className="kb-lb__strip">
          {photos.map((x, j) => (
            x.media_id ? <img key={x.id} src={thumbUrl(x.media_id, 160)} alt="" loading="lazy"
              className={`${j === index ? "on" : ""}${(x.status === "rejected" || x.status === "failed") && j !== index ? " bad" : ""}`}
              onClick={() => onIndex(j)} /> : null
          ))}
        </div>
      </div>
      <div className="kb-lb__side">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h3>Ảnh {index + 1}/{photos.length}{p.label ? ` · ${p.label}` : ""}</h3>
          <button type="button" data-ro-ok className="kb-x" onClick={onClose} aria-label="Đóng"><IconClose size={14} /></button>
        </div>
        <div className="kb-detail__sub" style={{ margin: 0 }}>
          {code ? `${code} · ` : ""}{p.is_reference ? "Ảnh chuẩn (AI so với ảnh này khi tạo lại)" : PH_TAG[p.status][0]}
        </div>

        {canReview && (
          <>
            <div className="kb-sec__t">Từ chối và yêu cầu làm lại</div>
            <div className="kb-chips">
              {REJECT_CHIPS.map((ch) => (
                <button key={ch} type="button" className={`kb-chip${chips.includes(ch) ? " kb-chip--on" : ""}`}
                  onClick={() => setChips((v) => (v.includes(ch) ? v.filter((x) => x !== ch) : [...v, ch]))}>{ch}</button>
              ))}
            </div>
            <textarea className="kb-ta" placeholder="Ghi lý do (vd: ngón cái bị ngược design)…" value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className="kb-rej" style={{ borderColor: "var(--accent-tint)" }}>
              <div className="kb-rej__h"><Ic d={P.bot} style={{ color: "var(--accent-0)" }} />AI phân tích lý do<small>sau khi gửi</small></div>
              <div className="kb-rej__ai">So ảnh này với ảnh chuẩn + lý do của anh → tìm nguyên nhân → TẠO LẠI MỚI từ đầu (ảnh dáng tay chuẩn + ảnh nền trắng, Nano Banana 3), không sửa chồng lên ảnh lỗi. Các ảnh khác giữ nguyên. Kết quả hiện ngay trên thẻ để duyệt lại.</div>
            </div>
            <div className="kb-btnrow">
              <button type="button" className="accounts-btn" disabled={busy || p.status === "approved"} onClick={() => void approve()}>
                {p.status === "approved" ? "Đã duyệt" : "Duyệt ảnh này"}
              </button>
              {NB3_CHIP}
              <button type="button" className="accounts-btn kb-btn-bad" disabled={busy || (!chips.length && !reason.trim())} onClick={() => void reject()}>
                <Ic d={P.x} /> {busy ? "Đang gửi…" : "Từ chối · tạo lại"}
              </button>
            </div>
          </>
        )}
        {!p.is_reference && p.media_id && p.status !== "regenerating" && !fixing && !fix && (
          <button type="button" className="accounts-btn" disabled={p.can_edit === false}
            onClick={() => setFix({ sel: null, pick: null, note: "" })}
            title={p.can_edit === false
              ? "Ảnh này đã sửa 1 lần — mỗi ảnh chỉ được sửa 1 lần, giờ chỉ Từ chối → tạo lại mới"
              : "Khoanh 1 móng trên ảnh → Nano Banana 3 sửa đúng vùng đó theo móng mẫu (mỗi ảnh chỉ được sửa 1 lần)"}>
            <Ic d={P.zap} /> {p.can_edit === false ? "Đã sửa 1 lần — chỉ tạo lại mới" : "Sửa móng này (1 lần)"}
          </button>
        )}
        {fix && (
          <div className="kb-rej kb-fix" style={{ borderColor: "var(--accent-tint)" }}>
            <div className="kb-rej__h"><Ic d={P.zap} style={{ color: "var(--accent-0)" }} />Sửa móng này</div>
            <div className="kb-rej__ai">
              1. Kéo chuột khoanh <b>1 móng</b> trên ảnh {fix.sel ? "✓" : ""}<br />
              2. Bấm móng mẫu tương ứng trên ảnh nền trắng {fix.pick ? "✓" : ""}
            </div>
            {pickErr && <div className="kb-rej__ai" style={{ color: "#f66950" }}>{pickErr}</div>}
            {picker && (
              <div className="kb-fix-pick">
                <img src={thumbUrl(picker.media_id, 800)} alt="" draggable={false} />
                {picker.cells.map((c) => (
                  <button key={`${c.row}-${c.col}`} type="button" aria-label={`Móng ${c.row ? "dưới" : "trên"} ${c.col + 1}`}
                    className={`kb-fix-cell${fix.pick?.row === c.row && fix.pick?.col === c.col ? " on" : ""}`}
                    style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%` }}
                    onClick={() => setFix({ ...fix, pick: { row: c.row, col: c.col } })} />
                ))}
              </div>
            )}
            <textarea className="kb-ta" placeholder="Ghi chú thêm (không bắt buộc), vd: con bọ rùa phải ở đầu móng" value={fix.note}
              onChange={(e) => setFix({ ...fix, note: e.target.value })} />
            <div className="kb-btnrow">
              {NB3_CHIP}
              <button type="button" className="accounts-btn" onClick={() => setFix(null)}>Huỷ</button>
              <button type="button" className="accounts-btn kb-btn-fix" disabled={busy || !fix.sel || !fix.pick} onClick={() => void sendFix()}>
                {busy ? "Đang gửi…" : "Sửa móng này"}
              </button>
            </div>
          </div>
        )}
        {p.reject?.fix && !fix && (
          <div className="kb-rej" style={{ borderColor: p.reject.fix.status === "failed" ? "#f66950" : "var(--accent-tint)" }}>
            <div className="kb-rej__h"><Ic d={P.zap} style={{ color: "var(--accent-0)" }} />
              {p.reject.fix.status === "running" ? "Đang sửa móng…" : p.reject.fix.status === "done" ? "Đã sửa móng" : "Sửa móng lỗi"}
            </div>
            {p.reject.fix.step && <div className="kb-rej__ai">{p.reject.fix.step}</div>}
          </div>
        )}
        {p.status === "regenerating" && (
          <div className="kb-rej" style={{ borderColor: "var(--accent-tint)" }}>
            <div className="kb-rej__h"><Ic d={P.zap} style={{ color: "var(--accent-0)" }} />{p.request_id ? "Đang tạo lại" : "AI đang phân tích…"}</div>
            {p.reject.analysis && <div className="kb-rej__ai">{p.reject.analysis}</div>}
          </div>
        )}
        {!p.is_reference && (
          <button type="button" className="accounts-btn" onClick={async () => { await kb.updatePhoto(p.id, { is_reference: true }); onChanged(); }}>
            Đặt làm ảnh chuẩn
          </button>
        )}

        {p.history.length > 0 && (
          <>
            <div className="kb-sec__t" style={{ marginTop: 6 }}>Lịch sử ảnh này</div>
            {p.history.slice().reverse().map((h, j) => (
              <div key={j} className="kb-gen__row" style={{ color: "var(--fg-3)", gap: 8 }}>
                <img src={thumbUrl(h.media_id, 320)} alt="" loading="lazy" className="kb-hist" />
                <span className={`kb-dot kb-dot--${j === 0 ? "ok" : "wait"}`} />
                {h.note}{h.model && !h.note.includes(h.model) ? ` · ${h.model}` : ""} · {fmtTime(h.at)}
              </div>
            ))}
          </>
        )}
        {p.can_delete !== false && (
          <button type="button" className="accounts-btn" style={{ color: "#f66950", marginTop: "auto" }}
            onClick={async () => { if (window.confirm("Xoá ảnh này khỏi thẻ?")) { await kb.deletePhoto(p.id); onChanged(); onClose(); } }}>
            Xoá ảnh khỏi thẻ
          </button>
        )}
      </div>
    </div>
  );
}
