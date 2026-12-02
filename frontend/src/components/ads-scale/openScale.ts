/** Mở wizard Scale qua hash #al?scale=<jobId> (AdsLibraryPage đọc hash này), giữ nguyên tab hiện tại. */
export function openScale(jobId: string) {
  const h = window.location.hash;
  const p = new URLSearchParams(h.startsWith("#al?") ? h.slice(4) : "");
  p.set("scale", jobId);
  window.history.pushState(null, "", `#al?${p.toString()}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
