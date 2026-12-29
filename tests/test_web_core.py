"""The online demo (docs/core.js) must give the same numbers as the Python tool."""
import json
import random
import shutil
import subprocess
from pathlib import Path

import pytest

from featsel.coverage import coverage_summary
from featsel.label_map import Box, build_label_map

CORE = Path(__file__).resolve().parent.parent / "docs" / "core.js"
JS = """
const C = require(process.argv[1]);
const cases = JSON.parse(require("fs").readFileSync(0));
console.log(JSON.stringify(cases.map((c) => C.coverage(c.boxes, c.width))));
"""


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_browser_port_matches_python():
    rng, cases = random.Random(1), []
    for _ in range(1500):
        width = rng.choice([360, 640, 1000, 1600, 2048, 2880, rng.randint(200, 5000)])
        boxes = {}
        for role in ("target_center", "logo", "barcode"):
            w = rng.randint(2, max(2, int(width * rng.choice([0.05, 0.2, 0.7, 1.0]))))
            x0 = rng.randint(0, width - w)
            boxes[role] = [x0, 0, x0 + w, 50]
        cases.append({"width": width, "boxes": boxes})
    out = subprocess.run(["node", "-e", JS, str(CORE)], input=json.dumps(cases),
                         capture_output=True, text=True, check=True).stdout
    for case, js in zip(cases, json.loads(out), strict=True):
        numbers = build_label_map({r: Box(*b) for r, b in case["boxes"].items()}, case["width"])
        summary, samples = coverage_summary(numbers)
        assert js["map"] == numbers, case
        assert js["coverage_pct"] == summary["coverage_pct"], case
        assert [tuple(z) for z in js["dead_zones"]] == summary["dead_zones"], case
        assert js["samples"] == [[s.feature, s.method] for s in samples], case
