"""Pack extension/ into a clean zip for the Chrome Web Store.

Usage:  python tools/pack-extension.py [--bump] [--out DIR]
  --bump   increase manifest patch version (+1) before packing
  --out    output folder (default docs/chrome-store)

Only files the extension loads at runtime go in: manifest + files it names,
popup, rules, icons, and *.js pulled in via importScripts. Tests, docs,
_metadata (Chrome-generated), keys and dev tools stay out.
"""
import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extension"
EXCLUDE_DIRS = {"test", "_metadata", "node_modules", ".git"}
EXCLUDE_FILES = {"AGENTS.md", "README.md", "compare-generation-traces.js", "key.pem", ".DS_Store"}


def runtime_files(manifest: dict) -> set:
    files = {"manifest.json"}
    files.add(manifest["background"]["service_worker"])
    files.update(manifest["icons"].values())
    act = manifest.get("action", {})
    files.update(act.get("default_icon", {}).values())
    if act.get("default_popup"):
        files.add(act["default_popup"])
    for cs in manifest.get("content_scripts", []):
        files.update(cs.get("js", []))
        files.update(cs.get("css", []))
    for war in manifest.get("web_accessible_resources", []):
        files.update(war.get("resources", []))
    for rr in manifest.get("declarative_net_request", {}).get("rule_resources", []):
        files.add(rr["path"])
    # importScripts('a.js', 'b.js') in the service worker
    sw = (EXT / manifest["background"]["service_worker"]).read_text(encoding="utf-8")
    for call in re.findall(r"importScripts\(([^)]*)\)", sw):
        files.update(re.findall(r"['\"]([^'\"]+\.js)['\"]", call))
    # scripts / styles linked from html pages
    for f in list(files):
        if f.endswith(".html"):
            html = (EXT / f).read_text(encoding="utf-8")
            files.update(re.findall(r"(?:src|href)=['\"]([^'\":]+\.(?:js|css|png|svg))['\"]", html))
    return files


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bump", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "docs" / "chrome-store"))
    a = ap.parse_args()

    mpath = EXT / "manifest.json"
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    if a.bump:
        parts = [int(x) for x in manifest["version"].split(".")]
        parts[-1] += 1
        manifest["version"] = ".".join(map(str, parts))
        mpath.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")

    # MV3 policy guard: no remote code / eval in shipped JS
    files = sorted(runtime_files(manifest))
    bad = []
    for f in files:
        p = EXT / f
        if not p.is_file():
            bad.append(f"missing: {f}")
            continue
        if f in EXCLUDE_FILES or set(Path(f).parts) & EXCLUDE_DIRS:
            bad.append(f"excluded file referenced: {f}")
        if f.endswith(".js"):
            src = p.read_text(encoding="utf-8")
            for pat in (r"\beval\(", r"new Function\(", r"importScripts\(\s*['\"]https?:"):
                if re.search(pat, src):
                    bad.append(f"{f}: matches {pat}")
    if bad:
        print("ABORT:\n  " + "\n  ".join(bad))
        return 1

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    zpath = out / f"flowboard-bridge-{manifest['version']}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in files:
            zf.write(EXT / f, f)
    print(f"{zpath}  ({len(files)} files, {zpath.stat().st_size // 1024} KB, v{manifest['version']})")
    for f in files:
        print("  ", f)
    return 0


if __name__ == "__main__":
    sys.exit(main())
