"""Publish the reviewed screenshot pairs as originals and lossless WebP previews.

Requires Pillow. Run from the repository root:
    python landing-page/tools/optimize-images.py
    python landing-page/tools/optimize-images.py --scene browser-after

--scene republishes only the named scene, verifying and preserving every other
published original and preview byte-for-byte.

The review directory is immutable input. This only replaces published screenshot
assets; it never edits a capture, changes its colors, or resizes it.
"""
import argparse
import hashlib
import json
import shutil
from pathlib import Path
from PIL import Image

site = Path(__file__).resolve().parent.parent
review = site / "captures-review"
output = site / "assets" / "screenshots"
source = json.loads((review / "manifest.json").read_text(encoding="utf-8"))

names = {
    "01-chief-team-result": "team",
    "02-team-delegation-and-approval": "handoff",
    "03-attachments-skill-and-document-outputs": "documents",
    "04-document-execution-approval": "document-approval",
    "05-browser-comments-before": "browser-before",
    "06-browser-comments-after": "browser-after",
    "07-docfoo-cross-document": "sources",
    "08-docfoo-four-paper-library": "library",
    "09-study-comments-cross-document-answer": "study",
    "10-marimo-interactive-simulation": "notebook",
    "10b-marimo-higher-damping": "notebook-damped",
    "11-personal-note-with-image": "note",
    "12-teammate-reuses-docfoo-evidence": "evidence",
    "13-team-routines": "routines",
    "14-teammate-role-memory-and-workspace": "teammate",
    "15-marimo-notebook-write-approval": "notebook-approval",
    "17-connected-apps-catalogue": "apps",
    "18-shared-skills-library": "skills",
    "19-app-access-per-teammate": "app-access",
    "20-clarifying-questions": "questions",
    "21-model-and-thinking-choice": "models",
    "22-real-app-reading-list": "app-result",
    "23-recorded-graph-retrieval": "retrieval",
    "24-docfoo-evidence-boundary": "boundary",
    "25-marimo-live-pairing-result": "pairing",
    "26-persistent-browser-google-maps": "persistent-browser",
}
review_only = {"16-marimo-live-pairing-approval"}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--scene", action="append", choices=tuple(names.values()), help="Regenerate only this scene (repeatable)")
args = parser.parse_args()
selected = set(args.scene or names.values())
previous = {}
if args.scene:
    previous = {entry["file"]: entry for entry in json.loads((output / "manifest.json").read_text(encoding="utf-8"))["captures"]}
assert set(names).isdisjoint(review_only)
assert set(names) | review_only == {scene["id"] for scene in source["scenes"]}
output.mkdir(parents=True, exist_ok=True)
manifest = {
    "schemaVersion": 3,
    "sourceManifest": "../../captures-review/manifest.json",
    "models": source["models"],
    "previewMethod": "Lossless WebP at original dimensions; no recoloring or retouching.",
    "scenes": [],
    "captures": [],
}
keep = {"manifest.json"}
for scene in source["scenes"]:
    if scene["id"] in review_only:
        continue
    name = names[scene["id"]]
    manifest["scenes"].append({"name": name, "sourceScene": scene["id"]})
    for theme in ("light", "dark"):
        capture = scene["variants"][theme]
        original = review / capture["file"]
        digest = hashlib.sha256(original.read_bytes()).hexdigest()
        assert digest == capture["sha256"], f"Source changed: {original.name}"
        png = output / f"{name}-{theme}.png"
        webp = png.with_suffix(".webp")
        if name not in selected:
            entry = previous[png.name]
            assert digest == entry["sha256"] == hashlib.sha256(png.read_bytes()).hexdigest(), f"Unselected original changed: {png.name}"
            assert hashlib.sha256(webp.read_bytes()).hexdigest() == entry["previewSha256"], f"Unselected preview changed: {webp.name}"
            manifest["captures"].append(entry)
            keep.update((png.name, webp.name))
            continue
        if png != original:
            shutil.copyfile(original, png)
        with Image.open(original) as image:
            assert image.size == (capture["width"], capture["height"])
            image.save(webp, "WEBP", lossless=True, exact=True, method=6)
        manifest["captures"].append({
            "scene": name, "sourceScene": scene["id"],
            "file": png.name, "sourceFile": "../../captures-review/" + original.name,
            "theme": theme, "capturedAt": capture["capturedAt"],
            "width": capture["width"], "height": capture["height"],
            "sha256": digest, "preview": webp.name,
            "previewSha256": hashlib.sha256(webp.read_bytes()).hexdigest(),
        })
        keep.update((png.name, webp.name))
    print(f"{'Published' if name in selected else 'Verified'} {name}: Light + Dark")

for old in output.iterdir():
    if old.suffix in (".png", ".webp") and old.name not in keep:
        old.unlink()
(output / "manifest.json").write_text(
    json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
)
print(f"Regenerated {', '.join(sorted(selected))}; verified {len(manifest['captures'])} originals and lossless previews.")
