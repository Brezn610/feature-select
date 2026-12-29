"use strict";
// Browser port of featsel/label_map.py and featsel/coverage.py. Same rules, same rounding:
// tests/test_web_core.py compares both on random boxes.
const Core = (() => {
  const ROLES = ["target_center", "logo", "barcode"];
  const PRIORITY = ["target_center", "barcode", "logo"];
  const R = 150, TOL = 8;  // example camera values, see featsel/coverage.py
  const rad = (d) => (d * Math.PI) / 180;
  const mod = (a, n) => { const r = a % n; return r < 0 ? r + n : r; };

  // Python's round(x, 2): exact ties (x.125, x.375, ...) go to the even digit
  function round2(x) {
    const eighths = x * 8;
    if (Number.isInteger(eighths) && eighths % 2 !== 0) {
      const lo = Math.floor(x * 100);
      return (lo % 2 === 0 ? lo : lo + 1) / 100;
    }
    return Number(x.toFixed(2));
  }

  // boxes: {role: [x0, y0, x1, y1]} in image pixels, x1 and y1 exclusive
  function labelMap(boxes, W) {
    const scale = 360 / W, out = {};
    const center = (b) => b[0] + Math.floor((b[2] - b[0]) / 2);
    const ref = center(boxes.target_center);
    for (const r of ROLES) {
      const b = boxes[r];
      out[r] = {
        center_angle: r === "target_center" ? 0 : round2(mod(center(b) * scale - ref * scale, 360)),
        width_deg: round2((b[2] - b[0]) * scale),
        center_px: center(b),
        width_px: b[2] - b[0],
      };
    }
    return out;
  }

  const wrap180 = (a) => { a = mod(a, 360); return a > 180 ? a - 360 : a; };

  function featureState(f, facing) {
    const c = wrap180(f.center_angle - facing);
    const hi = c + f.width_deg / 2, lo = c - f.width_deg / 2;
    if (!(hi > -90 && lo < 90)) return null;                       // on the back of the can
    const top = R - R * Math.sin(rad(Math.min(hi, 90))) < TOL;     // cut off by one edge
    const bottom = R + R * Math.sin(rad(Math.max(lo, -90))) < TOL; // cut off by the other
    if (top && bottom) return null;
    return top || bottom ? "edge" : "centroid";
  }

  function coverage(boxes, W) {
    const map = labelMap(boxes, W), samples = [];
    for (let d = 0; d < 360; d++) {
      let s = [null, "none"];
      for (const r of PRIORITY) {
        const m = featureState(map[r], d);
        if (m) { s = [r, m]; break; }
      }
      samples.push(s);
    }
    let zones = [], start = null;
    samples.forEach(([f], d) => {
      if (!f && start === null) start = d;
      else if (f && start !== null) { zones.push([start, d - 1]); start = null; }
    });
    if (start !== null) zones.push([start, 359]);
    if (zones.length > 1 && zones[0][0] === 0 && zones[zones.length - 1][1] === 359) {
      zones = [[zones[zones.length - 1][0], zones[0][1]], ...zones.slice(1, -1)];  // across 0 deg
    }
    const seen = samples.filter((s) => s[0]).length;
    return { coverage_pct: Number(((100 * seen) / 360).toFixed(1)), dead_zones: zones, samples, map };
  }
  return { ROLES, labelMap, coverage };
})();
if (typeof module !== "undefined") module.exports = Core;
