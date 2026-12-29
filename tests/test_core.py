"""Regression tests.

1. Boxes give the expected label angles.
2. Export writes the SAM input: unchanged image + boxes.json + preview.
3. The page server serves the UI and runs the export.
"""
import base64
import http.client
import json
import os
import re
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from featsel import ROLE_COLOR, ROLES, coverage  # noqa: E402
from featsel.export import decode_image, export, parse_boxes  # noqa: E402
from featsel.label_map import Box, build_label_map  # noqa: E402

SHAPE = (320, 1600, 3)
# Made-up label, 1600 px wide
EXPECTED = {
    "logo": {"center_angle": 0.0, "width_deg": 108.0, "center_px": 800, "width_px": 480},
    "barcode": {"center_angle": 218.25, "width_deg": 40.5, "center_px": 170, "width_px": 180},
    "target_center": {"center_angle": 0.0, "width_deg": 13.5, "center_px": 800, "width_px": 60},
}
BOXES = {
    "logo": Box(560, 45, 1040, 215),
    "barcode": Box(80, 70, 260, 251),
    "target_center": Box(770, 250, 830, 271),
}


def sample_rgb(shape=SHAPE):
    return np.random.default_rng(0).integers(0, 256, shape, dtype=np.uint8)


def png_bytes(img_bgr_or_bgra) -> bytes:
    ok, buf = cv2.imencode(".png", img_bgr_or_bgra)
    assert ok
    return buf.tobytes()


def test_boxes_give_the_expected_angles():
    assert build_label_map(BOXES, SHAPE[1]) == EXPECTED


def test_missing_role_is_an_error():
    with pytest.raises(ValueError):
        build_label_map({"logo": BOXES["logo"]}, SHAPE[1])


def test_example_label_has_full_coverage():
    summary, samples = coverage.coverage_summary(EXPECTED)
    assert summary["coverage_pct"] == 100.0 and summary["dead_zones"] == []
    assert len(samples) == 360


def test_narrow_features_leave_dead_zones():
    narrow = {k: {"center_angle": 0.0, "width_deg": 10.0} for k in EXPECTED}
    summary, _ = coverage.coverage_summary(narrow)
    assert summary["coverage_pct"] < 60 and summary["dead_zones"]


def test_coverage_follows_priority():
    # Facing the target: target and logo are visible, the simulation tries target_center first
    _, samples = coverage.coverage_summary(EXPECTED)
    assert samples[0].feature == "target_center" and samples[0].method == "centroid"


def test_one_mask_channel_per_colour():
    # Mask channels: B = barcode, G = logo, R = target_center
    for role, channel in (("barcode", 0), ("logo", 1), ("target_center", 2)):
        c = ROLE_COLOR[role]
        assert c["mask_channel_bgr"] == channel
        assert c["bgr"][channel] == 255 and sum(c["bgr"]) == 255


def test_page_uses_the_same_colours():
    js = (ROOT / "static" / "app.js").read_text(encoding="utf-8")
    for role in ROLES:
        m = re.search(rf'id: "{role}".*?rgb: \[(\d+), (\d+), (\d+)\]', js)
        assert m, role
        assert tuple(int(v) for v in m.groups()) == ROLE_COLOR[role]["bgr"][::-1]


def test_export_writes_sam_inputs(tmp_path):
    rgb = sample_rgb()
    out = export(tmp_path, "my label!", rgb, BOXES, "label.png")
    assert out.name.startswith("my_label_")
    assert sorted(p.name for p in out.iterdir()) == ["boxes.json", "image.png", "preview.png"]

    back = cv2.cvtColor(cv2.imread(str(out / "image.png")), cv2.COLOR_BGR2RGB)
    assert np.array_equal(back, rgb)  # SAM gets the untouched image
    assert cv2.imread(str(out / "preview.png")).shape == SHAPE

    data = json.loads((out / "boxes.json").read_text())
    assert data["image"] == "image.png"
    assert data["image_size"] == {"width": SHAPE[1], "height": SHAPE[0]}
    by_label = {b["label"]: b for b in data["boxes"]}
    assert list(by_label) == list(ROLES)
    for role, b in by_label.items():
        box = BOXES[role]
        assert b["box_xyxy"] == [box.x0, box.y0, box.x1, box.y1]
        assert (b["x"], b["y"], b["w"], b["h"]) == (box.x0, box.y0, box.w, box.h)
        assert b["color_bgr"] == list(ROLE_COLOR[role]["bgr"])
        assert b["color_rgb"] == list(ROLE_COLOR[role]["bgr"][::-1])
        assert {k: b[k] for k in EXPECTED[role]} == EXPECTED[role]
    assert data["coverage"]["coverage_pct"] == 100.0 and data["coverage"]["dead_zones"] == []


