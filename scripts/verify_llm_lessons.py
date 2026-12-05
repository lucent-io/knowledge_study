"""Replay the LLM lifecycle and its twelve lessons; optional local MLX probes."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree as ET
import struct

ROOT = Path(__file__).resolve().parents[1]
LAB = ROOT / "examples" / "llm_release_lab"


def validate_material():
    lessons = []
    for n in range(1, 13):
        hits = list(ROOT.glob(f"LLM平台_{n:02}_*.md"))
        assert len(hits) == 1, (n, hits)
        lessons.extend(hits)
    capstone = ROOT / "LLM平台_全生命周期实战.md"
    overview = capstone.read_text(encoding="utf-8")
    for doc in list(ROOT.glob("LLM平台_*.md")):
        md = doc.read_text(encoding="utf-8")
        assert md.count("```") % 2 == 0, f"unmatched code fence: {doc.name}"
        if doc in lessons:
            assert "## 自测" in md and "![" in md and ".svg)" in md, doc.name
            assert f"({doc.name})" in overview and f"({capstone.name})" in md, doc.name
        for _, target in re.findall(r"\[([^\]]*)\]\(([^)]+)\)", md):
            url = urlsplit(target)
            if not url.scheme and url.path:
                assert (doc.parent / unquote(url.path)).exists(), (doc.name, target)
    ns = "{http://www.w3.org/2000/svg}"
    images = ROOT / "assets" / "llm-release"
    for svg in images.glob("*.svg"):
        root = ET.parse(svg).getroot()
        assert root.findall(".//" + ns + "text") and root.findall(".//" + ns + "rect"), svg
        png = svg.with_suffix(".png").read_bytes()
        assert png[:8] == b"\x89PNG\r\n\x1a\n", svg
        assert struct.unpack(">II", png[16:24]) == (int(root.attrib["width"]), int(root.attrib["height"])), svg
    primary = json.loads((LAB / "results" / "sample-macos-mlx.json").read_text())
    repeat = json.loads((LAB / "results" / "recheck-macos-mlx-summary.json").read_text())
    for label in ("low", "burst"):
        first = primary["runs"][label]
        again = repeat["runs"][label]
        assert len(first["requests"]) == again["summary"]["ok"] == again["summary"]["offered"] == 12
        assert all(r["ok"] for r in first["requests"]) and first["config"]["rps"] == again["rps"]
        assert {k: v["fingerprint"] for k, v in primary["releases"].items()} == again["release_fingerprints"]
    print("PASS: 12 lessons, two-way lifecycle links, diagram pairs and benchmark records", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mlx", action="store_true", help="also run real KVCache and autograd experiments on a compatible MLX runtime")
    args = parser.parse_args()
    validate_material()
    tests = unittest.defaultTestLoader.discover(str(LAB), pattern="test_*.py")
    if not unittest.TextTestRunner().run(tests).wasSuccessful():
        return 1
    programs = {
        "concepts.py": "manifest stages kv rollback",
        "release_research.py": "identity timing manifest",
        "capacity_research.py": "timing pages rollback",
        "train_cases.py": "adapter queue checkpoint gate",
        "training_research.py": "quantize backfill commit paired",
    }
    for file, cases in programs.items():
        for case in cases.split():
            subprocess.run([sys.executable, str(LAB / file), case], check=True, stdout=subprocess.DEVNULL)
    for label in ("low", "burst"):
        subprocess.run([sys.executable, str(LAB / "release_research.py"), "identity", "--run", label], check=True)
    from lifecycle import MODES
    expected = {"wrong-evidence": ("REPAIR_RETRIEVAL", "A"), "leak": ("BLOCKED_DATA", "A"),
                "incomplete": ("BLOCKED_CHECKPOINT", "A"), "stale-gate": ("BLOCKED_GATE", "A"),
                "thin": ("CONTINUE_CANARY", "CANARY"), "rollback": ("ROLLED_BACK", "A"),
                "pass": ("SIMULATED_PROMOTION", "B")}
    assert set(MODES) == set(expected)
    for mode, decision in expected.items():
        raw = subprocess.check_output([sys.executable, str(LAB / "lifecycle.py"), mode, "--json"])
        result = json.loads(raw)
        assert (result["outcome"], result["route"]) == decision and result["holdout_unchanged"], mode
    subprocess.run([sys.executable, str(LAB / "online_window.py")], check=True)
    if args.mlx:
        for file in ("mlx_kv_probe.py", "mlx_lora_resume.py", "mlx_artifact_handoff.py"):
            subprocess.run([sys.executable, str(LAB / file)], check=True)
    print("PASS: 18 lesson cases + 7 lifecycle paths + 1 online window" +
          (" + 3 real MLX experiments" if args.mlx else " (MLX experiments not run)"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
