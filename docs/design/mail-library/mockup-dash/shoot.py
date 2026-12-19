"""QA mockup Mail Handora + Số liệu: python shoot.py (BASE=http://127.0.0.1:8213)."""
import os
from playwright.sync_api import sync_playwright
BASE = os.environ.get("BASE", "http://127.0.0.1:8213"); OUT = os.path.dirname(os.path.abspath(__file__))
STEPS = [("hd", "#ml?v=hd", None), ("hd-detail", "#ml?v=hd", ".hd-tile__img"), ("dash-flow", "#ml?v=dash&ch=flow", None), ("dash-flow-open", "#ml?v=dash&ch=flow", ".hd-fr"),
         ("dash-camp", "#ml?v=dash&ch=camp", None), ("dash-wa", "#ml?v=dash&ch=wa", None), ("lib-used", "#ml?k=glamnetic/take-our-mani-match-quiz-SYfb3-oJPuJ7NmEB", None)]
LINT = """() => { const r = []; const vis = (e) => { const s = e.getBoundingClientRect(); return s.width > 0 && s.height > 0 && s.bottom > 0 && s.top < innerHeight && s.right > 0 && s.left < innerWidth; };
 if (document.documentElement.scrollWidth > innerWidth + 1) r.push('hscroll ' + document.documentElement.scrollWidth);
 const bi = [...document.querySelectorAll('.ml-page img')].filter((i) => vis(i) && i.complete && i.naturalWidth === 0); if (bi.length) r.push('broken-img ' + bi.length);
 document.querySelectorAll('.hd-badge, .hd-chip, .hd-gtabs button, .hd-tabs button, .ml-vt button, .hd-m__l, .hd-m__c b').forEach((e) => { if (!vis(e)) return; const lh = parseFloat(getComputedStyle(e).lineHeight) || 16; if (e.getBoundingClientRect().height > Math.max(lh * 1.9, 40)) r.push('wrap:' + e.className.split(' ')[0] + ':' + e.textContent.trim().slice(0, 20)); });
 document.querySelectorAll('.hd-tile *, .hd-kpi *, .hd-ins *').forEach((e) => { if (e.children.length || !e.textContent.trim() || !vis(e)) return; const p = e.closest('.hd-tile, .hd-kpi, .hd-ins li'); if (p && e.getBoundingClientRect().right > p.getBoundingClientRect().right + 1) r.push('overflow:' + e.textContent.trim().slice(0, 20)); });
 return [...new Set(r)].slice(0, 10); }"""
with sync_playwright() as pw:
    b = pw.chromium.launch(channel="chrome")
    for w, h in [(1366, 768), (390, 844)]:
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1 if w > 800 else 2, is_mobile=w < 800, has_touch=w < 800)
        p = ctx.new_page(); errs = []
        p.on("pageerror", lambda e: errs.append(str(e)[:100]))
        for name, hh, click in STEPS:
            p.goto(BASE + "/" + hh, wait_until="networkidle"); p.wait_for_timeout(1200)
            if click: p.click(click); p.wait_for_timeout(700)
            f = f"{w}-{name}.png"; p.screenshot(path=os.path.join(OUT, f)); r = p.evaluate(LINT); print(("OK  " if not r else "FIX ") + f, r or "")
        if errs: print("pageerrors", errs[:3])
        ctx.close()
    b.close()
