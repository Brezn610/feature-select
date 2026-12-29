"""Frame mode: boxes on camera frames for the training masks (mask + mask2)."""
import base64
import http.client
import json
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from featsel import ROLE_COLOR, frames  # noqa: E402

W, H = 400, 240
CAN = [40, 20, 360, 200]
LOGO = [100, 60, 200, 160]
TARGET = [140, 150, 170, 175]


def frame_bytes(value=200, gray=True):
    img = np.full((H, W) if gray else (H, W, 3), value, np.uint8)
    ok, buf = cv2.imencode(".bmp", img)
    assert ok
    return buf.tobytes()


def boxes(*pairs):
    return [{"label": r, "box_xyxy": b} for r, b in pairs]


def test_four_roles_and_where_they_go():
    assert frames.FRAME_ROLES == ("can", "target_center", "logo", "barcode")
    can = frames.FRAME_ROLE_COLOR["can"]
    assert can["bgr"] == (255, 0, 0) and can["mask_file"] == "mask2" and can["model_channel"] == 3
    for role in ("target_center", "logo", "barcode"):
        c = frames.FRAME_ROLE_COLOR[role]
        assert c["bgr"] == ROLE_COLOR[role]["bgr"] and c["mask_file"] == "mask"
        assert c["model_channel"] == ROLE_COLOR[role]["mask_channel_bgr"]


def test_several_boxes_per_role_sorted_cans_first():
    raw = boxes(("logo", LOGO), ("can", [380, 0, 399, 60]), ("can", CAN), ("target_center", TARGET))
    parsed = frames.parse_frame_boxes(raw, W, H)
    assert [r for r, _ in parsed] == ["can", "can", "target_center", "logo"]
    assert parsed[0][1].x0 == 40  # left to right within a role


@pytest.mark.parametrize("raw", [
    "nope",
    [{"label": "background", "box_xyxy": CAN}],
    [{"label": "can", "box_xyxy": [1, 2, 3]}],
    [{"label": "can", "box_xyxy": [float("inf"), 0, 5, 5]}],
    [{"label": "can", "box_xyxy": [500, 0, 600, 10]}],
])
def test_bad_boxes_are_rejected(raw):
    with pytest.raises(ValueError):
        frames.parse_frame_boxes(raw, W, H)


def test_set_flow_on_disk(tmp_path):
    s = frames.create_set(tmp_path, "training line 1")
    sid = s["id"]
    assert sid.startswith("training_line_1_")
    a = frames.add_frame(tmp_path, sid, frame_bytes(), "frame_001.BMP")
    b = frames.add_frame(tmp_path, sid, frame_bytes(), "frame_001.bmp")  # same stem -> suffix
    assert (a["stem"], b["stem"]) == ("frame_001", "frame_001_2")
    assert frames.frame_boxes(tmp_path, sid, a["stem"]) is None

    payload = frames.save_frame(tmp_path, sid, a["stem"], boxes(("can", CAN), ("logo", LOGO), ("target_center", TARGET)), False)
    assert payload["status"] == "annotated" and payload["source_file"] == "frame_001.BMP"
    can = payload["boxes"][0]
    assert can["label"] == "can" and can["mask_file"] == "mask2" and can["box_xyxy"] == CAN
    assert {b["label"]: b["mask_file"] for b in payload["boxes"][1:]} == {"target_center": "mask", "logo": "mask"}

    empty = frames.save_frame(tmp_path, sid, b["stem"], [], True)
    assert empty["status"] == "no_can" and empty["boxes"] == []

    index = frames.get_set(tmp_path, sid)
    assert [(f["status"], f["boxes"]) for f in index["frames"]] == [("annotated", 3), ("no_can", 0)]
    d = tmp_path / "framesets" / sid
    assert sorted(p.name for p in d.iterdir()) == sorted([
        "frameset.json", "frame_001.png", "frame_001.json", "frame_001_preview.png",
        "frame_001_2.png", "frame_001_2.json", "frame_001_2_preview.png"])
    # grayscale frame -> 3-channel PNG with the same pixels
    img = cv2.imread(str(d / "frame_001.png"))
    assert img.shape == (H, W, 3) and (img == 200).all()
    # saving again replaces the result
    frames.save_frame(tmp_path, sid, a["stem"], boxes(("can", CAN)), False)
    assert len(frames.frame_boxes(tmp_path, sid, a["stem"])["boxes"]) == 1


