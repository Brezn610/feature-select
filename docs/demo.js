"use strict";
{
const $ = (id) => document.getElementById(id);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const MARKS = [
  { id: "target_center", name: "Target", where: "the small ring below the berry" },
  { id: "logo", name: "Logo", where: "the big berry" },
  { id: "barcode", name: "Barcode", where: "the striped block next to the berry" },
];
const COLOR = { target_center: css("--target"), logo: css("--logo"), barcode: css("--barcode") };
const RING = { centroid: css("--good"), edge: css("--edge"), none: css("--bad"), empty: "#74344f" };
// Boxes for the made-up label, used by "Show me" and the dashed hints
const HINT = { target_center: [770, 740, 830, 800], logo: [700, 300, 900, 500], barcode: [960, 250, 1120, 560] };
const PANEL = [60, 200, 300, 600];
const MIN = 4;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

const label = $("label"), lx = label.getContext("2d");
const can = $("can"), cx = can.getContext("2d");
const ring = $("ring"), rx = ring.getContext("2d");
const S = { img: null, W: 1600, H: 900, own: false, name: "example", boxes: {}, active: "target_center",
  past: [], drag: null, turn: 0, cov: null, spin: !calm, demo: 0, sawBlind: false };

const missing = () => MARKS.filter((m) => !S.boxes[m.id]);
const markOf = (id) => MARKS.find((m) => m.id === id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const copy = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, [...v]]));

function size(cv, c) {
  const d = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) {
    cv.width = Math.round(w * d); cv.height = Math.round(h * d);
  }
  c.setTransform(d, 0, 0, d, 0, 0);
  c.clearRect(0, 0, w, h);
  return [w, h];
}

// ---------------------------------------------------------------- flat label
function drawLabel() {
  if (!S.img) return;
  const [w] = size(label, lx), k = w / S.W;
  lx.drawImage(S.img, 0, 0, w, S.H * k);
  if (S.cov) shadeBack(k);
  const hint = !S.own && !S.boxes[S.active] && !S.drag ? HINT[S.active] : null;
  if (hint) frame(hint, k, COLOR[S.active], true);
  if (!S.own && S.sawBlind && S.cov && S.cov.dead_zones.length && !S.drag) frame(PANEL, k, "#fff", true);
  for (const m of MARKS) if (S.boxes[m.id]) frame(S.boxes[m.id], k, COLOR[m.id], false, m.name);
}

function frame([x0, y0, x1, y1], k, color, dashed, name) {
  const x = x0 * k, y = y0 * k, w = (x1 - x0) * k, h = (y1 - y0) * k;
  lx.setLineDash(dashed ? [7, 6] : []);
  lx.lineWidth = 5; lx.strokeStyle = "rgba(0,0,0,.55)"; lx.strokeRect(x, y, w, h);
  lx.lineWidth = 2.5; lx.strokeStyle = color; lx.strokeRect(x, y, w, h);
  lx.setLineDash([]);
  if (!name) return;
  lx.font = "600 13px sans-serif";
  const tw = lx.measureText(name).width + 10, ty = y >= 20 ? y - 20 : y + h;
  lx.fillStyle = color; lx.fillRect(x - 1, ty, tw, 20);
  lx.fillStyle = "#1d0912"; lx.fillText(name, x + 4, ty + 14);
}

// Label x in front of the camera. Angles grow with x; the target mark is 0 deg.
function frontX() {
  const t = S.boxes.target_center, ref = t ? t[0] + (t[2] - t[0]) / 2 : S.W / 2;
  return (((ref + (S.turn / 360) * S.W) % S.W) + S.W) % S.W;
}

function shadeBack(k) {
  const a = (frontX() + S.W / 4) % S.W, len = S.W / 2;
  lx.fillStyle = "rgba(20,4,12,.6)";
  lx.fillRect(a * k, 0, Math.min(len, S.W - a) * k, S.H * k);
  if (a + len > S.W) lx.fillRect(0, 0, (a + len - S.W) * k, S.H * k);
}

