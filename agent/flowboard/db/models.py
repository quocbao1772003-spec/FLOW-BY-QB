from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import UniqueConstraint
from sqlmodel import Field, SQLModel, Column, JSON


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Board(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    created_at: datetime = Field(default_factory=_utcnow)
    # Flowboard user who owns the board (server mode). NULL = created before
    # user accounts existed; those belong to the admins.
    owner_user_id: Optional[int] = Field(default=None, index=True)


class Node(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="board.id", index=True)
    short_id: str = Field(index=True)
    type: str
    x: float = 0.0
    y: float = 0.0
    w: float = 240.0
    h: float = 160.0
    data: dict = Field(default_factory=dict, sa_column=Column(JSON))
    status: str = "idle"
    created_at: datetime = Field(default_factory=_utcnow)


class Edge(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="board.id", index=True)
    source_id: int = Field(foreign_key="node.id")
    target_id: int = Field(foreign_key="node.id")
    kind: str = "ref"
    # Per-edge variant pin: when the source node holds multiple variants
    # (`data.mediaIds`), this index selects WHICH variant feeds the
    # downstream as a reference. None = "fall back to the source's
    # active mediaId" (the natural single-variant case).
    #
    # Why per-edge instead of expanding all variants on the wire: each
    # variant of the same upstream produces a SEPARATE Flow API call
    # (Flow doesn't bind output[i] to input[i] when both are
    # multi-variant). Pinning lets the user say "use variant 2 for
    # downstream A, variant 3 for downstream B" with two clicks; the
    # edge UI surfaces the pinned index so the binding stays visible.
    source_variant_idx: Optional[int] = None


class Request(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    node_id: Optional[int] = Field(default=None, foreign_key="node.id", index=True)
    type: str
    params: dict = Field(default_factory=dict, sa_column=Column(JSON))
    status: str = "queued"
    result: dict = Field(default_factory=dict, sa_column=Column(JSON))
    error: Optional[str] = None
    created_at: datetime = Field(default_factory=_utcnow)
    finished_at: Optional[datetime] = None


class Asset(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    # node_id is optional — assets can arrive from TRPC before any node
    # binding (e.g. the user browses an old Flow project).
    node_id: Optional[int] = Field(default=None, foreign_key="node.id", index=True)
    kind: str  # image | video | thumbnail
    # Media id (the hex uuid from Google Flow). Unique so ingest can upsert.
    uuid_media_id: Optional[str] = Field(default=None, index=True, unique=True)
    # Latest captured signed GCS URL (expires — refreshed when user reopens
    # Flow tab).
    url: Optional[str] = None
    local_path: Optional[str] = None
    mime: Optional[str] = None
    created_at: datetime = Field(default_factory=_utcnow)


class MediaProjectMapping(SQLModel, table=True):
    """Cross-project media re-upload cache.

    Flow scopes mediaIds to the project they were uploaded in — a
    ref_media_id from project A is unknown to project B even though we
    have the bytes cached locally. When a dispatch needs to reference
    media from another project (e.g. a cross-board Reference reused on
    a different board), we re-upload the bytes under the target project
    and record the (original, project) → project-local mapping here so
    subsequent dispatches skip the upload round-trip.

    Each row says: "bytes of `original_media_id` are also available
    under `project_id` as `project_local_media_id`". Unique on
    (original_media_id, project_id) — composite index in __table_args__.
    """
    id: Optional[int] = Field(default=None, primary_key=True)
    original_media_id: str = Field(index=True)
    project_id: str = Field(index=True)
    project_local_media_id: str
    created_at: datetime = Field(default_factory=_utcnow)
    __table_args__ = (
        UniqueConstraint(
            "original_media_id", "project_id",
            name="uq_media_project_mapping",
        ),
    )


class Reference(SQLModel, table=True):
    """User-curated saved media for cross-board reuse.

    Distinct from Asset (auto-managed cache index). Each Reference
    points at one media_id and snapshots enough metadata to spawn a
    brand-new visual_asset node in any board without re-vision or
    re-upload.
    """
    id: Optional[int] = Field(default=None, primary_key=True)
    media_id: str = Field(index=True, unique=True)
    url: Optional[str] = None
    label: str = ""
    kind: str  # "image" | "character" | "visual_asset" | "storyboard_shot"
    ai_brief: Optional[str] = None
    aspect_ratio: Optional[str] = None
    tags: list = Field(default_factory=list, sa_column=Column(JSON))
    pinned: bool = False
    position: int = 0
    source_board_id: Optional[int] = Field(default=None, foreign_key="board.id", index=True)
    source_node_short_id: Optional[str] = None
    created_at: datetime = Field(default_factory=_utcnow)


class ChatMessage(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="board.id", index=True)
    role: str  # user | assistant | system
    content: str
    mentions: list = Field(default_factory=list, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=_utcnow)


class Plan(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="board.id", index=True)
    spec: dict = Field(default_factory=dict, sa_column=Column(JSON))
    status: str = "draft"  # draft | approved | running | done | failed
    created_at: datetime = Field(default_factory=_utcnow)


class PlanRevision(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    plan_id: int = Field(foreign_key="plan.id", index=True)
    rev_no: int
    spec: dict = Field(default_factory=dict, sa_column=Column(JSON))
    edits: dict = Field(default_factory=dict, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=_utcnow)


class PipelineRun(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    plan_id: int = Field(foreign_key="plan.id", index=True)
    status: str = "pending"  # pending | running | done | failed
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    error: Optional[str] = None


class BoardFlowProject(SQLModel, table=True):
    """1:1 link between a local board and a Google Flow project_id.

    Kept as a separate table so we don't have to migrate the Board schema.
    Paygate tier is loaded realtime from the extension via /api/auth/me,
    not persisted here — the binding is purely about project identity.
    """
    board_id: int = Field(primary_key=True, foreign_key="board.id")
    flow_project_id: str
    created_at: datetime = Field(default_factory=_utcnow)


# ── Multi-account (several Google Flow accounts, see account_pool.py) ──────
# Flow projects and media belong to the Google account that created them.
# These tables let the agent notice when a job runs on a different account
# than the one that owns a board's project or a reference image, and move
# things across (new per-account project, re-upload of the image bytes).
# Rows written before multi-account existed have no owner; they are treated
# as belonging to the "primary" account (the first one ever connected).


class FlowProjectOwner(SQLModel, table=True):
    project_id: str = Field(primary_key=True)
    account: str = Field(index=True)
    created_at: datetime = Field(default_factory=_utcnow)


class BoardAccountProject(SQLModel, table=True):
    """Extra board → Flow project bindings for accounts other than the one
    that owns ``BoardFlowProject``."""
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="board.id", index=True)
    account: str = Field(index=True)
    flow_project_id: str
    created_at: datetime = Field(default_factory=_utcnow)


class MediaOwner(SQLModel, table=True):
    media_id: str = Field(primary_key=True)
    account: str = Field(index=True)
    created_at: datetime = Field(default_factory=_utcnow)


# ── Flowboard user accounts (server mode) ─────────────────────────────────
# While no user exists the app runs open, exactly as the single-user local
# app always has. The first admin turns login on for everything.


class User(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    username: str = Field(index=True, unique=True)
    display_name: str = ""
    password_hash: str
    role: str = "staff"  # admin | staff
    disabled: bool = False
    created_at: datetime = Field(default_factory=_utcnow)
    last_login_at: Optional[datetime] = None


class UserSession(SQLModel, table=True):
    token_hash: str = Field(primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    created_at: datetime = Field(default_factory=_utcnow)
    expires_at: datetime
    user_agent: str = ""


class AccessToken(SQLModel, table=True):
    """Long-lived secrets tied to a user: ``bridge`` = pairing code pasted
    into the Chrome extension, ``api`` = token for MCP / scripts."""
    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    kind: str = "bridge"
    label: str = ""
    token_hash: str = Field(index=True, unique=True)
    hint: str = ""  # first characters, to recognise it in the list
    created_at: datetime = Field(default_factory=_utcnow)
    last_used_at: Optional[datetime] = None
    revoked: bool = False


class FlowTemplate(SQLModel, table=True):
    """A flow published to the shared template library. Holds a frozen copy
    (nodes + edges) taken at publish time; "Use" clones it into a new board
    of the user, so nobody's copy ever changes the template or another copy."""
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    description: str = ""
    cover_media_id: Optional[str] = None
    snapshot: dict = Field(default_factory=dict, sa_column=Column(JSON))
    node_count: int = 0
    source_board_id: Optional[int] = Field(default=None, index=True)
    created_by: Optional[int] = Field(default=None, index=True)
    created_at: datetime = Field(default_factory=_utcnow)
    updated_at: datetime = Field(default_factory=_utcnow)
    use_count: int = 0

class OpenAiKey(SQLModel, table=True):
    """Shared pool of official OpenAI API keys (Owner 01/12/2026): every
    Flowboard user generates with the pool. Keys added by an admin are the
    base (tried first); keys added by staff are merged in. Only ciphertext is
    stored (services/secret_box.py); ``hint`` = last 4 chars for ••••1234."""
    id: Optional[int] = Field(default=None, primary_key=True)
    ciphertext: str
    hint: str = ""
    fingerprint: str = Field(index=True)  # sha256 of the key — dedupe only
    added_by: Optional[int] = Field(default=None, index=True)  # user id; None = local mode
    is_base: bool = False                  # added by an admin
    status: str = "untested"               # untested | ok | invalid | no_credit | rate_limited | error
    status_detail: str = ""
    disabled_until: Optional[datetime] = None  # rate_limited cool-down
    models: list = Field(default_factory=list, sa_column=Column(JSON))  # image models from GET /v1/models
    last_used_at: Optional[datetime] = None
    last_test_at: Optional[datetime] = None
    created_at: datetime = Field(default_factory=_utcnow)


# ── Kanban (Owner 02/12/2026) ─────────────────────────────────────────────
# Trello-style boards. A card can be tied to Flowboard image nodes: progress
# and the newest image come from the node/request; each product photo is a
# KanbanPhoto that can be approved, or rejected with a reason (AI analyses
# the reason and regenerates just that photo).


class KanbanBoard(SQLModel, table=True):
    deleted_at: Optional[datetime] = None
    deleted_by: Optional[int] = None
    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    owner_user_id: Optional[int] = Field(default=None, index=True)
    # Flow board where regenerated photos without a node of their own go.
    flow_board_id: Optional[int] = None
    created_at: datetime = Field(default_factory=_utcnow)


class KanbanList(SQLModel, table=True):
    deleted_at: Optional[datetime] = None
    deleted_by: Optional[int] = None
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="kanbanboard.id", index=True)
    name: str
    pos: float = 0.0
    # running | done | failed | complete — cards whose image job reaches this
    # state move here on their own.
    auto_status: Optional[str] = None


class KanbanCard(SQLModel, table=True):
    deleted_at: Optional[datetime] = None
    deleted_by: Optional[int] = None
    id: Optional[int] = Field(default=None, primary_key=True)
    board_id: int = Field(foreign_key="kanbanboard.id", index=True)
    list_id: int = Field(foreign_key="kanbanlist.id", index=True)
    pos: float = 0.0
    code: Optional[str] = Field(default=None, index=True)
    title: str = ""
    description: str = ""
    labels: list = Field(default_factory=list, sa_column=Column(JSON))      # [{text,color}]
    assignees: list = Field(default_factory=list, sa_column=Column(JSON))   # [str]
    due: Optional[str] = None                                               # ISO date
    checklist: list = Field(default_factory=list, sa_column=Column(JSON))   # [{text,done}]
    node_id: Optional[int] = None          # main Flowboard node (progress + cover)
    auto_key: Optional[str] = None         # last auto status that moved the card
    # Owner 09/12: product-photo-set job started from the "Thẻ mới" popup
    # (services/kanban_photoset.py): {status,name,shape,collection,step,design,photos,...}
    photoset: dict = Field(default_factory=dict, sa_column=Column(JSON))
    # Owner 09/12: who made it (delete = creator only) + who changed what
    created_by_user_id: Optional[int] = None
    activity: list = Field(default_factory=list, sa_column=Column(JSON))   # [{at, by, what}]
    created_by: str = ""
    created_at: datetime = Field(default_factory=_utcnow)
    updated_at: datetime = Field(default_factory=_utcnow)


class KanbanPhoto(SQLModel, table=True):
    deleted_at: Optional[datetime] = None
    deleted_by: Optional[int] = None
    id: Optional[int] = Field(default=None, primary_key=True)
    card_id: int = Field(foreign_key="kanbancard.id", index=True)
    created_by_user_id: Optional[int] = None
    pos: float = 0.0
    label: str = ""
    media_id: Optional[str] = None
    node_id: Optional[int] = None
    # pending | approved | rejected | regenerating | failed
    status: str = "pending"
    is_reference: bool = False             # the approved base (white background) image
    request_id: Optional[int] = None
    reject: dict = Field(default_factory=dict, sa_column=Column(JSON))      # {reason,chips,by,at,analysis,prompt,error}
    history: list = Field(default_factory=list, sa_column=Column(JSON))     # [{media_id,at,note}]
    updated_at: datetime = Field(default_factory=_utcnow)


class KanbanComment(SQLModel, table=True):
    deleted_at: Optional[datetime] = None
    deleted_by: Optional[int] = None
    id: Optional[int] = Field(default=None, primary_key=True)
    card_id: int = Field(foreign_key="kanbancard.id", index=True)
    user_id: Optional[int] = None
    author: str = ""
    is_agent: bool = False
    text: str = ""
    created_at: datetime = Field(default_factory=_utcnow)


class CodexJob(SQLModel, table=True):
    """Image job for the Codex (ChatGPT subscription) worker — Owner 08/12/2026:
    every GPT Image job runs on the Codex CLI of the main PC instead of the paid
    OpenAI API. The server only queues; the worker on the main PC claims jobs
    one at a time (POST /api/codex-image/claim), runs ``codex exec`` and posts
    the PNG back. Rows live in the DB so a deploy/restart never loses a job."""
    id: Optional[int] = Field(default=None, primary_key=True)
    request_id: Optional[int] = Field(default=None, index=True)
    status: str = Field(default="queued", index=True)  # queued | running | done | failed | canceled
    prompt: str = ""
    size: str = ""                      # wanted WxH (worker resizes/crops)
    n: int = 1
    inputs: list = Field(default_factory=list, sa_column=Column(JSON))  # media ids; [0] = edit source when edit
    mask: Optional[str] = None
    is_edit: bool = False
    model: str = ""                     # GPT model the caller picked (info only)
    attempts: int = 0
    next_try_at: Optional[datetime] = None
    lease_until: Optional[datetime] = None
    last_error: str = ""
    error_kind: str = ""                # quota | error | blocked | timeout
    media_ids: list = Field(default_factory=list, sa_column=Column(JSON))
    worker: str = ""
    seconds: Optional[int] = None
    created_at: datetime = Field(default_factory=_utcnow)
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None