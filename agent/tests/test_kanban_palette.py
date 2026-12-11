"""Owner 11/12 v3: no palette repeats inside a design or across the lot (ΔE00 code check)."""
import numpy as np

from flowboard.services import kanban_palette as kp
from flowboard.services import kanban_theme as kt

# the v2 Ersa lot the Owner rejected: every design got red / brown / purple
V2 = {
    "E04_red": ["#B3122E", "#F4C7C9", "#C98B7A", "#F6EEE8"],
    "E06_red": ["#B3122E", "#F4C6CF", "#FBF3EE", "#C9A27E", "#6E0F23"],
    "E04_choc": ["#E3C4A8", "#7B4A2E", "#3E2318", "#D8B878", "#F3E9DC"],
    "E06_choc": ["#E8C9B5", "#7B4A2E", "#3E2218", "#CFAE6E", "#F6EBDD"],
    "E04_lav": ["#C9B6E4", "#9C86C8", "#C7CBD1", "#E8E4F2", "#F7F5F8"],
    "E06_lav": ["#C7B6E3", "#E9E1F3", "#C0C3CC", "#5B4A8A", "#F7F5FA"],
}


def test_v2_repeats_are_caught_and_different_families_pass():
    for a, b in (("E04_red", "E06_red"), ("E04_choc", "E06_choc"), ("E04_lav", "E06_lav")):
        assert kp.too_close(V2[a], V2[b]), (a, b)
    assert kp.too_close(V2["E04_red"], V2["E04_lav"]) is None
    assert kp.too_close(["#2B6CB0", "#A7D3F2", "#F4F8FB"], ["#FF7A1A", "#FFE0C2", "#1A1A1A"]) is None
    assert kp.de2000(kp.hex_lab(["#FFFFFF"])[0], kp.hex_lab(["#FFFFFF"])[0]) < 1e-6


def test_palette_issues_inside_design_and_against_the_lot():
    opts = [{"palette": [{"hex": h} for h in V2["E04_red"]]}, {"palette": [{"hex": h} for h in V2["E06_red"]]},
            {"palette": [{"hex": h} for h in V2["E04_lav"]]}]
    iss = kp.palette_issues(opts)
    assert any("options 1 and 2" in x for x in iss) and not any("options 1 and 3" in x for x in iss)
    iss = kp.palette_issues([opts[2]], avoid=[{"hexes": V2["E06_lav"], "label": "QB_VLT_E06 PA3"}])
    assert iss and "QB_VLT_E06 PA3" in iss[0]
    plan = [{"hexes": h} for _, h in kp.FALLBACK[:3]]
    assert any("assigned palette" in x for x in kp.palette_issues(opts, plan=plan))


def test_repair_drops_repeats_and_fills_from_fallback():
    pals = [{"hexes": V2["E04_red"]}, {"hexes": V2["E06_red"]}, {"hexes": V2["E04_choc"]}]
    out = kp.repair(pals, 6)
    assert len(out) == 6 and not kp.lot_issues(out)
    assert out[0]["hexes"] == V2["E04_red"] and out[2]["hexes"] == V2["E04_choc"] and out[1].get("id")  # gap filled from the library


def test_image_palette_check_prefers_own_palette():
    rgb = np.zeros((40, 40, 3), np.uint8)
    rgb[:, :20] = (0x2B, 0x6C, 0xB0)
    rgb[:, 20:] = (0xF4, 0xF8, 0xFB)
    m = np.ones((40, 40), bool)
    blue = ["#2B6CB0", "#A7D3F2", "#F4F8FB"]
    ok, info = kp.image_palette_check(rgb, m, blue, [("red", V2["E04_red"])])
    assert ok and info["own"] < info["closest_d"]
    ok, _ = kp.image_palette_check(rgb, m, V2["E04_red"], [("blue", blue)])
    assert not ok


def test_apply_palette_snaps_nail_colours():
    opt = {"palette": [{"hex": h} for h in V2["E04_red"]],
           "nails": [{"colors": ["#B3122E", "#F4C7C9"]}] * 5}
    o = kt.apply_palette(opt, {"hexes": kp.FALLBACK[3][1]})
    assert o["palette_forced"] and [p["hex"] for p in o["palette"]] == kp.FALLBACK[3][1]
    assert all(c in kp.FALLBACK[3][1] for n in o["nails"] for c in n["colors"])
    assert kt.apply_palette(opt, {"hexes": V2["E06_red"]}) is opt  # already the planned colours


def test_library_is_real_gel_shades_with_sources_and_enough_distinct_palettes():
    lib = kp.library()
    assert len(lib["colors"]) >= 60 and len(lib["palettes"]) >= 20
    assert all(c["url"].startswith("https://") for c in lib["colors"] if c["brand"] != "accent")
    out = kp.repair([], 9, "Valentine 2027")  # 3 designs x 3 options, all from the library
    assert len(out) == 9 and not kp.lot_issues(out) and all(p.get("id") for p in out)
    assert all((p.get("wear") or 0) >= kp.MIN_WEAR for p in out)
    assert kp.wear_of(out[0]["hexes"]) == out[0]["wear"]


def test_plan_keeps_library_ids_only():
    pals = kp._norm({"palettes": [{"id": "classic-red", "sub_theme": "x"}, {"id": "neon-sea", "sub_theme": "y"}]})
    assert pals[0]["hexes"] == kp.by_id("classic-red")["hexes"] and pals[1]["hexes"] == []
    out = kp.repair(pals, 3)
    assert out[0]["id"] == "classic-red" and len(out) == 3 and not kp.lot_issues(out)


def test_figurative_objects_are_refused():
    opt = {"nails": [{"elements": [{"action": "swap", "old_object": "leaf", "new_object": "basket",
                                    "new": "1 woven basket charm"}]}] * 5}
    iss = kt.options_issues([opt, opt, opt])
    assert any("figurative" in x for x in iss)
    ok = {"nails": [{"elements": [{"action": "swap", "old_object": "leaf", "new_object": "swirl",
                                   "new": "1 free-hand rose-gold line swirl"}]}] * 5}
    assert not any("figurative" in x or "share" in x for x in kt.options_issues([ok, ok, ok]))