// ---------------------------------------------------------------- the can
function drawCan() {
  if (!S.img) return;
  const [w, h] = size(can, cx), now = S.cov ? S.cov.samples[S.turn] : null, blind = now && !now[0];
  const H = h * 0.76, R = Math.min(w * 0.4, (H * S.W) / (2 * Math.PI * S.H)), mid = w / 2;
  const top = (h - H) / 2, dip = R * 0.17, front = frontX();
  cx.fillStyle = "rgba(0,0,0,.35)";
  cx.beginPath(); cx.ellipse(mid, top + H + dip * 0.9, R * 1.12, dip * 1.1, 0, 0, 7); cx.fill();
  const step = 1 / (devicePixelRatio || 1);
  for (let x = -R; x < R; x += step) {
    const t = Math.asin(clamp((x + step / 2) / R, -1, 1));
    const src = (((front + (t / (2 * Math.PI)) * S.W) % S.W) + S.W) % S.W;
    const y = top + dip * Math.cos(t);
    cx.drawImage(S.img, Math.min(src, S.W - 1), 0, 1, S.H, mid + x, y, step + 0.4, H);
    for (const m of MARKS) {
      const b = S.boxes[m.id];
      if (!b || src < b[0] || src >= b[2]) continue;
      const used = now && now[0] === m.id;
      cx.globalAlpha = used ? 0.5 : 0.2;
      cx.fillStyle = COLOR[m.id];
      cx.fillRect(mid + x, y + (b[1] / S.H) * H, step + 0.4, ((b[3] - b[1]) / S.H) * H);
      cx.globalAlpha = 1;
    }
  }
  const g = cx.createLinearGradient(mid - R, 0, mid + R, 0);
  for (const [o, c] of [[0, "rgba(0,0,0,.62)"], [0.22, "rgba(0,0,0,.05)"], [0.34, "rgba(255,255,255,.26)"],
    [0.46, "rgba(255,255,255,0)"], [0.75, "rgba(0,0,0,.16)"], [1, "rgba(0,0,0,.7)"]]) g.addColorStop(o, c);
  cx.fillStyle = g;
  cx.beginPath();
  cx.moveTo(mid - R, top); cx.ellipse(mid, top, R, dip, 0, Math.PI, 0, true);
  cx.lineTo(mid + R, top + H); cx.ellipse(mid, top + H, R, dip, 0, 0, Math.PI);
  cx.closePath(); cx.fill();
  const lid = cx.createLinearGradient(mid - R, 0, mid + R, 0);
  lid.addColorStop(0, "#8d8790"); lid.addColorStop(0.35, "#f4f1f3"); lid.addColorStop(1, "#857e88");
  cx.fillStyle = lid; cx.beginPath(); cx.ellipse(mid, top, R, dip, 0, 0, 7); cx.fill();
  cx.fillStyle = "#b9b2bb"; cx.beginPath(); cx.ellipse(mid, top + 1, R * 0.86, dip * 0.8, 0, 0, 7); cx.fill();
  cx.fillStyle = "#77707b"; cx.beginPath(); cx.ellipse(mid, top + dip * 0.28, R * 0.24, dip * 0.27, 0, 0, 7); cx.fill();
  if (blind) {
    cx.lineWidth = 4; cx.strokeStyle = RING.none;
    cx.strokeRect(mid - R - 10, top - dip - 8, 2 * R + 20, H + 2 * dip + 16);
  }
}

function drawRing() {
  const [w] = size(ring, rx), c = w / 2, ang = (d) => ((d - 90) * Math.PI) / 180;
  for (let d = 0; d < 360; d++) {
    rx.fillStyle = S.cov ? RING[S.cov.samples[d][1]] : RING.empty;
    rx.beginPath(); rx.arc(c, c, c - 8, ang(d - 0.5), ang(d + 0.7));
    rx.arc(c, c, c - 26, ang(d + 0.7), ang(d - 0.5), true); rx.fill();
  }
  const a = ang(S.turn);
  rx.lineWidth = 4; rx.strokeStyle = "#fff"; rx.beginPath();
  rx.moveTo(c + Math.cos(a) * (c - 31), c + Math.sin(a) * (c - 31));
  rx.lineTo(c + Math.cos(a) * (c - 2), c + Math.sin(a) * (c - 2)); rx.stroke();
  rx.fillStyle = "#fdebd3"; rx.font = "700 19px sans-serif"; rx.textAlign = "center"; rx.textBaseline = "middle";
  rx.fillText(`${S.turn}°`, c, c);
}

