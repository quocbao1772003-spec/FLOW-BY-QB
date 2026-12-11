"""Ảnh trước/sau + bảng giữ/đổi từng móng cho các ca thử (QA 11/12)."""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

D = Path(__file__).parent
FONT = "C:/Windows/Fonts/arial.ttf"
FB = "C:/Windows/Fonts/arialbd.ttf"
CASES = [("ca1-fall-valentine", D.parent / "redesign-v2" / "owner-mau-goc.png", "Fall → Valentine (ảnh gốc Owner, almond)"),
         ("ca2-red-easter", D / "case2-goc.png", "Đỏ chấm bi + nơ → Easter mint/vàng bơ (almond)")]
FING = ["A · Cái", "B · Trỏ", "C · Giữa", "D · Áp út", "E · Út"]
ACT = {"recolor": "đổi màu", "swap": "ĐỔI ELEMENT"}


def wrap(d, text, font, w):
    out, line = [], ""
    for word in text.split():
        t = (line + " " + word).strip()
        if d.textlength(t, font=font) > w and line:
            out.append(line)
            line = word
        else:
            line = t
    if line:
        out.append(line)
    return out


def table_rows(form):
    rows = []
    for i, n in enumerate(form["nails"]):
        els = n.get("elements") or []
        parts = [f"Nền: {n.get('base_vi') or ''} (giữ kỹ thuật, đổi màu)"]
        if not els:
            parts.append("Không element → giữ trơn, chỉ đổi màu")
        for e in els:
            s = f"{ACT[e['action']]}: {e['count']}× {e['old_vi']}"
            if e["action"] == "swap":
                s += f" → {e['new_vi']}"
            parts.append(s)
        rows.append((FING[i], parts))
    return rows


def main(variants):
    md = ["# Redesign theo chủ đề v3 — ca thử 11/12\n",
          "Luật Owner 11/12: bám 80–90% bố cục gốc, không thêm element; hàng dưới = 5 mẫu hàng trên xáo vị trí "
          "C,E,A,B,D (chuẩn Handora, không trùng cột).\n"]
    f = ImageFont.truetype(FONT, 22)
    fb = ImageFont.truetype(FB, 26)
    for key, orig, title in CASES:
        form = json.loads((D / key / "form.json").read_text(encoding="utf-8"))
        res = [(v, D / key / f"ket-qua-{v}.png") for v in variants if (D / key / f"ket-qua-{v}.png").exists()]
        W = 1100 + 900 * len(res)
        H = 1180
        can = Image.new("RGB", (W, H), "white")
        d = ImageDraw.Draw(can)
        d.text((30, 20), title, font=ImageFont.truetype(FB, 34), fill="black")
        o = Image.open(orig).convert("RGB")
        r = min(1040 / o.width, 440 / o.height)
        o = o.resize((int(o.width * r), int(o.height * r)), Image.LANCZOS)
        can.paste(o, (30, 80))
        d.text((30, 530), "Bảng giữ / đổi từng móng (AI phân tích)", font=fb, fill="black")
        y = 570
        for fing, parts in table_rows(form):
            d.text((30, y), fing, font=fb, fill=(180, 30, 60))
            yy = y
            for p in parts:
                for ln in wrap(d, p, f, 900):
                    d.text((170, yy), ln, font=f, fill="black")
                    yy += 27
            y = yy + 10
        x = 1100
        qas = []
        for v, p in res:
            im = Image.open(p).convert("RGB").resize((860, 860))
            can.paste(im, (x, 80))
            job = json.loads((D / key / f"job-{v}.json").read_text(encoding="utf-8"))
            var = job["variants"][v]
            qa = var.get("qa") or {}
            lab = f"{'ChatGPT' if v == 'gpt' else 'Nano Banana 3'} · {var.get('model')} · tự chấm {qa.get('score')}/10"
            d.text((x, 960), lab, font=fb, fill="black")
            cnt = ", ".join(f"{c['finger']} {c['new']}/{c['orig']}" for c in qa.get("counts") or [])
            for i, ln in enumerate(wrap(d, "Số element mới/gốc: " + cnt, f, 860)):
                d.text((x, 1000 + i * 27), ln, font=f, fill="black")
            d.text((x, 1060), f"hàng dưới đúng thứ tự: {qa.get('bottom_ok')} · thêm element: {not qa.get('count_ok', True)}",
                   font=f, fill="black")
            qas.append((v, var, qa))
            x += 900
        can.save(D / f"truoc-sau-{key}.jpg", quality=90)
        md.append(f"\n## {title}\n\nẢnh: `truoc-sau-{key}.jpg`\n\n| Móng | Giữ / đổi màu / đổi element |\n|---|---|")
        for fing, parts in table_rows(form):
            md.append(f"| {fing} | " + "<br>".join(parts) + " |")
        for v, var, qa in qas:
            md.append(f"\n- {v}: {var.get('model')} · {var.get('note', '')} · tự chấm {qa.get('score')}/10, "
                      f"count_ok={qa.get('count_ok')}, bottom_ok={qa.get('bottom_ok')}, layout_ok={qa.get('layout_ok')}")
    (D / "BAO-CAO.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("ok")


if __name__ == "__main__":
    main(sys.argv[1:] or ["gpt", "nb3"])