def test_export_never_overwrites(tmp_path):
    a = export(tmp_path, "x", sample_rgb(), BOXES, "")
    b = export(tmp_path, "x", sample_rgb(), BOXES, "")
    assert a != b and a.exists() and b.exists()


def test_parse_boxes_clips_and_rejects():
    raw = {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()}
    raw["barcode"] = [260, 251, -5, 70]  # reversed corners, partly outside
    boxes = parse_boxes(raw, SHAPE[1], SHAPE[0])
    assert boxes["barcode"] == Box(0, 70, 260, 251)
    with pytest.raises(ValueError):
        parse_boxes({**raw, "logo": [5000, 0, 5100, 10]}, SHAPE[1], SHAPE[0])
    with pytest.raises(ValueError):
        parse_boxes({"logo": raw["logo"]}, SHAPE[1], SHAPE[0])


def test_transparent_png_is_flattened_onto_white():
    bgra = np.zeros((4, 4, 4), np.uint8)  # fully transparent
    assert (decode_image(png_bytes(bgra)) == 255).all()


def test_decoded_image_is_rgb():
    bgr = np.zeros((2, 2, 3), np.uint8)
    bgr[:, :, 0] = 255  # blue in OpenCV order
    assert decode_image(png_bytes(bgr))[0, 0].tolist() == [0, 0, 255]


@pytest.fixture()
def server(tmp_path):
    import app
    cfg = app.Config(tmp_path, public_url="http://ops.example:7860/featsel/", allow_origins=["http://ui.example:8080"])
    srv = ThreadingHTTPServer(("127.0.0.1", 0), app.make_handler(cfg))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1], tmp_path
    srv.shutdown()


def request(port, method, path, body=None, headers=None, full=False):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    h = {"Content-Type": "application/json"} if body else {}
    conn.request(method, path, body=body, headers={**h, **(headers or {})})
    res = conn.getresponse()
    data = res.read()
    return (res.status, data, dict(res.getheaders())) if full else (res.status, data)


def test_server_serves_page_and_blocks_other_files(server):
    port, _ = server
    status, body = request(port, "GET", "/")
    assert status == 200 and b"Feature Select" in body
    assert request(port, "GET", "/static/app.js")[0] == 200
    assert request(port, "GET", "/static/../app.py")[0] == 404


def test_server_export(server):
    port, out_root = server
    rgb = sample_rgb()
    req = {
        "name": "demo", "filename": "label.png", "width": SHAPE[1], "height": SHAPE[0],
        "image_b64": base64.b64encode(png_bytes(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))).decode(),
        "boxes": {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()},
    }
    status, body = request(port, "POST", "/api/export", json.dumps(req))
    res = json.loads(body)
    assert status == 200 and res["ok"], res
    assert Path(res["out_dir"]).parent == out_root
    assert res["boxes"]["source_file"] == "label.png"

    status, body = request(port, "POST", "/api/export", json.dumps({**req, "width": 10}))
    assert status == 400 and "size mismatch" in json.loads(body)["error"]


def test_server_coverage(server):
    port, _ = server
    req = {"width": SHAPE[1], "height": SHAPE[0], "boxes": {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()}}
    status, body = request(port, "POST", "/api/coverage", json.dumps(req))
    res = json.loads(body)
    assert status == 200 and res["coverage_pct"] == 100.0 and len(res["samples"]) == 360
    assert res["samples"][0] == ["target_center", "centroid"]
    status, _ = request(port, "POST", "/api/coverage", json.dumps({**req, "boxes": {}}))
    assert status == 400


# ---------------------------------------------------------------- review fixes (2026-10-21)
def test_bmp_with_unused_alpha_keeps_its_pixels():
    # 32-bit BMP whose 4th byte is padding (all 0): must not turn white
    bgra = np.zeros((4, 4, 4), np.uint8)
    bgra[..., 2] = 200
    ok, buf = cv2.imencode(".bmp", bgra)
    assert ok
    assert decode_image(buf.tobytes())[0, 0].tolist() == [200, 0, 0]


def test_load_warns_about_transparent_margins_and_low_resolution():
    from featsel.export import load_label
    bgra = np.full((4, 400, 4), 255, np.uint8)
    bgra[:, :10, 3] = 0  # transparent left margin
    _, warnings = load_label(png_bytes(bgra))
    text = " ".join(warnings)
    assert "transparent" in text and "Low resolution" in text


