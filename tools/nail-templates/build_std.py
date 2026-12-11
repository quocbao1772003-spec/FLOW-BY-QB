"""Build the 10 standard Handora nail-form templates used by "Redesign theo chủ đề" (Owner 11/12/2026).

Source: Team-ý-tưởng-2/research/shape-templates/<key>/ (plain milky nails on #F9F4F6, 1080², label mask =
nail index × 20, made 01/12 from real best-sellers, IoU ≥ 0.90). Output follows the Handora thumbnail
standard (skill handora-thumbnail-creative, 08/11/2026): 1080×1080, bg #F9F4F6, 2 rows × 5 (thumb → pinky),
tallest nail 270 px, tips of the top row on y=514 and of the bottom row on y=838 (row gap 54), ~6 px gap
between nails, cluster centred; the bottom row is the top row mirrored left-right nail by nail (same
column, cuticle still at the top), so a design painted on a top nail can be flipped onto the nail below.

    python tools/nail-templates/build_std.py "<shape-templates dir>" agent/flowboard/assets/nail_templates
"""
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

KEYS = ["almond-medium", "almond-long", "coffin-medium", "coffin-long", "square-short", "square-medium",
        "stiletto-medium", "stiletto-long", "oval-short", "oval-medium"]
W = 1080
BG = (249, 244, 246)
TALL, TIP_TOP, TIP_BOT, GAP = 270, 514, 838, 6


def build(src: Path, out: Path, key: str) -> dict:
    d = src / key
    img = Image.open(d / f"{key}_template.png").convert("RGB")
    lab = np.array(Image.open(d / f"{key}_template_mask.png"))
    spec = json.loads((d / "spec.json").read_text(encoding="utf-8"))
    tops = []
    for i in range(5):  # top row: labels 20..100
        m = (lab == (i + 1) * 20)
        ys, xs = np.where(m)
        x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        pad = 3
        box = (max(0, x0 - pad), max(0, y0 - pad), min(W, x1 + pad), min(W, y1 + pad))
        a = Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(0.8))
        rgba = img.crop(box).convert("RGBA")
        rgba.putalpha(a.crop(box))
        tops.append({"im": rgba, "h": y1 - y0, "w": x1 - x0, "pad": (x0 - box[0], y0 - box[1], box[2] - x1, box[3] - y1)})
    # short wide forms (square-short) would overflow at 270 px tall -> cap the cluster at 80% of the width
    s = min(TALL / max(t["h"] for t in tops), (W * 0.80 - GAP * 4) / sum(t["w"] for t in tops))
    widths = [round(t["w"] * s) for t in tops]
    total = sum(widths) + GAP * 4
    x = round((W - total) / 2)
    canvas = Image.new("RGB", (W, W), BG)
    lab_out = np.zeros((W, W), np.uint8)
    nails = []
    for i, t in enumerate(tops):
        im = t["im"].resize((round(t["im"].width * s), round(t["im"].height * s)), Image.LANCZOS)
        px, py = round(t["pad"][0] * s), round(t["pad"][1] * s)
        h = round(t["h"] * s)
        for row, tip in (("top", TIP_TOP), ("bottom", TIP_BOT)):
            ni = im if row == "top" else im.transpose(Image.FLIP_LEFT_RIGHT)
            # flipped crop: left pad becomes the right pad
            ox = x - (px if row == "top" else (ni.width - px - widths[i]))
            oy = tip - h - py
            canvas.paste(ni, (ox, oy), ni)
            al = np.array(ni.getchannel("A")) > 127
            idx = i + 1 + (0 if row == "top" else 5)
            sub = lab_out[oy:oy + ni.height, ox:ox + ni.width]
            sub[al[:sub.shape[0], :sub.shape[1]]] = idx * 20
            nails.append({"i": idx - 1, "row": row, "x0": x, "x1": x + widths[i], "y0": tip - h, "y1": tip})
        x += widths[i] + GAP
    t = spec["layout"]["text"]  # keep the real "@Handoranails.com" line from the template
    tb = (int(t["x0"] * W) - 6, int(t["y0"] * W) - 4, int(t["x1"] * W) + 6, int(t["y1"] * W) + 4)
    canvas.paste(img.crop(tb), tb[:2])
    o = out / key
    o.mkdir(parents=True, exist_ok=True)
    canvas.save(o / "template.jpg", quality=95, subsampling=0)
    Image.fromarray(lab_out).save(o / "mask.png", optimize=True)
    return {"key": key, "shape": spec["shape"], "length": spec["length"], "source_product": spec["ref_product"]["title"],
            "nails": nails, "text_box": tb}


if __name__ == "__main__":
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    idx = [build(src, out, k) for k in KEYS]
    (out / "index.json").write_text(json.dumps({"canvas": W, "bg": "#F9F4F6", "tall": TALL, "tip_top": TIP_TOP,
                                                "tip_bottom": TIP_BOT, "gap": GAP, "templates": idx}, indent=1),
                                    encoding="utf-8")
    print("ok", len(idx))
