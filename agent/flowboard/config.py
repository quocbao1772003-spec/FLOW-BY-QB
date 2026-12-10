from pathlib import Path
import os

ROOT = Path(__file__).resolve().parent.parent.parent
STORAGE_DIR = Path(os.getenv("FLOWBOARD_STORAGE", ROOT / "storage"))
DB_PATH = Path(os.getenv("FLOWBOARD_DB", STORAGE_DIR / "flowboard.db"))

HTTP_PORT = int(os.getenv("FLOWBOARD_HTTP_PORT", "8101"))
WS_HOST = os.getenv("FLOWBOARD_WS_HOST", "127.0.0.1")
EXTENSION_WS_PORT = int(os.getenv("FLOWBOARD_EXT_WS_PORT", "9223"))

PLANNER_MODEL = os.getenv("FLOWBOARD_PLANNER_MODEL", "claude-sonnet-4-6")
# "cli" → always use claude CLI; "mock" → always mock; "auto" → CLI if available,
# otherwise mock. Default auto.
PLANNER_BACKEND = os.getenv("FLOWBOARD_PLANNER_BACKEND", "auto")

# Flow Video via the signed-in Flow tab (extension video_ui_call) instead of the API path.
# Default ON: the API path needs the aisandbox bearer token ("flowKey") that Flow no
# longer issues, so every gen_video / gen_video_omni failed with NO_FLOW_KEY (503).
# Set VIDEO_VIA_TAB=0 only to force the legacy API path.
def video_via_tab() -> bool:
    return os.getenv("VIDEO_VIA_TAB", "1").strip().lower() not in ("0", "false", "no", "off")

VIDEO_VIA_TAB = video_via_tab()

STORAGE_DIR.mkdir(parents=True, exist_ok=True)
