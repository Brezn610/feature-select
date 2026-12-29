"""Sessions: how another program (the team's interface) uses Feature Select.

1. The interface creates a session with the label image  -> session id
2. It opens the page with ?session=<id>; the operator draws and exports
3. It reads the result (status, boxes.json, files) for that id

Everything lives on disk, so a restart loses nothing:

    <out>/sessions/<id>/session.json   state (open / exported) and metadata
    <out>/sessions/<id>/input.png      the label as shown on the page
    <out>/sessions/<id>/result/        image.png, boxes.json, preview.png (latest export)
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
from datetime import datetime
from pathlib import Path

import cv2

from .export import OUTPUT_FILES, encode_png, load_label, parse_boxes, remove_dir, sha256, write_temp_export

ID_RE = re.compile(r"^[0-9a-f]{16}$")
_lock = threading.Lock()  # one export at a time per server; exports take well under a second


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _dir(out_root, sid: str) -> Path:
    if not ID_RE.match(sid or ""):
        raise KeyError(f"unknown session: {sid}")
    d = Path(out_root) / "sessions" / sid
    if not (d / "session.json").is_file():
        raise KeyError(f"unknown session: {sid}")
    return d


def _write_state(d: Path, state: dict):
    tmp = d / ".session.json.tmp"
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    os.replace(tmp, d / "session.json")  # atomic: readers never see half a file


def create(out_root, data: bytes, name: str = "", filename: str = "", return_url: str = "") -> dict:
    """Store the label image and return the new session state."""
    if return_url and not re.match(r"^https?://", return_url):
        raise ValueError("return_url must start with http:// or https://")
    rgb, warnings = load_label(data)
    sid = secrets.token_hex(8)
    d = Path(out_root) / "sessions" / sid
    d.mkdir(parents=True)
    (d / "input.png").write_bytes(encode_png(rgb))
    state = {
        "id": sid,
        "status": "open",
        "name": name or Path(filename).stem or "label",
        "filename": filename,
        "source_sha256": sha256(data),
        "width": rgb.shape[1],
        "height": rgb.shape[0],
        "warnings": warnings,
        "return_url": return_url,
        "created_at": _now(),
        "exported_at": None,
        "exports": 0,
    }
    _write_state(d, state)
    return state


def get(out_root, sid: str) -> dict:
    return json.loads((_dir(out_root, sid) / "session.json").read_text(encoding="utf-8"))


def input_path(out_root, sid: str) -> Path:
    return _dir(out_root, sid) / "input.png"


def result_path(out_root, sid: str, name: str) -> Path:
    if name not in OUTPUT_FILES:
        raise KeyError(f"unknown file: {name}")
    path = _dir(out_root, sid) / "result" / name
    if not path.is_file():
        raise KeyError(f"not exported yet: {name}")
    return path


def export(out_root, sid: str, raw_boxes: dict) -> dict:
    """Write the result for this session; a later export replaces the earlier one."""
    d = _dir(out_root, sid)
    with _lock:
        state = get(out_root, sid)
        rgb = cv2.cvtColor(cv2.imread(str(d / "input.png")), cv2.COLOR_BGR2RGB)
        boxes = parse_boxes(raw_boxes, state["width"], state["height"])
        tmp = write_temp_export(d, rgb, boxes, state["filename"], state["source_sha256"])
        result, old = d / "result", d / ".result-old"
        if old.exists():
            remove_dir(old)
        if result.exists():
            os.rename(result, old)
        os.rename(tmp, result)
        if old.exists():
            remove_dir(old)
        state.update(status="exported", exported_at=_now(), exports=state["exports"] + 1)
        _write_state(d, state)
    return state
