"""360-degree coverage check: can an angle be measured at every can orientation?

Simulates a simple camera-side angle measurement on ideal geometry:

* the camera sees the half of the can facing it (surface angle -90..+90 deg);
* a surface angle t projects to image row y = R * sin(t);
* a feature edge closer than EDGE_TOLERANCE_PX to the can silhouette is "truncated";
* fully visible -> centroid; one edge truncated -> the other edge; both -> skipped;
* features are tried in a fixed priority order and the first usable one wins.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

# Example values: set them to your own camera geometry
CAN_RADIUS_PX = 150.0     # can radius in the camera image
EDGE_TOLERANCE_PX = 8.0   # closer to the silhouette than this = cut off
PRIORITY = ("target_center", "barcode", "logo")


def wrap180(a: float) -> float:
    a = a % 360.0
    return a - 360.0 if a > 180.0 else a


@dataclass
class Sample:
    facing_deg: int          # label angle currently facing the camera
    feature: str | None      # feature used for the angle, None = no angle
    method: str              # "centroid", "edge" or "none"
    sigma_deg: float | None  # angle error for 1 px of mask jitter (1 / (R cos t))


def _feature_state(center: float, width: float, facing: float, R: float, tol: float):
    """Return (method, measured surface angle) for one feature, or (None, None)."""
    c = wrap180(center - facing)
    hi, lo = c + width / 2.0, c - width / 2.0
    if not (hi > -90.0 and lo < 90.0):
        return None, None                      # on the back of the can
    hi_v, lo_v = min(hi, 90.0), max(lo, -90.0)
    top_trunc = R - R * math.sin(math.radians(hi_v)) < tol
    bot_trunc = R + R * math.sin(math.radians(lo_v)) < tol
    if top_trunc and bot_trunc:
        return None, None
    if not top_trunc and not bot_trunc:
        return "centroid", c
    return "edge", (lo_v if top_trunc else hi_v)


def simulate(feats: dict, R: float = CAN_RADIUS_PX, tol: float = EDGE_TOLERANCE_PX,
             step: int = 1) -> list[Sample]:
    """Run the feature choice for every facing angle 0..359.

    feats: {role: {"center_angle", "width_deg", ...}}, as returned by build_label_map().
    """
    out = []
    for facing in range(0, 360, step):
        chosen = Sample(facing, None, "none", None)
        for name in PRIORITY:
            f = feats[name]
            method, t = _feature_state(f["center_angle"], f["width_deg"], facing, R, tol)
            if method:
                cos_t = max(math.cos(math.radians(t)), 1e-3)
                chosen = Sample(facing, name, method, math.degrees(1.0 / (R * cos_t)))
                break
        out.append(chosen)
    return out


# An angle counts as reliable when 1 px of mask error moves the result by at most this much.
# Edges measured close to the can silhouette (|t| > ~70 deg) blow up: 1 / cos(t).
RELIABLE_SIGMA_DEG = 1.0


def is_reliable(s: Sample) -> bool:
    return s.sigma_deg is not None and s.sigma_deg <= RELIABLE_SIGMA_DEG


def _ranges(samples: list[Sample], bad) -> list[tuple[int, int]]:
    """Contiguous facing-angle ranges where bad(sample) is true."""
    out, start = [], None
    for s in samples:
        if bad(s) and start is None:
            start = s.facing_deg
        elif not bad(s) and start is not None:
            out.append((start, s.facing_deg - 1))
            start = None
    if start is not None:
        out.append((start, samples[-1].facing_deg))
    # A zone running across 0 deg is one zone: (280, 80) means 280..359 and 0..80
    if len(out) > 1 and out[0][0] == samples[0].facing_deg and out[-1][1] == samples[-1].facing_deg:
        out = [(out[-1][0], out[0][1])] + out[1:-1]
    return out


def summarize(samples: list[Sample]) -> dict:
    """Coverage numbers, dead zones (no angle) and weak zones (angle found but unreliable)."""
    n = len(samples)
    ok = [s for s in samples if s.feature]
    worst = max((s.sigma_deg for s in ok), default=None)
    return {
        "coverage_pct": round(100.0 * len(ok) / n, 1),
        "reliable_pct": round(100.0 * sum(is_reliable(s) for s in samples) / n, 1),
        "centroid_pct": round(100.0 * sum(s.method == "centroid" for s in samples) / n, 1),
        "dead_zones": _ranges(samples, lambda s: s.feature is None),
        "weak_zones": _ranges(samples, lambda s: s.feature is not None and not is_reliable(s)),
        "worst_sigma_deg_per_px": None if worst is None else round(worst, 2),
    }


def coverage_summary(feats: dict) -> tuple[dict, list[Sample]]:
    """What the page and boxes.json show: is there an angle at every facing angle?

    The reliability layer (weak_zones, reliable_pct) is computed by summarize() but not
    shown for now.
    """
    samples = simulate(feats)
    s = summarize(samples)
    return {
        "model": {
            "can_radius_px": CAN_RADIUS_PX,
            "edge_tolerance_px": EDGE_TOLERANCE_PX,
            "priority": list(PRIORITY),
            "note": "Ideal cylinder, no tilt. Facing angle = label angle at the camera, target_center = 0 deg.",
        },
        "coverage_pct": s["coverage_pct"],
        "centroid_pct": s["centroid_pct"],
        "dead_zones": s["dead_zones"],
    }, samples