// ---------------------------------------------------------------- text
function words() {
  const c = S.cov, left = missing(), m = markOf(S.active);
  for (const b of $("picks").children) {
    b.setAttribute("aria-pressed", b.dataset.id === S.active);
    b.classList.toggle("done", !!S.boxes[b.dataset.id]);
  }
  $("undo").disabled = !S.past.length;
  $("save").disabled = !c;
  $("show").hidden = S.own;
  $("pct").textContent = c ? `${c.coverage_pct} %` : "–";
  $("pct").className = !c ? "" : c.dead_zones.length ? "bad" : "good";
  const gone = c ? c.samples.filter((s) => !s[0]).length : 0;
  $("zones").textContent = !c ? "of all directions readable. Box all three marks first."
    : gone ? `of all directions readable. Blind for ${gone}° of the turn.` : "of all directions readable. No blind spot.";
  if (S.demo) return;
  if (left.length) {
    $("say").textContent = S.own ? `Drag a box around the ${m.name.toLowerCase()} on your label.`
      : S.boxes[S.active] ? `Next, pick ${left[0].name} above.`
      : `Drag a box around ${m.where} (${m.name.toLowerCase()}).`;
  } else if (gone) {
    $("say").textContent = S.own
      ? "There is a blind spot. Pick a mark above and box something on the dark side of the label instead."
      : "There is a blind spot: turn the can to the red zone and see. The barcode sits too close to the logo. Pick Barcode and box the nutrition panel on the far left instead.";
  } else $("say").textContent = "Done. The camera can read this can from every side, and you did not write a line of code.";
}

function nowText() {
  const s = S.cov && S.cov.samples[S.turn];
  $("now").textContent = !s ? "Drag the can to turn it."
    : !s[0] ? "Blind here: no mark is usable."
    : `Camera uses: ${markOf(s[0]).name}${s[1] === "edge" ? " (one edge only)" : ""}.`;
}

const paint = () => { drawLabel(); drawCan(); drawRing(); nowText(); $("turn").value = S.turn; };

function changed() {
  S.cov = missing().length ? null : Core.coverage(S.boxes, S.W);
  if (S.cov && S.cov.dead_zones.length) S.sawBlind = true;
  words(); paint();
}
const remember = () => { S.past.push(copy(S.boxes)); if (S.past.length > 50) S.past.shift(); };
function pick(id) { S.active = id; words(); paint(); }
function turnTo(d) { S.turn = ((Math.round(d) % 360) + 360) % 360; paint(); }
function stopDemo() { S.demo = 0; $("show").textContent = "Show me"; }

// ---------------------------------------------------------------- input
function at(e) {
  const r = label.getBoundingClientRect();
  return [clamp(((e.clientX - r.left) / r.width) * S.W, 0, S.W), clamp(((e.clientY - r.top) / r.height) * S.H, 0, S.H)];
}
label.addEventListener("pointerdown", (e) => {
  if (!S.img || e.button) return;
  if (S.demo) { stopDemo(); changed(); }
  label.setPointerCapture(e.pointerId);
  S.drag = { from: at(e), before: copy(S.boxes) };
});
label.addEventListener("pointermove", (e) => {
  if (!S.drag) return;
  const [ax, ay] = S.drag.from, [bx, by] = at(e);
  S.boxes[S.active] = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)].map(Math.round);
  const b = S.boxes[S.active];
  if (b[2] - b[0] >= MIN && b[3] - b[1] >= MIN) changed();
});
function drop(ok) {
  const d = S.drag;
  if (!d) return;
  S.drag = null;
  const b = S.boxes[S.active], same = JSON.stringify(b) === JSON.stringify(d.before[S.active]);
  if (!ok || same || !b || b[2] - b[0] < MIN || b[3] - b[1] < MIN) S.boxes = d.before;
  else {
    S.past.push(d.before);
    if (missing().length) S.active = missing()[0].id;
  }
  changed();
}
label.addEventListener("pointerup", () => drop(true));
label.addEventListener("pointercancel", () => drop(false));

can.addEventListener("pointerdown", (e) => { S.spin = false; can.setPointerCapture(e.pointerId); S.grab = [e.clientX, S.turn]; });
can.addEventListener("pointermove", (e) => { if (S.grab) turnTo(S.grab[1] - (e.clientX - S.grab[0]) * 0.8); });
for (const n of ["pointerup", "pointercancel"]) can.addEventListener(n, () => { S.grab = null; });
$("turn").addEventListener("input", (e) => { S.spin = false; turnTo(Number(e.target.value)); });

