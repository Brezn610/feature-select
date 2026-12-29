"""Box geometry and the label_map numbers for each box.

Only the bounding box of each feature matters. The whole flattened image is one
full turn of the label (360 deg).
"""
from __future__ import annotations

from dataclasses import dataclass

from . import ROLES


@dataclass(frozen=True)
class Box:
    """Axis-aligned box in image pixels, half-open: x0 <= x < x1, y0 <= y < y1."""
    x0: int
    y0: int
    x1: int
    y1: int

    @property
    def w(self) -> int:
        return self.x1 - self.x0

    @property
    def h(self) -> int:
        return self.y1 - self.y0

    @property
    def center_x(self) -> int:
        # Integer pixel, rounded down
        return self.x0 + self.w // 2

    def clip(self, width: int, height: int) -> "Box":
        return Box(max(0, self.x0), max(0, self.y0), min(width, self.x1), min(height, self.y1))


def build_label_map(boxes: dict, label_width: int) -> dict:
    """center_px / width_px / center_angle / width_deg per role.

    Angles are relative to the target_center box (= 0 deg); label_width px = 360 deg.
    """
    missing = [r for r in ROLES if r not in boxes]
    if missing:
        raise ValueError(f"missing feature boxes: {', '.join(missing)}")

    scale = 360.0 / label_width
    ref_px = boxes["target_center"].center_x

    def entry(role: str) -> dict:
        box = boxes[role]
        angle = 0.0 if role == "target_center" else round((box.center_x * scale - ref_px * scale) % 360, 2)
        return {
            "center_angle": angle,
            "width_deg": round(box.w * scale, 2),
            "center_px": box.center_x,
            "width_px": box.w,
        }

    return {role: entry(role) for role in ("logo", "barcode", "target_center")}
