"""Write one export folder: image.png, boxes.json, preview.png.

image.png and box_xyxy are the SAM input (box prompts on the flattened label).
The label_map numbers in boxes.json are for cross-checking only, when the
SAM masks or the final label angles look wrong.
"""
from __future__ import annotations

import errno
import hashlib
import json
import os
import re
import tempfile
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

from . import COLOR_SOURCE, DISPLAY_BGR, ROLE_COLOR, ROLES
from .coverage import coverage_summary
from .label_map import Box, build_label_map

FORMAT = "feature_select/boxes v1"
MIN_BOX_PX = 2
LOW_RES_WIDTH_PX = 1000  # below this, 1 px of box error is worth more than ~0.36 deg


def load_label(data: bytes) -> tuple[np.ndarray, list[str]]:
    """Any image file -> (8-bit RGB, warnings for the operator).

    The page shows the result of this function, so what the operator draws on is
    exactly what image.png will contain.
    """
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError("file is not a readable image")
    warnings = []
    if img.dtype == np.uint16:
        img = (img >> 8).astype(np.uint8)
        warnings.append("16-bit image reduced to 8 bit.")
    elif img.dtype != np.uint8:
        raise ValueError(f"unsupported pixel type {img.dtype}")
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 1:
        img = cv2.cvtColor(img[:, :, 0], cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        a = img[:, :, 3]
        if a.min() == 255 or (data[:2] == b"BM" and a.max() == 0):
            img = img[:, :, :3]  # opaque, or a 32-bit BMP whose 4th byte is unused padding
        else:
            if not a[:, 0].any() or not a[:, -1].any():
                warnings.append("Left or right edge is fully transparent: the image may have margins. "
                                "The whole width is taken as one full turn (360 deg).")
            f = a[:, :, None].astype(np.float32) / 255.0
            img = (img[:, :, :3] * f + 255 * (1 - f)).astype(np.uint8)
            warnings.append("Transparent pixels flattened onto white.")
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    width = rgb.shape[1]
    if width < LOW_RES_WIDTH_PX:
        warnings.append(f"Low resolution: {width} px wide, 1 px = {360.0 / width:.2f} deg.")
    return rgb, warnings


def decode_image(data: bytes) -> np.ndarray:
    """Any image file -> 8-bit RGB (see load_label)."""
    return load_label(data)[0]


def encode_png(rgb: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    if not ok:
        raise ValueError("could not encode PNG")
    return buf.tobytes()


def parse_boxes(raw: dict, width: int, height: int) -> dict:
    """{role: [x0, y0, x1, y1]} -> {role: Box}, clipped to the image."""
    boxes = {}
    for role in ROLES:
        if role not in raw:
            raise ValueError(f"box missing: {role}")
        vals = raw[role]
        if len(vals) != 4 or not all(isinstance(v, (int, float)) and np.isfinite(v) for v in vals):
            raise ValueError(f"box must be 4 finite numbers: {role}")
        x0, y0, x1, y1 = (int(round(v)) for v in vals)
        box = Box(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)).clip(width, height)
        if box.w < MIN_BOX_PX or box.h < MIN_BOX_PX:
            raise ValueError(f"box too small or outside the image: {role}")
        boxes[role] = box
    return boxes


def boxes_payload(boxes: dict, width: int, height: int, source_file: str, source_sha256: str = "") -> dict:
    numbers = build_label_map(boxes, width)
    entries = []
    for role in ROLES:
        b, c = boxes[role], ROLE_COLOR[role]
        entries.append({
            "label": role,
            "color": c["color"],
            "color_bgr": list(c["bgr"]),
            "color_rgb": list(c["bgr"][::-1]),
            "mask_channel_bgr": c["mask_channel_bgr"],
            "box_xyxy": [b.x0, b.y0, b.x1, b.y1],
            "x": b.x0, "y": b.y0, "w": b.w, "h": b.h,
            **numbers[role],
        })
    return {
        "format": FORMAT,
        "image": "image.png",
        "source_file": source_file,
        "source_sha256": source_sha256,
        "image_size": {"width": width, "height": height},
        "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "image_note": "image.png holds 8-bit RGB pixels; cv2.imread returns them as BGR, PIL as RGB.",
        "box_format": "box_xyxy = [x0, y0, x1, y1] in image.png pixels, x1 = x + w, y1 = y + h (SAM box prompt)",
        "coordinates": "origin top-left, x to the right, y down; label angles increase with +x",
        "color_convention": {
            "source": COLOR_SOURCE,
            **{r: {"color": ROLE_COLOR[r]["color"], "color_bgr": list(ROLE_COLOR[r]["bgr"]),
                   "color_rgb": list(ROLE_COLOR[r]["bgr"][::-1])} for r in ROLES},
        },
        "reference": {
            "note": "center_px, width_px, center_angle, width_deg describe each box as an angle "
                    "(whole image = 360 deg, target_center = 0 deg). For cross-checking only.",
            "label_width_px": width,
            "scale_deg_per_px": round(360.0 / width, 5),
        },
        "mask_rules": {
            "size": "same as image.png",
            "background_bgr": [0, 0, 0],
            "paint_order": ["logo", "barcode", "target_center"],
            "note": "Suggested for the feature mask: paint later features on top, so a small target "
                    "inside the logo keeps its own bounding box.",
        },
        "coverage": coverage_summary(numbers)[0],
        "boxes": entries,
    }


def draw_preview(rgb: np.ndarray, boxes: dict) -> np.ndarray:
    """BGR image with each box outlined in its display colour (barcode purple, see DISPLAY_BGR)."""
    out = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    for role in ROLES:
        b, bgr = boxes[role], DISPLAY_BGR[role]
        cv2.rectangle(out, (b.x0, b.y0), (b.x1 - 1, b.y1 - 1), bgr, 2)
        text = f"{role} {b.w}x{b.h}"
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
        ty = b.y0 - 6 if b.y0 - th - 8 >= 0 else b.y1 + th + 6
        cv2.rectangle(out, (b.x0, ty - th - 4), (b.x0 + tw + 6, ty + 4), bgr, cv2.FILLED)
        ink = (0, 0, 0) if role == "logo" else (255, 255, 255)  # readable on pure green
        cv2.putText(out, text, (b.x0 + 3, ty), cv2.FONT_HERSHEY_SIMPLEX, 0.5, ink, 1, cv2.LINE_AA)
    return out


def to_json(payload: dict) -> str:
    """Indented JSON with number lists kept on one line, e.g. "box_xyxy": [42, 42, 226, 367]."""
    text = json.dumps(payload, indent=2)
    return re.sub(r"\[([-\d.,\s]+)\]", lambda m: "[" + re.sub(r"\s+", "", m.group(1)).replace(",", ", ") + "]", text)


def safe_name(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]+", "_", name).strip("_") or "label"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _write_image(path: Path, bgr: np.ndarray):
    if not cv2.imwrite(str(path), bgr):
        raise OSError(f"could not write {path.name}")


OUTPUT_FILES = ("image.png", "boxes.json", "preview.png")


def write_temp_export(root: Path, rgb: np.ndarray, boxes: dict, source_file: str, source_sha256: str = "") -> Path:
    """Write the three output files into a new hidden temp folder under root; return it.

    The caller renames the folder into place, so a visible output folder is always complete.
    """
    height, width = rgb.shape[:2]
    root.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=".export-", dir=root))
    try:
        _write_image(tmp / "image.png", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
        payload = boxes_payload(boxes, width, height, source_file, source_sha256)
        (tmp / "boxes.json").write_text(to_json(payload), encoding="utf-8")
        _write_image(tmp / "preview.png", draw_preview(rgb, boxes))
        os.chmod(tmp, 0o755)  # mkdtemp creates 0700
        return tmp
    except BaseException:
        remove_dir(tmp)
        raise


def remove_dir(path: Path):
    """Remove a flat folder (our export folders have no subfolders)."""
    for f in path.glob("*"):
        f.unlink()
    path.rmdir()


def export(out_root, name: str, rgb: np.ndarray, boxes: dict, source_file: str, source_sha256: str = "") -> Path:
    """Create <out_root>/<name>_<timestamp>/ with image.png, boxes.json, preview.png.

    Parallel exports never collide: each one renames its temp folder to a free name.
    """
    root = Path(out_root)
    tmp = write_temp_export(root, rgb, boxes, source_file, source_sha256)
    try:
        stem = f"{safe_name(name)}_{time.strftime('%Y%m%d-%H%M%S')}"
        for n in range(1, 1000):
            out = root / (stem if n == 1 else f"{stem}_{n}")
            try:
                os.rename(tmp, out)  # atomic; fails if out exists and is not empty
                return out
            except OSError as e:
                if e.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                    raise
        raise OSError("no free output folder name")
    except BaseException:
        remove_dir(tmp)
        raise