def test_save_rules(tmp_path):
    sid = frames.create_set(tmp_path, "x")["id"]
    stem = frames.add_frame(tmp_path, sid, frame_bytes(), "f.bmp")["stem"]
    with pytest.raises(ValueError, match="at least one can"):
        frames.save_frame(tmp_path, sid, stem, boxes(("logo", LOGO)), False)
    with pytest.raises(ValueError, match="no can"):
        frames.save_frame(tmp_path, sid, stem, boxes(("can", CAN)), True)
    with pytest.raises(KeyError):
        frames.save_frame(tmp_path, sid, "missing", boxes(("can", CAN)), False)
    with pytest.raises(KeyError):
        frames.get_set(tmp_path, "../../etc")


# ---------------------------------------------------------------- HTTP
@pytest.fixture()
def server(tmp_path):
    import app
    srv = ThreadingHTTPServer(("127.0.0.1", 0), app.make_handler(app.Config(tmp_path)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1], tmp_path
    srv.shutdown()


def call(port, method, path, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    conn.request(method, path, body=json.dumps(body) if body is not None else None,
                 headers={"Content-Type": "application/json"} if body is not None else {})
    res = conn.getresponse()
    data = res.read()
    return res.status, data


def test_frames_page_and_api(server):
    port, out_root = server
    status, page = call(port, "GET", "/proxy/featsel/frames")
    assert status == 200 and b"Frame mode" in page
    status, body = call(port, "POST", "/api/framesets", {"name": "line"})
    sid = json.loads(body)["frameset"]["id"]
    status, body = call(port, "POST", f"/api/framesets/{sid}/frames",
                        {"image_b64": base64.b64encode(frame_bytes(gray=False)).decode(), "filename": "a.bmp"})
    stem = json.loads(body)["frame"]["stem"]
    assert status == 200 and stem == "a"
    status, png = call(port, "GET", f"/api/framesets/{sid}/frames/{stem}/image")
    assert status == 200 and png[:4] == b"\x89PNG"
    assert call(port, "GET", f"/api/framesets/{sid}/frames/{stem}/preview")[0] == 404  # not saved yet

    status, body = call(port, "POST", f"/api/framesets/{sid}/frames/{stem}/save",
                        {"boxes": boxes(("can", CAN), ("barcode", [250, 60, 300, 150])), "no_can": False})
    res = json.loads(body)
    assert status == 200 and res["frameset"]["frames"][0]["status"] == "annotated"
    assert Path(res["folder"]).parent == out_root / "framesets"
    status, body = call(port, "GET", f"/api/framesets/{sid}/frames/{stem}")
    assert [b["label"] for b in json.loads(body)["boxes"]["boxes"]] == ["can", "barcode"]
    assert call(port, "GET", f"/api/framesets/{sid}/frames/{stem}/preview")[0] == 200

    status, body = call(port, "POST", f"/api/framesets/{sid}/frames/{stem}/save", {"boxes": boxes(("logo", LOGO))})
    assert status == 400 and "at least one can" in json.loads(body)["error"]
    assert call(port, "GET", "/api/framesets/nope_123")[0] == 404
    assert call(port, "POST", f"/api/framesets/{sid}/frames/nope/save", {"boxes": []})[0] == 404


def test_pages_show_barcode_purple_but_save_blue():
    import re
    from featsel import DISPLAY_BGR
    assert DISPLAY_BGR["barcode"] != frames.FRAME_ROLE_COLOR["barcode"]["bgr"]  # purple on screen
    assert frames.FRAME_ROLE_COLOR["barcode"]["bgr"] == (255, 0, 0)            # blue in the mask
    for page in ("app.js", "frames.js"):
        js = (ROOT / "static" / page).read_text(encoding="utf-8")
        for role, c in frames.FRAME_ROLE_COLOR.items():
            m = re.search(rf'id: "{role}".*?rgb: \[(\d+), (\d+), (\d+)\], show: \[(\d+), (\d+), (\d+)\]', js)
            if role == "can" and page == "app.js":
                assert m is None  # Label mode has no can
                continue
            assert m, (page, role)
            vals = [int(v) for v in m.groups()]
            assert tuple(vals[:3]) == c["bgr"][::-1], (page, role)              # saved colour
            assert tuple(vals[3:]) == DISPLAY_BGR[role][::-1], (page, role)     # shown colour