def test_parallel_exports_all_succeed(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(8) as pool:
        outs = list(pool.map(lambda _: export(tmp_path, "same", sample_rgb(), BOXES, ""), range(8)))
    assert len(set(outs)) == 8
    assert all(sorted(p.name for p in o.iterdir()) == ["boxes.json", "image.png", "preview.png"] for o in outs)
    assert not list(tmp_path.glob(".export-*"))  # no temp folders left


def test_failed_write_leaves_nothing(tmp_path, monkeypatch):
    import featsel.export as ex
    monkeypatch.setattr(ex.cv2, "imwrite", lambda *a, **k: False)
    with pytest.raises(OSError):
        export(tmp_path, "x", sample_rgb(), BOXES, "")
    assert list(tmp_path.iterdir()) == []


def test_non_finite_box_is_rejected():
    raw = {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()}
    with pytest.raises(ValueError):
        parse_boxes({**raw, "logo": [float("inf"), 0, 10, 10]}, SHAPE[1], SHAPE[0])


def test_dead_zone_across_zero_is_one_zone():
    # Only a narrow barcode at 180 deg: dead around 0 deg on both sides of the seam
    feats = {"target_center": {"center_angle": 180.0, "width_deg": 10.0},
             "barcode": {"center_angle": 180.0, "width_deg": 10.0},
             "logo": {"center_angle": 180.0, "width_deg": 10.0}}
    summary, _ = coverage.coverage_summary(feats)
    zones = summary["dead_zones"]
    assert len(zones) == 1 and zones[0][0] > zones[0][1]  # e.g. (276, 84) = across 0 deg


def test_boxes_json_tells_sam_how_to_paint(tmp_path):
    out = export(tmp_path, "x", sample_rgb(), BOXES, "label.png", "abc")
    data = json.loads((out / "boxes.json").read_text())
    assert data["mask_rules"]["paint_order"][-1] == "target_center"
    assert data["source_sha256"] == "abc"
    assert data["created_at"][-6] in "+-"  # ISO time with UTC offset, e.g. ...+02:00


def test_server_works_under_a_proxy_prefix(server):
    port, _ = server
    assert request(port, "GET", "/proxy/featsel/")[0] == 200
    assert request(port, "GET", "/proxy/featsel/static/app.css")[0] == 200
    assert request(port, "GET", "/proxy/featsel/healthz") == (200, b"ok")
    req = {"width": SHAPE[1], "height": SHAPE[0], "boxes": {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()}}
    assert request(port, "POST", "/proxy/featsel/api/coverage", json.dumps(req))[0] == 200


def test_server_load_returns_the_png_the_page_shows(server):
    port, _ = server
    rgb = sample_rgb((20, 30, 3))
    req = {"image_b64": base64.b64encode(png_bytes(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))).decode()}
    status, body = request(port, "POST", "/api/load", json.dumps(req))
    res = json.loads(body)
    assert status == 200 and (res["width"], res["height"]) == (30, 20)
    assert np.array_equal(decode_image(base64.b64decode(res["png_b64"])), rgb)
    status, body = request(port, "POST", "/api/load", json.dumps({"image_b64": base64.b64encode(b"nope").decode()}))
    assert status == 400 and "not a readable image" in json.loads(body)["error"]


def test_server_always_answers(server, tmp_path):
    port, out_root = server
    # bad Content-Length
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    conn.putrequest("POST", "/api/coverage")
    conn.putheader("Content-Length", "abc")
    conn.endheaders()
    assert conn.getresponse().status == 411
    # Infinity in a box
    req = {"width": SHAPE[1], "height": SHAPE[0], "boxes": {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()}}
    body = json.dumps(req).replace("[560, 45", "[Infinity, 45")
    assert request(port, "POST", "/api/coverage", body)[0] == 400
    # read-only output folder -> 500 with a message, not a dropped connection
    # chmod cannot make a folder read-only on Windows, and root ignores it
    if os.name == "posix" and os.geteuid() != 0:
        rgb = sample_rgb()
        exp = {"width": SHAPE[1], "height": SHAPE[0], "boxes": req["boxes"],
               "image_b64": base64.b64encode(png_bytes(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))).decode()}
        out_root.chmod(0o500)
        try:
            status, body = request(port, "POST", "/api/export", json.dumps(exp))
        finally:
            out_root.chmod(0o700)
        assert status == 500 and "PermissionError" in json.loads(body)["error"]


def test_opaque_alpha_gives_no_warning():
    from featsel.export import load_label
    bgra = np.full((4, 1400, 4), 255, np.uint8)
    assert load_label(png_bytes(bgra))[1] == []


# ---------------------------------------------------------------- sessions (integration)
def label_b64(rgb=None):
    rgb = sample_rgb() if rgb is None else rgb
    return base64.b64encode(png_bytes(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))).decode()


