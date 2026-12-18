"""QA Thư viện mail: python shoot.py  (BASE=http://127.0.0.1:8213, OUT=shots). Chụp 1366/768/390 + lint đơn giản."""
import os, sys, json
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8213")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), os.environ.get("OUT", "shots"))
os.makedirs(OUT, exist_ok=True)
SIZES = [(1366, 768), (768, 1024), (390, 844)]
LINT = """() => {
  const r = [];
  const vis = (e) => { const s = e.getBoundingClientRect(); return s.width > 0 && s.height > 0 && s.bottom > 0 && s.top < innerHeight && s.right > 0 && s.left < innerWidth; };
  if (document.documentElement.scrollWidth > innerWidth + 1) r.push('hscroll ' + document.documentElement.scrollWidth);
  const imgs = [...document.querySelectorAll('.ml-page img, .ml-lb img')].filter((i) => vis(i) && i.complete && i.naturalWidth === 0);
  if (imgs.length) r.push('broken-img ' + imgs.length);
  document.querySelectorAll('.ml-tile__img img, .ml-ex__img img').forEach((i) => {
    if (!vis(i) || !i.naturalWidth) return;
    const p = i.parentElement.getBoundingClientRect(); const want = 580 / 774;
    if (Math.abs(p.width / p.height - want) > 0.03) r.push('tile-ratio ' + (p.width / p.height).toFixed(2));
  });
  document.querySelectorAll('.ml-vt button, .dl-btn, .ml-chip, .ml-day__c').forEach((e) => {
    if (!vis(e)) return; const lh = parseFloat(getComputedStyle(e).lineHeight) || 16;
    if (e.getBoundingClientRect().height > Math.max(lh * 1.9, 40)) r.push('wrap:' + e.className.split(' ')[0] + ':' + e.textContent.trim().slice(0, 24));
  });
  document.querySelectorAll('.ml-lb *, .ml-page .dl-col *, .ml-view *').forEach((e) => {
    if (e.children.length || !e.textContent.trim() || !vis(e) || e.closest('.ml-scroll')) return;
    if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflow === 'visible' && e.clientWidth > 0) r.push('clip:' + e.textContent.trim().slice(0, 24));
  });
  return [...new Set(r)].slice(0, 12);
}"""

def run():
    report = []
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel="chrome")
        for w, h in SIZES:
            ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if w < 800 else 1, is_mobile=w < 800, has_touch=w < 800)
            p = ctx.new_page()
            errs = []
            p.on("pageerror", lambda e: errs.append("pageerror " + str(e)[:120]))
            p.on("response", lambda r: errs.append(f"HTTP {r.status} {r.url[-80:]}") if r.status >= 400 else None)
            def shot(name, hash_, wait=1500, pre=None):
                p.goto(BASE + "/" + hash_, wait_until="networkidle")
                if pre: pre()
                p.wait_for_timeout(wait)
                f = f"{w}-{name}.png"
                p.screenshot(path=os.path.join(OUT, f))
                report.append((f, p.evaluate(LINT)))
            shot("lib", "#ml")
            shot("lib-filter", "#ml?template=_none&has_model=_none", 1200)
            shot("cal", "#ml?v=cal")
            shot("cal-day", "#ml?v=cal&day=2026-12-10")
            shot("tpl", "#ml?v=tpl")
            # lightbox mail có ảnh chụp
            key = p.evaluate("fetch('/api/ml/mails?per=200').then(r=>r.json()).then(j=>(j.items.find(x=>x.shot)||{}).key)")
            shot("lb", "#ml?k=" + (key or ""), 2500)
            sc = p.evaluate("""() => { const e = document.querySelector('.ml-lb__img'); const L = document.querySelector('.ml-lb__in'); const t = (w) => { const x = w.scrollTop; w.scrollTop = 400; const y = w.scrollTop; w.scrollTop = x; return y > x; };
              return { img: e ? [e.scrollHeight, e.clientHeight] : null, scrollable: e && (e.scrollHeight > e.clientHeight) ? t(e) : (L ? t(L) : false), inScroll: L ? [L.scrollHeight, L.clientHeight] : null }; }""")
            report.append((f"{w}-lb-scroll", [json.dumps(sc)]))
            if errs: report.append((f"{w}-errs", errs[:4]))
            ctx.close()
        b.close()
    for f, r in report:
        print(("OK  " if not r else "FIX ") + f, r if r else "")

if __name__ == "__main__":
    run()
