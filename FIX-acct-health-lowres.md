# Fix: account health, stale sockets, low-res fallback (19/12/2026)
Branch: fix/acct-health-lowres (from origin/main a4049b3). Not deployed, not pushed.

## Root causes
1. /api/boards/{id}/project 502: `current()` kept returning james (selected/active) although its bridge
   timed out (3/4 failed). `is_available` only looked at `connected` + quota, never at failures, and
   `ensure_board_project` tried exactly one account and turned any error into a bare 502.
   Same for upload paths (they call /project) and the processor's REF_SYNC rotation, which kept
   landing on the pgc68 accounts because nothing remembered they were dead.
2. Stale "connected": `FlowClient.connected` is just `_ws is not None`. The /ws/bridge Starlette socket has
   no server-side liveness check, the server ignored the extension's 24 s `ping` (no pong, no last-seen),
   and `notify`/`_send` swallowed send errors without dropping the socket. A socket whose peer vanished
   (tunnel/sleep) therefore stayed "connected" forever (emily/madison/daniel: extension_disconnected on
   reload while /api/accounts said connected=true).
3. Low-res 384x512 (request 8196, node 2627): NOT the `=s0` URL. The job asked NANO_BANANA_PRO with no
   resolution; Pro was unavailable so the extension fell back to Nano Banana 3 (result `modelUsed
   BELUGA_THINKING_MED`, modelNotice "Pro chua dung duoc"). In extension `boqRunWithModelFallback` the
   job's `thinking`/`resolution` are computed only when the REQUESTED model is NB3 (`isNb3`), so on fallback
   NB3 got resolution=null -> Google's default small preview (384x512). The stored raw for 8196 also has no
   `fetchProbe`/`fetchPicked`, i.e. the =s0 probe never produced the bytes; the bytes are the preview Google
   returned for a request with no 1k/2k tier. (Server docker logs for the low_res warning were empty for 72h,
   so the evidence is the stored request raw + extension code, not live logs.) Media status confirms
   abc9eded... = 384x512 low_res=true.

## Changes
- agent/flowboard/services/flow_client.py: health state (2 consecutive transport failures, or any
  extension_disconnected, park the bridge 300 s; success/new connection clears; Google-side errors and
  reconnect swaps do not count), `touch()/idle_s` last-seen, reply `pong` to `ping`, send failure in
  `_send`/`notify` drops the dead socket (`clear_extension`), ws_stats gets healthy/idle_s.
- agent/flowboard/services/account_pool.py: `is_available` requires `healthy` (so `_select`, `pick_client`,
  `next_account`, kanban checks skip parked bridges); when everything is parked the old fallback still
  returns an account. Disabled/exhausted behaviour unchanged. snapshot rows: healthy/unhealthy_until/health_reason.
- agent/flowboard/services/ws_server.py: `_stale_watchdog` per socket: silent > 150 s -> detach + close 4005.
- agent/flowboard/routes/projects.py: up to 3 attempts, re-resolving the current account after each
  timeout/extension_disconnected (the failed one is now parked); other errors stay 502; all-transport
  failure returns 503 `{code: flow_account_unavailable, message, account, tried, raw}`.
- extension/background.js (NOT built/uploaded; needs manifest bump + Web Store by Owner): keep NB3
  thinking/resolution in the job (`nb3Thinking`/`nb3Resolution`) and re-apply them whenever the fallback
  chain lands on an NB3 tag. No server-side change can fix low-res for Pro->NB3 fallback.
- tests: new agent/tests/test_account_health.py (11 tests); test_board_project.py 502->503 for
  extension_disconnected.

## Tests (agent/, venv of main repo)
test_account_health + test_board_project + test_accounts + test_bridge_profiles: all pass except
pre-existing `async def` failures (venv lacks pytest-asyncio; same tests fail on a clean tree:
test_flow_client, test_upload, test_ext_callback, test_processor_tier_fallback, test_bootstrap_is_concurrency_safe).
Full suite not run (>2 min). Extension JS not executed.

## Owner decisions
- Cooldown 300 s / threshold 2 / stale 150 s are guesses; tune if needed.
- Low-res rule kept: nothing auto-regenerates; nodes still flagged low_res.
- Optional server mitigation: send image_resolution "1k"/"2k" by default for Pro jobs so the fixed
  extension requests a tier on fallback (not done: changes credit use).
- Parked accounts (pgc68 set) may be genuinely broken (timeouts on upload/createProject); check those
  Chrome profiles/Flow tabs.