RAW_BOXES = {r: [b.x0, b.y0, b.x1, b.y1] for r, b in BOXES.items()}


def test_session_flow(server):
    port, out_root = server
    rgb = sample_rgb()
    status, body = request(port, "POST", "/featsel/api/sessions",
                           json.dumps({"image_b64": label_b64(rgb), "name": "cola_500", "filename": "cola.png"}))
    view = json.loads(body)
    assert status == 200 and view["session"]["status"] == "open" and view["files"] is None
    sid = view["session"]["id"]
    assert view["open_path"] == f"?session={sid}"
    assert view["open_url"] == f"http://ops.example:7860/featsel/?session={sid}"

    # the page loads the session image
    status, png = request(port, "GET", f"/featsel/api/sessions/{sid}/input")
    assert status == 200 and np.array_equal(decode_image(png), rgb)
    assert request(port, "GET", f"/featsel/api/sessions/{sid}/files/boxes.json")[0] == 404  # not exported yet

    # operator exports
    status, body = request(port, "POST", f"/featsel/api/sessions/{sid}/export", json.dumps({"boxes": RAW_BOXES}))
    view = json.loads(body)
    assert status == 200 and view["session"]["status"] == "exported" and view["session"]["exports"] == 1
    assert {b["label"]: b["box_xyxy"] for b in view["boxes"]["boxes"]} == RAW_BOXES
    assert view["boxes"]["source_file"] == "cola.png"

    # the interface reads the result
    status, body = request(port, "GET", f"/api/sessions/{sid}")
    assert json.loads(body)["files"]["image.png"] == f"api/sessions/{sid}/files/image.png"
    status, png = request(port, "GET", f"/api/sessions/{sid}/files/image.png")
    assert status == 200 and np.array_equal(decode_image(png), rgb)
    assert sorted(p.name for p in (out_root / "sessions" / sid / "result").iterdir()) == \
        ["boxes.json", "image.png", "preview.png"]

    # a second export replaces the first
    moved = {**RAW_BOXES, "barcode": [50, 70, 230, 251]}
    view = json.loads(request(port, "POST", f"/api/sessions/{sid}/export", json.dumps({"boxes": moved}))[1])
    assert view["session"]["exports"] == 2
    saved = json.loads((out_root / "sessions" / sid / "result" / "boxes.json").read_text())
    assert saved["boxes"][2]["box_xyxy"] == [50, 70, 230, 251]
    assert not list((out_root / "sessions" / sid).glob(".*"))  # no temp folders left


def test_session_errors(server):
    port, _ = server
    assert request(port, "GET", "/api/sessions/0123456789abcdef")[0] == 404
    assert request(port, "GET", "/api/sessions/../../etc")[0] == 404
    assert request(port, "POST", "/api/sessions/0123456789abcdef/export", json.dumps({"boxes": RAW_BOXES}))[0] == 404
    status, body = request(port, "POST", "/api/sessions", json.dumps({"image_b64": base64.b64encode(b"x").decode()}))
    assert status == 400 and "not a readable image" in json.loads(body)["error"]
    status, body = request(port, "POST", "/api/sessions", json.dumps({"name": "no image"}))
    assert status == 400 and "image_b64" in json.loads(body)["error"]
    status, body = request(port, "POST", "/api/sessions",
                           json.dumps({"image_b64": label_b64(), "return_url": "javascript:alert(1)"}))
    assert status == 400 and "return_url" in json.loads(body)["error"]


def test_cors_only_for_the_allowed_origin(server):
    port, _ = server
    ok = {"Origin": "http://ui.example:8080"}
    status, _, headers = request(port, "OPTIONS", "/api/sessions", headers=ok, full=True)
    assert status == 204 and headers["Access-Control-Allow-Origin"] == "http://ui.example:8080"
    assert "POST" in headers["Access-Control-Allow-Methods"]
    _, _, headers = request(port, "GET", "/healthz", headers=ok, full=True)
    assert headers["Access-Control-Allow-Origin"] == "http://ui.example:8080"
    _, _, headers = request(port, "GET", "/healthz", headers={"Origin": "http://evil.example"}, full=True)
    assert "Access-Control-Allow-Origin" not in headers


def test_sessions_survive_a_restart(tmp_path):
    from featsel import sessions
    state = sessions.create(tmp_path, png_bytes(cv2.cvtColor(sample_rgb(), cv2.COLOR_RGB2BGR)), "x")
    sessions.export(tmp_path, state["id"], RAW_BOXES)
    # a new process only has the folder
    assert sessions.get(tmp_path, state["id"])["status"] == "exported"
