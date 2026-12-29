"""Frame mode: the operator boxes cans and features on real camera frames (training data).

Label mode (the rest of featsel) works on the flattened label: one box per feature.
Frame mode works on camera frames from the line: per frame, one `can` box per can
(also cans cut by the image edge) plus a box for every feature that is visible.
Several boxes per role are allowed. The boxes are the SAM prompts for the
training masks:

    mask   (features, BGR): target_center red, logo green, barcode blue
    mask2  (can body):      can blue

A frame set lives in one folder, saved frame by frame so no work is lost:

    <out>/framesets/<id>/frameset.json      name, frames and their status
    <out>/framesets/<id>/<stem>.png         the frame as shown on the page (SAM input)
    <out>/framesets/<id>/<stem>.json        boxes for this frame (after Save)
    <out>/framesets/<id>/<stem>_preview.png boxes drawn on the frame (after Save)
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

from . import COLOR_SOURCE, DISPLAY_BGR, ROLE_COLOR
from .export import MIN_BOX_PX, decode_image, encode_png, safe_name, sha256, to_json
from .label_map import Box

FORMAT = "feature_select/frame_boxes v1"
FRAME_ROLES = ("can", "target_center", "logo", "barcode")

# Where each role goes. The model has 4 output channels: B/G/R of `mask` + B of `mask2` = barcode, logo, target_center, can.
FRAME_ROLE_COLOR = {
    "can": {"color": "blue", "bgr": (255, 0, 0), "mask_file": "mask2", "model_channel": 3},
    **{r: {**ROLE_COLOR[r], "mask_file": "mask", "model_channel": ROLE_COLOR[r]["mask_channel_bgr"]}
       for r in ("target_center", "logo", "barcode")},
}

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_lock = threading.Lock()  # frameset.json is shared by all frames of a set


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _write_json(path: Path, obj: dict, compact_lists: bool = False):
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(to_json(obj) if compact_lists else json.dumps(obj, indent=2), encoding="utf-8")
    os.replace(tmp, path)  # atomic: readers never see half a file


def _set_dir(out_root, set_id: str) -> Path:
    d = Path(out_root) / "framesets" / (set_id or "")
    if not ID_RE.match(set_id or "") or not (d / "frameset.json").is_file():
        raise KeyError(f"unknown frame set: {set_id}")
    return d


def _frame_entry(index: dict, stem: str) -> dict:
    for f in index["frames"]:
        if f["stem"] == stem:
            return f
    raise KeyError(f"unknown frame: {stem}")


# ---------------------------------------------------------------- frame sets
def create_set(out_root, name: str) -> dict:
    set_id = f"{safe_name(name)[:40]}_{time.strftime('%Y%m%d-%H%M%S')}_{secrets.token_hex(2)}"
    d = Path(out_root) / "framesets" / set_id
    d.mkdir(parents=True)
    index = {"format": "feature_select/frameset v1", "id": set_id, "name": name or "frames",
             "created_at": _now(), "frames": []}
    _write_json(d / "frameset.json", index)
    return index


def get_set(out_root, set_id: str) -> dict:
    return json.loads((_set_dir(out_root, set_id) / "frameset.json").read_text(encoding="utf-8"))


def add_frame(out_root, set_id: str, data: bytes, filename: str) -> dict:
    """Store one camera frame; returns its entry in the set (status "todo")."""
    d = _set_dir(out_root, set_id)
    rgb = decode_image(data)
    with _lock:
        index = get_set(out_root, set_id)
        base = safe_name(Path(filename).stem)[:80] or "frame"
        taken = {f["stem"] for f in index["frames"]}
        stem, n = base, 1
        while stem in taken:
            n += 1
            stem = f"{base}_{n}"
        (d / f"{stem}.png").write_bytes(encode_png(rgb))
        entry = {"stem": stem, "source_file": filename, "source_sha256": sha256(data),
                 "width": rgb.shape[1], "height": rgb.shape[0], "status": "todo", "boxes": 0}
        index["frames"].append(entry)
        _write_json(d / "frameset.json", index)
    return entry


def frame_image(out_root, set_id: str, stem: str) -> Path:
    d = _set_dir(out_root, set_id)
    _frame_entry(get_set(out_root, set_id), stem)
    return d / f"{stem}.png"


def frame_boxes(out_root, set_id: str, stem: str) -> dict | None:
    """Saved boxes.json content of a frame, or None if not saved yet."""
    d = _set_dir(out_root, set_id)
    _frame_entry(get_set(out_root, set_id), stem)
    path = d / f"{stem}.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None


def preview_path(out_root, set_id: str, stem: str) -> Path:
    path = _set_dir(out_root, set_id) / f"{stem}_preview.png"
    if not path.is_file():
        raise KeyError(f"not saved yet: {stem}")
    return path


# ---------------------------------------------------------------- boxes of one frame
def parse_frame_boxes(raw: list, width: int, height: int) -> list[tuple[str, Box]]:
    """[{label, box_xyxy}, ...] -> [(role, Box)], clipped to the image. Any number per role."""
    if not isinstance(raw, list):
        raise ValueError("boxes must be a list")
    out = []
    for i, item in enumerate(raw):
        role = item.get("label") if isinstance(item, dict) else None
        if role not in FRAME_ROLES:
            raise ValueError(f"box {i}: label must be one of {', '.join(FRAME_ROLES)}")
        vals = item.get("box_xyxy")
        if (not isinstance(vals, list) or len(vals) != 4
                or not all(isinstance(v, (int, float)) and np.isfinite(v) for v in vals)):
            raise ValueError(f"box {i} ({role}): box_xyxy must be 4 finite numbers")
        x0, y0, x1, y1 = (int(round(v)) for v in vals)
        box = Box(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)).clip(width, height)
        if box.w < MIN_BOX_PX or box.h < MIN_BOX_PX:
            raise ValueError(f"box {i} ({role}): too small or outside the image")
        out.append((role, box))
    # Stable order: cans first, then features, each left to right
    return sorted(out, key=lambda rb: (FRAME_ROLES.index(rb[0]), rb[1].x0, rb[1].y0))


def frame_payload(entry: dict, boxes: list[tuple[str, Box]], no_can: bool) -> dict:
    entries = []
    for role, b in boxes:
        c = FRAME_ROLE_COLOR[role]
        entries.append({
            "label": role,
            "color": c["color"],
            "color_bgr": list(c["bgr"]),
            "color_rgb": list(c["bgr"][::-1]),
            "mask_file": c["mask_file"],
            "model_channel": c["model_channel"],
            "box_xyxy": [b.x0, b.y0, b.x1, b.y1],
            "x": b.x0, "y": b.y0, "w": b.w, "h": b.h,
        })
    return {
        "format": FORMAT,
        "image": f"{entry['stem']}.png",
        "source_file": entry["source_file"],
        "source_sha256": entry["source_sha256"],
        "image_size": {"width": entry["width"], "height": entry["height"]},
        "saved_at": _now(),
        "status": "no_can" if no_can else "annotated",
        "image_note": "image png holds 8-bit RGB pixels; cv2.imread returns them as BGR, PIL as RGB.",
        "box_format": "box_xyxy = [x0, y0, x1, y1] in image pixels, x1 = x + w, y1 = y + h (SAM box prompt)",
        "coordinates": "origin top-left, x to the right, y down",
        "mask_rules": {
            "files": "mask = features (target_center red, logo green, barcode blue); mask2 = can body (blue). "
                     "Never paint the can into mask: blue there means barcode.",
            "size": "same as the original frame; name each mask exactly like source_file",
            "background_bgr": [0, 0, 0],
            "paint_order_mask": ["logo", "barcode", "target_center"],
            "no_can": "status no_can: both masks all black (empty belt, negative example)",
        },
        "color_convention": {
            "source": COLOR_SOURCE + "; can: channel 3",
            **{r: {"color": c["color"], "color_bgr": list(c["bgr"]), "color_rgb": list(c["bgr"][::-1]),
                   "mask_file": c["mask_file"], "model_channel": c["model_channel"]}
               for r, c in FRAME_ROLE_COLOR.items()},
        },
        "boxes": entries,
    }


def _tag_spots(role: str, b: Box, h: int) -> list[int]:
    """Top y of the name tag, best first (same rule as the page): features above their box, then
    below, then inside; cans below the can first, because features sit near its top edge."""
    if role == "can":
        return [b.y1 + 2, b.y0 - h - 2, b.y1 - h - 3, b.y0 + 3]
    return [b.y0 - h - 2, b.y1 + 2, b.y0 + 3, b.y1 - h - 3]


def draw_frame_preview(rgb: np.ndarray, boxes: list[tuple[str, Box]], no_can: bool) -> np.ndarray:
    """BGR frame with the boxes in their display colours (barcode purple); can boxes dashed.
    Name tags are drawn last and placed so they do not cover each other."""
    out = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    for role, b in boxes:
        bgr = DISPLAY_BGR[role]
        if role == "can":
            for x in range(b.x0, b.x1, 16):
                cv2.line(out, (x, b.y0), (min(x + 8, b.x1 - 1), b.y0), bgr, 3)
                cv2.line(out, (x, b.y1 - 1), (min(x + 8, b.x1 - 1), b.y1 - 1), bgr, 3)
            for y in range(b.y0, b.y1, 16):
                cv2.line(out, (b.x0, y), (b.x0, min(y + 8, b.y1 - 1)), bgr, 3)
                cv2.line(out, (b.x1 - 1, y), (b.x1 - 1, min(y + 8, b.y1 - 1)), bgr, 3)
        else:
            cv2.rectangle(out, (b.x0, b.y0), (b.x1 - 1, b.y1 - 1), bgr, 3)

    H = out.shape[0]
    placed = []
    hits = lambda r: any(r[0] < q[0] + q[2] and q[0] < r[0] + r[2] and r[1] < q[1] + q[3] and q[1] < r[1] + r[3]
                         for q in placed)
    for role, b in boxes:
        text = f"{role} {b.w}x{b.h}"
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.6, 2)
        w, h = tw + 8, th + 10
        tag = None
        for y in _tag_spots(role, b, h):
            if y < 0 or y + h > H:
                continue
            for dx in range(0, max(0, b.w - w) + 1, w + 4):
                if not hits((b.x0 + dx, y, w, h)):
                    tag = (b.x0 + dx, y, w, h)
                    break
            if tag:
                break
        tag = tag or (b.x0, max(0, _tag_spots(role, b, h)[0]), w, h)  # crowded: overlap rather than hide
        placed.append(tag)
        x, y = tag[0], tag[1]
        cv2.rectangle(out, (x, y), (x + w, y + h), DISPLAY_BGR[role], cv2.FILLED)
        ink = (0, 0, 0) if role == "logo" else (255, 255, 255)
        cv2.putText(out, text, (x + 4, y + h - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.6, ink, 2, cv2.LINE_AA)
    if no_can:
        cv2.putText(out, "NO CAN (empty frame)", (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (0, 0, 255), 3, cv2.LINE_AA)
    return out


def save_frame(out_root, set_id: str, stem: str, raw_boxes: list, no_can: bool) -> dict:
    """Write <stem>.json and <stem>_preview.png; update the frame's status in the set."""
    d = _set_dir(out_root, set_id)
    with _lock:
        index = get_set(out_root, set_id)
        entry = _frame_entry(index, stem)
        boxes = parse_frame_boxes(raw_boxes, entry["width"], entry["height"])
        if no_can and boxes:
            raise ValueError("a frame marked 'no can' must not have boxes")
        if not no_can and not any(role == "can" for role, _ in boxes):
            raise ValueError("draw at least one can box, or mark the frame as 'no can'")
        payload = frame_payload(entry, boxes, no_can)
        rgb = cv2.cvtColor(cv2.imread(str(d / f"{stem}.png")), cv2.COLOR_BGR2RGB)
        ok = cv2.imwrite(str(d / f".{stem}_preview.tmp.png"), draw_frame_preview(rgb, boxes, no_can))
        if not ok:
            raise OSError(f"could not write the preview of {stem}")
        os.replace(d / f".{stem}_preview.tmp.png", d / f"{stem}_preview.png")
        _write_json(d / f"{stem}.json", payload, compact_lists=True)
        entry.update(status=payload["status"], boxes=len(boxes), saved_at=payload["saved_at"])
        _write_json(d / "frameset.json", index)
    return payload