$("undo").addEventListener("click", () => { stopDemo(); if (S.past.length) S.boxes = S.past.pop(); changed(); });
$("reset").addEventListener("click", () => {
  stopDemo();
  if (S.own) return useExample();
  if (Object.keys(S.boxes).length) remember();
  Object.assign(S, { boxes: {}, active: "target_center", sawBlind: false });
  changed();
});
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); $("undo").click(); }
});

$("save").addEventListener("click", () => {
  const out = {
    format: "feature_select/online-demo v1", source_file: S.name, image_size: { width: S.W, height: S.H },
    box_format: "box_xyxy = [x0, y0, x1, y1] in image pixels (SAM box prompt)",
    boxes: MARKS.map((m) => ({ label: m.id, box_xyxy: S.boxes[m.id], ...S.cov.map[m.id] })),
    coverage: { coverage_pct: S.cov.coverage_pct, dead_zones: S.cov.dead_zones },
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
  a.download = "boxes.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

function open(src, name, own) {
  const img = new Image();
  img.onload = () => {
    Object.assign(S, { img, W: img.naturalWidth, H: img.naturalHeight, own, name, boxes: {}, past: [],
      active: "target_center", sawBlind: false, turn: 0 });
    label.style.aspectRatio = `${S.W}/${S.H}`;
    changed();
  };
  img.onerror = () => { $("say").textContent = `${name} cannot be opened as an image. Try a PNG or JPG.`; };
  img.src = src;
}
const useExample = () => open("label.png", "label.png", false);
$("file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) { stopDemo(); open(URL.createObjectURL(f), f.name, true); }
});

// ---------------------------------------------------------------- "Show me": plays the whole task
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
$("show").addEventListener("click", async () => {
  if (S.demo) { stopDemo(); changed(); return; }
  const run = (S.demo = Date.now());
  const live = () => S.demo === run;
  $("show").textContent = "Stop";
  S.spin = false;
  if (Object.keys(S.boxes).length) remember();
  Object.assign(S, { boxes: {}, active: "target_center", sawBlind: false, turn: 0 });
  changed();
  const box = async (id, b, text) => {
    if (!live()) return;
    S.active = id; $("say").textContent = text; words();
    await wait(calm ? 300 : 900);
    for (let i = calm ? 20 : 1; i <= 20 && live(); i++) {
      const k = i / 20;
      S.boxes[id] = [b[0], b[1], Math.round(b[0] + (b[2] - b[0]) * k), Math.round(b[1] + (b[3] - b[1]) * k)];
      changed();
      await wait(28);
    }
  };
  const spin = async (to) => {
    const from = S.turn;
    for (let i = calm ? 60 : 1; i <= 60 && live(); i++) { turnTo(from + ((to - from) * i) / 60); await wait(24); }
  };
  await box("target_center", HINT.target_center, "First the target mark: it defines where 0° is.");
  await box("logo", HINT.logo, "Then the logo.");
  await box("barcode", HINT.barcode, "Then the barcode, right next to the logo.");
  if (live()) $("say").textContent = "Now turn the can. On this side there is nothing left to measure: a blind spot.";
  await spin(205);
  if (live()) await wait(calm ? 800 : 2200);
  if (live()) delete S.boxes.barcode;
  await box("barcode", PANEL, "The fix takes seconds: box the nutrition panel on the back instead of the barcode.");
  if (live()) await wait(700);
  await spin(360);
  if (live()) { stopDemo(); changed(); }
});

// ---------------------------------------------------------------- start
$("picks").innerHTML = MARKS.map((m) => `<button data-id="${m.id}" style="--c:${COLOR[m.id]}"><i></i>${m.name}</button>`).join("");
for (const b of $("picks").children) b.addEventListener("click", () => { if (S.demo) stopDemo(); pick(b.dataset.id); });
const ro = new ResizeObserver(() => paint());
ro.observe(label); ro.observe(can);
let last = 0;
function tick(t) {
  if (!S.spin) return;
  if (t - last > 50 && !S.drag && !document.hidden) { last = t; turnTo(S.turn + 1); }
  requestAnimationFrame(tick);
}
useExample();
requestAnimationFrame(tick);
}
