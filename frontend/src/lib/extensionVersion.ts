import { useEffect, useState } from "react";

// Current Flowboard Bridge version on this server. The download link carries
// it as ?v= so a CDN can never hand out a zip from before the last update.
let cached: string | null = null;

export function useExtensionVersion(): string | null {
  const [version, setVersion] = useState<string | null>(cached);
  useEffect(() => {
    if (cached) return;
    let alive = true;
    fetch("/api/accounts/extension-info", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive && d && typeof d.version === "string") {
          cached = d.version;
          setVersion(d.version);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return version;
}

export function extensionZipUrl(version: string | null): string {
  return "/api/accounts/extension.zip" + (version ? `?v=${encodeURIComponent(version)}` : `?t=${Date.now()}`);
}

<<<<<<< HEAD
/** True when a connected profile runs an older Bridge than the server ships. */
export function extOutdated(have: string | null | undefined, latest: string | null): boolean {
  if (!have || !latest) return false;
  const a = have.split(".").map(Number), b = latest.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}
=======
export const EXT_STORE_URL = "https://chromewebstore.google.com/detail/hjgbohhmjlgifigfpfjcddonimfiippb";
>>>>>>> f4f753f (feat(guide): nut Cai tu Chrome Web Store thay zip/Load unpacked trong huong dan (zip thu gon du phong))
