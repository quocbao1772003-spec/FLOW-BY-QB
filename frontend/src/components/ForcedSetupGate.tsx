import { useEffect, useState } from "react";
import { getLlmConfig } from "../api/client";
import { AiProviderDialog } from "./AiProviderDialog";
import { isAdmin, useSessionStore } from "../store/session";

/**
 * App-level gate for the AI Provider setup dialog.
 *
 * The AI provider is ONE shared server setting (the admin picks it). The
 * backend already falls back to the first connected provider (Claude
 * first) when the saved pick is missing or not connected, so
 * `/api/llm/config.configured` is False only when NO provider is usable
 * at all. Only then — and only for admins (staff can't change it) — does
 * this gate open the dialog, and the admin can press "Để sau" to dismiss
 * it; that choice is remembered in localStorage until a provider works
 * again (then the flag is cleared so a future outage prompts once more).
 *
 * Polling cadence: 30s while visible, plus an immediate refresh on
 * tab-visibility change and on the "flowboard:llm-config-changed" event.
 */

const POLL_INTERVAL_MS = 30_000;
const LATER_KEY = "flowboard.aiSetupLater";

function readLater(): boolean {
  try {
    return window.localStorage.getItem(LATER_KEY) === "1";
  } catch {
    return false;
  }
}

function writeLater(v: boolean) {
  try {
    if (v) window.localStorage.setItem(LATER_KEY, "1");
    else window.localStorage.removeItem(LATER_KEY);
  } catch {
    /* storage blocked — dismissal lasts for this page load only */
  }
}

export function ForcedSetupGate() {
  // null = haven't checked yet (don't render anything to avoid a flash
  // of forced-open dialog before the real state lands).
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [later, setLater] = useState<boolean>(() => readLater());
  const admin = useSessionStore((s) => isAdmin(s.user));

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const cfg = await getLlmConfig();
        if (!alive) return;
        setConfigured(cfg.configured);
        if (cfg.configured && readLater()) {
          writeLater(false);
          setLater(false);
        }
      } catch {
        // Backend hiccup — keep the prior state (null = no dialog).
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_INTERVAL_MS);
    const onVis = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVis);
    const onConfigChange = () => void refresh();
    window.addEventListener("flowboard:llm-config-changed", onConfigChange);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("flowboard:llm-config-changed", onConfigChange);
    };
  }, []);

  if (configured !== false || !admin || later) return null;

  return (
    <AiProviderDialog
      open
      force
      onClose={() => {}}
      onLater={() => {
        writeLater(true);
        setLater(true);
      }}
    />
  );
}
