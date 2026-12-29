"use strict";

// Fixed mask colours per feature (see featsel/__init__.py). The operator never picks them.
// `rgb` is the colour saved for the mask; `show` is how the box is drawn on screen. Barcode is
// shown purple so it is never confused with the blue can of Frame mode; it is still blue in the mask.
const ROLES = [
  { id: "target_center", name: "Target", rgb: [255, 0, 0], show: [255, 0, 0], color: "red" },
  { id: "logo", name: "Logo", rgb: [0, 255, 0], show: [0, 255, 0], color: "green" },
  { id: "barcode", name: "Barcode", rgb: [0, 0, 255], show: [170, 60, 255], color: "blue",
    note: "purple here · blue in mask" },
];
const HANDLE_PX = 7;   // handle hit size on screen
const MIN_BOX = 2;     // image px

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");

const S = {
  img: null, W: 0, H: 0, fileName: "", b64: "",
  boxes: {},            // role -> {x0, y0, x1, y1}, image px, half-open
  active: ROLES[0].id,
  view: { scale: 1, ox: 0, oy: 0 },
  drag: null, space: false, cursor: null,
  exported: false,
  facing: 0, showView: false,
  rev: 0, loadSeq: 0, sourceSha: "",
  session: null,  // set when opened by another interface with ?session=<id>
  exporting: false, exportError: null, stale: false,
  cov: null, covSeq: 0,  // /api/coverage result for the current boxes
};
const COV_COLORS = { centroid: "#2ea44f", edge: "#e3a008", none: "#e5484d", empty: "#4c4c68" };

const rgbCss = (rgb, a = 1) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
const roleOf = (id) => ROLES.find((r) => r.id === id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ------------------------------------------------------------------ view
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function fit() {
  if (!S.img) return;
  const cw = canvas.clientWidth, ch = canvas.clientHeight, pad = 24;
  const scale = Math.min((cw - 2 * pad) / S.W, (ch - 2 * pad) / S.H);
  S.view = { scale, ox: (cw - S.W * scale) / 2, oy: (ch - S.H * scale) / 2 };
  draw();
}

function zoomAt(sx, sy, scale) {
  const v = S.view;
  scale = clamp(scale, 0.05, 32);
  const ix = (sx - v.ox) / v.scale, iy = (sy - v.oy) / v.scale;
  S.view = { scale, ox: sx - ix * scale, oy: sy - iy * scale };
  draw();
}

const toImg = (sx, sy) => ({ x: (sx - S.view.ox) / S.view.scale, y: (sy - S.view.oy) / S.view.scale });
const toScr = (ix, iy) => ({ x: S.view.ox + ix * S.view.scale, y: S.view.oy + iy * S.view.scale });

// ------------------------------------------------------------------ drawing
function draw() {
  const cw = canvas.clientWidth, ch = canvas.clientHeight;
  ctx.clearRect(0, 0, cw, ch);
  if (!S.img) return;
  const v = S.view;
  ctx.imageSmoothingEnabled = v.scale < 2;
  ctx.drawImage(S.img, v.ox, v.oy, S.W * v.scale, S.H * v.scale);
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 1;
  ctx.strokeRect(v.ox - 0.5, v.oy - 0.5, S.W * v.scale + 1, S.H * v.scale + 1);
  if (S.showView && S.boxes.target_center) drawCameraSide();

  for (const r of ROLES) if (S.boxes[r.id] && r.id !== S.active) drawBox(r, S.boxes[r.id], false);
  if (S.boxes[S.active]) drawBox(roleOf(S.active), S.boxes[S.active], true);

  // Crosshair through the cursor while placing a corner
  if (S.cursor && (!S.drag || S.drag.type === "draw") && !S.space) {
    const p = toScr(S.cursor.x, S.cursor.y);
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, Math.round(p.y) + 0.5); ctx.lineTo(cw, Math.round(p.y) + 0.5);
    ctx.moveTo(Math.round(p.x) + 0.5, 0); ctx.lineTo(Math.round(p.x) + 0.5, ch);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawBox(role, b, active) {
  const a = toScr(b.x0, b.y0), c = toScr(b.x1, b.y1);
  const w = c.x - a.x, h = c.y - a.y;
  ctx.fillStyle = rgbCss(role.show, active ? 0.18 : 0.10);
  ctx.fillRect(a.x, a.y, w, h);
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = active ? 4 : 3;
  ctx.strokeRect(a.x, a.y, w, h);
  ctx.strokeStyle = rgbCss(role.show);
  ctx.lineWidth = active ? 2 : 1.5;
  ctx.strokeRect(a.x, a.y, w, h);

  const text = `${role.name}  ${b.x1 - b.x0}×${b.y1 - b.y0}`;
  ctx.font = "12px Consolas, monospace";
  const tw = ctx.measureText(text).width + 8;
  const ty = a.y - 18 >= 0 ? a.y - 18 : c.y;
  ctx.fillStyle = rgbCss(role.show);
  ctx.fillRect(a.x, ty, tw, 18);
  ctx.fillStyle = role.id === "logo" ? "#000" : "#fff";
  ctx.fillText(text, a.x + 4, ty + 13);

  if (active) {
    for (const [hx, hy] of handlePoints(b)) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(hx - 4, hy - 4, 8, 8);
      ctx.strokeStyle = rgbCss(role.show);
      ctx.lineWidth = 2;
      ctx.strokeRect(hx - 4, hy - 4, 8, 8);
    }
  }
}

// Label x of the camera centre for the current facing angle. Label angles grow with x and
// target_center is 0 deg.
function cameraX() {
  const t = S.boxes.target_center;
  const ref = t.x0 + Math.floor((t.x1 - t.x0) / 2);
  return (((ref + (S.facing / 360) * S.W) % S.W) + S.W) % S.W;
}

// Darken the half of the label on the back of the can; mark the camera centre and the can edges.
function drawCameraSide() {
  const cx = cameraX(), q = S.W / 4;
  const a = toScr(0, 0), sy = a.y, sh = S.H * S.view.scale;
  ctx.fillStyle = "rgba(0,0,20,0.62)";
  for (const [x0, x1] of wrapSpan(cx + q, cx + 3 * q)) {  // back half = camera +90..+270 deg
    const p = toScr(x0, 0), w = (x1 - x0) * S.view.scale;
    ctx.fillRect(p.x, sy, w, sh);
  }
  const line = (x, dash, color, width) => {
    const p = toScr(x, 0);
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(p.x, sy); ctx.lineTo(p.x, sy + sh); ctx.stroke();
    ctx.setLineDash([]);
  };
  line((cx - q + S.W) % S.W, [5, 4], "rgba(255,255,255,0.6)", 1);
  line((cx + q) % S.W, [5, 4], "rgba(255,255,255,0.6)", 1);
  line(cx, [], "#00cccc", 2);
  const p = toScr(cx, 0), text = `Camera ${S.facing}°`;
  ctx.font = "12px Consolas, monospace";
  const tw = ctx.measureText(text).width + 8;
  ctx.fillStyle = "#00cccc";
  ctx.fillRect(p.x - tw / 2, sy + sh - 18, tw, 18);
  ctx.fillStyle = "#000028";
  ctx.fillText(text, p.x - tw / 2 + 4, sy + sh - 5);
}

// [x0, x1) on the circular label, split at the seam into parts inside [0, W).
function wrapSpan(x0, x1) {
  const len = x1 - x0;
  x0 = ((x0 % S.W) + S.W) % S.W;
  x1 = x0 + len;
  return x1 <= S.W ? [[x0, x1]] : [[x0, S.W], [0, x1 - S.W]];
}

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
function handlePoints(b) {
  const a = toScr(b.x0, b.y0), c = toScr(b.x1, b.y1), mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
  return [[a.x, a.y], [mx, a.y], [c.x, a.y], [c.x, my], [c.x, c.y], [mx, c.y], [a.x, c.y], [a.x, my]];
}

function hitTest(sx, sy) {
  const b = S.boxes[S.active];
  if (!b) return null;
  const pts = handlePoints(b);
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(sx - pts[i][0]) <= HANDLE_PX && Math.abs(sy - pts[i][1]) <= HANDLE_PX) return HANDLES[i];
  }
  const a = toScr(b.x0, b.y0), c = toScr(b.x1, b.y1);
  return sx > a.x && sx < c.x && sy > a.y && sy < c.y ? "move" : null;
}

const CURSORS = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
  n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", move: "move" };

// ------------------------------------------------------------------ mouse
function eventPos(e) {
  const r = canvas.getBoundingClientRect();
  return { sx: e.clientX - r.left, sy: e.clientY - r.top };
}

canvas.addEventListener("mousedown", (e) => {
  if (!S.img) return;
  e.preventDefault();  // no text selection; also keeps focus, so leave any input field by hand
  if (document.activeElement && document.activeElement.tagName === "INPUT") document.activeElement.blur();
  const { sx, sy } = eventPos(e);
  if (S.space || e.button === 1) {
    S.drag = { type: "pan", sx, sy, ox: S.view.ox, oy: S.view.oy };
    return;
  }
  if (e.button !== 0) return;
  const p = toImg(sx, sy);
  const hit = hitTest(sx, sy);
  const prev = S.boxes[S.active] ? { ...S.boxes[S.active] } : null;
  if (hit === "move") S.drag = { type: "move", p, box: prev };
  else if (hit) S.drag = { type: "resize", handle: hit, box: prev };
  else S.drag = { type: "draw", p: { x: clamp(p.x, 0, S.W), y: clamp(p.y, 0, S.H) }, prev };
});

window.addEventListener("mousemove", (e) => {
  if (!S.img) return;
  const { sx, sy } = eventPos(e);
  const p = toImg(sx, sy);
  const inside = p.x >= 0 && p.y >= 0 && p.x < S.W && p.y < S.H;
  S.cursor = inside ? p : null;
  $("st-cursor").textContent = inside ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : "–";

  const d = S.drag;
  if (!d) {
    const hit = e.target === canvas ? hitTest(sx, sy) : null;
    canvas.style.cursor = S.space ? "grab" : (CURSORS[hit] || "crosshair");
    if (e.target === canvas) draw();
    return;
  }
  if (d.type === "pan") {
    S.view.ox = d.ox + sx - d.sx;
    S.view.oy = d.oy + sy - d.sy;
  } else if (d.type === "draw") {
    const q = { x: clamp(p.x, 0, S.W), y: clamp(p.y, 0, S.H) };
    S.boxes[S.active] = {
      x0: Math.round(Math.min(d.p.x, q.x)), y0: Math.round(Math.min(d.p.y, q.y)),
      x1: Math.round(Math.max(d.p.x, q.x)), y1: Math.round(Math.max(d.p.y, q.y)),
    };
  } else if (d.type === "move") {
    const b = d.box, w = b.x1 - b.x0, h = b.y1 - b.y0;
    const x0 = clamp(b.x0 + Math.round(p.x - d.p.x), 0, S.W - w);
    const y0 = clamp(b.y0 + Math.round(p.y - d.p.y), 0, S.H - h);
    S.boxes[S.active] = { x0, y0, x1: x0 + w, y1: y0 + h };
  } else if (d.type === "resize") {
    const b = { ...d.box }, x = Math.round(clamp(p.x, 0, S.W)), y = Math.round(clamp(p.y, 0, S.H));
    if (d.handle.includes("w")) b.x0 = Math.min(x, b.x1 - MIN_BOX);
    if (d.handle.includes("e")) b.x1 = Math.max(x, b.x0 + MIN_BOX);
    if (d.handle.includes("n")) b.y0 = Math.min(y, b.y1 - MIN_BOX);
    if (d.handle.includes("s")) b.y1 = Math.max(y, b.y0 + MIN_BOX);
    S.boxes[S.active] = b;
  }
  boxesChanged(false);
});

window.addEventListener("mouseup", () => {
  const d = S.drag;
  if (!d) return;
  S.drag = null;
  if (d.type === "draw") {
    const b = S.boxes[S.active];
    if (!b || b.x1 - b.x0 < MIN_BOX || b.y1 - b.y0 < MIN_BOX) {
      // A click without dragging: keep the previous box
      if (d.prev) S.boxes[S.active] = d.prev; else delete S.boxes[S.active];
      message("Drag to draw a box.");
    } else {
      const next = ROLES.find((r) => !S.boxes[r.id]);
      if (next) setActive(next.id);
    }
  }
  boxesChanged(true);
});

canvas.addEventListener("wheel", (e) => {
  if (!S.img) return;
  e.preventDefault();
  const { sx, sy } = eventPos(e);
  zoomAt(sx, sy, S.view.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  updateStatus();
}, { passive: false });

canvas.addEventListener("mouseleave", () => { S.cursor = null; $("st-cursor").textContent = "–"; draw(); });

// ------------------------------------------------------------------ keyboard
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.code === "Space") { S.space = true; canvas.style.cursor = "grab"; e.preventDefault(); return; }
  if (!S.img) return;
  const idx = ["1", "2", "3"].indexOf(e.key);
  if (idx >= 0) return setActive(ROLES[idx].id);
  if (e.key === "f" || e.key === "F") { fit(); updateStatus(); return; }
  const b = S.boxes[S.active];
  if (!b) return;
  if (e.key === "Delete" || e.key === "Backspace") { delete S.boxes[S.active]; boxesChanged(true); return; }
  const step = e.shiftKey ? 10 : 1;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (!d) return;
  e.preventDefault();
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  const x0 = clamp(b.x0 + d[0], 0, S.W - w), y0 = clamp(b.y0 + d[1], 0, S.H - h);
  S.boxes[S.active] = { x0, y0, x1: x0 + w, y1: y0 + h };
  boxesChanged(true);
});
window.addEventListener("keyup", (e) => {
  if (e.code === "Space") { S.space = false; canvas.style.cursor = "crosshair"; }
});

// ------------------------------------------------------------------ side panel
function buildRoles() {
  const host = $("roles");
  host.innerHTML = "";
  ROLES.forEach((r, i) => {
    const el = document.createElement("div");
    el.className = "role";
    el.dataset.role = r.id;
    el.innerHTML = `
      <div class="bar" style="background:${rgbCss(r.show)}"></div>
      <div>
        <div class="role-head">
          <span class="role-name">${i + 1} · ${r.name}</span>
          <span class="role-meta"><code>${r.id}</code> · ${r.note || r.color}</span>
        </div>
        <div class="coords">
          ${["x", "y", "w", "h"].map((k) => `<label>${k}<input type="number" data-k="${k}" min="0" step="1" disabled></label>`).join("")}
        </div>
      </div>
      <button class="btn ghost clear" title="Clear box" disabled>✕</button>`;
    el.addEventListener("mousedown", (e) => { if (e.target.tagName !== "BUTTON") setActive(r.id); });
    el.querySelector(".clear").addEventListener("click", () => { delete S.boxes[r.id]; setActive(r.id); boxesChanged(true); });
    el.querySelectorAll("input").forEach((inp) => inp.addEventListener("change", () => onCoordInput(r.id, el)));
    host.appendChild(el);
  });
}

function onCoordInput(id, el) {
  const v = {};
  el.querySelectorAll("input").forEach((inp) => { v[inp.dataset.k] = Math.round(Number(inp.value)); });
  if ([v.x, v.y, v.w, v.h].some((n) => !Number.isFinite(n))) return boxesChanged(true);
  const x0 = clamp(v.x, 0, S.W - MIN_BOX), y0 = clamp(v.y, 0, S.H - MIN_BOX);
  S.boxes[id] = { x0, y0, x1: clamp(x0 + v.w, x0 + MIN_BOX, S.W), y1: clamp(y0 + v.h, y0 + MIN_BOX, S.H) };
  boxesChanged(true);
}

function setActive(id) {
  S.active = id;
  document.querySelectorAll(".role").forEach((el) => el.classList.toggle("active", el.dataset.role === id));
  draw();
}

function boxesChanged(commit) {
  draw();
  document.querySelectorAll(".role").forEach((el) => {
    const b = S.boxes[el.dataset.role];
    const vals = b ? { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 } : {};
    el.querySelectorAll("input").forEach((inp) => {
      inp.disabled = !S.img;
      if (document.activeElement !== inp) inp.value = b ? vals[inp.dataset.k] : "";
    });
    el.querySelector(".clear").disabled = !b;
  });
  $("clear").disabled = !S.img || !!S.session;
  if (!commit) return;
  persistLabel();
  S.rev++;
  S.exportError = null;
  $("export").disabled = !S.img || missingRoles().length > 0 || S.exporting;
  if (S.exported) { S.exported = false; S.stale = true; }
  renderOut();
  refreshCoverage();
}

const missingRoles = () => ROLES.filter((r) => !S.boxes[r.id]).map((r) => r.name);
const zonesText = (zones) => zones.map(([a, b]) => (a === b ? `${a}°` : `${a}–${b}°`)).join(", ");

function renderOut() {
  if (!S.img) return setOut("Draw all three boxes to export.");
  const missing = missingRoles();
  if (missing.length) return setOut(`Missing: ${missing.join(", ")}.`);
  if (S.exporting) return setOut("Exporting…");
  if (S.exportError) return setOut(`Export failed: ${S.exportError}`, "error");
  if (S.exported) return setOut("Exported.", "ok");
  const dead = S.cov && S.cov.dead_zones.length
    ? ` Warning: no angle at ${zonesText(S.cov.dead_zones)}.` : "";
  if (S.stale) return setOut("Boxes changed after export. Export again." + dead, "error");
  setOut("Ready to export." + dead, dead ? "warn" : "ok");
}

function setOut(text, cls) {
  const el = $("out-msg");
  el.textContent = text;
  el.className = "hint" + (cls ? " " + cls : "");
}

function message(text) { $("st-msg").textContent = text; }

// POST to the server. URLs are relative so the page also works behind a proxy sub-path.
async function api(name, body) {
  const res = await fetch(`api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { throw new Error(`HTTP ${res.status}`); }
  if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function updateStatus() {
  $("st-size").textContent = S.img ? `${S.W} × ${S.H}` : "–";
  $("st-zoom").textContent = S.img ? `${Math.round(S.view.scale * 100)} %` : "–";
}

// ------------------------------------------------------------------ load image
// Show a decoded label (PNG from the server) and reset the boxes.
function applyImage(src, info, onReady) {
  const seq = ++S.loadSeq;
  const img = new Image();
  img.onload = () => {
    if (seq !== S.loadSeq) return;  // a newer file was opened meanwhile
    Object.assign(S, { img, W: info.width, H: info.height, fileName: info.filename, b64: info.png_b64 || "",
      sourceSha: info.source_sha256, boxes: info.boxes || {}, exported: false, stale: false, exportError: null,
      cov: null, facing: 0, showView: false, warnings: info.warnings, result: null });
    S.rev++;
    for (const id of ["facing", "facing-num", "show-view"]) $(id).disabled = false;
    $("show-view").checked = false;
    setFacing(0);
    $("empty").hidden = true;
    $("in-file").textContent = info.filename || "–";
    $("in-size").textContent = `${S.W} × ${S.H} px`;
    $("in-scale").textContent = `1 px = ${(360 / S.W).toFixed(3)}°  (width = 360°)`;
    $("in-warn").textContent = info.warnings.join(" ");
    $("in-warn").hidden = info.warnings.length === 0;
    $("name").disabled = false;
    $("name").value = info.name;
    $("fit").disabled = $("zoom100").disabled = false;
    $("result").hidden = true;
    const next = ROLES.find((r) => !S.boxes[r.id]);
    setActive((next || ROLES[0]).id);
    fit();
    boxesChanged(true);
    updateStatus();
    if (onReady) onReady();
  };
  img.onerror = () => message(`Cannot display ${info.filename || "the image"}.`);
  img.src = src;
}

function loadFile(file) {
  if (!file || S.session) return;
  message(`Loading ${file.name}…`);
  const reader = new FileReader();
  reader.onload = async () => {
    const bytes = new Uint8Array(reader.result);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    let data;
    try {
      data = await api("load", { image_b64: btoa(bin), filename: file.name });
    } catch (err) {
      message(`Cannot open ${file.name}: ${err.message}`);
      return;
    }
    const name = file.name.replace(/\.[^.]+$/, "");
    Store.set("label-image", { sha: data.source_sha256, png_b64: data.png_b64 });
    applyImage(`data:image/png;base64,${data.png_b64}`, { ...data, filename: file.name, name },
      () => message(`Loaded ${file.name}`));
  };
  reader.readAsArrayBuffer(file);
}

// ------------------------------------------------------------------ session (opened by another interface)
async function loadSession(sid) {
  let view;
  try {
    const res = await fetch(`api/sessions/${encodeURIComponent(sid)}`);
    view = await res.json();
    if (!view.ok) throw new Error(view.error);
  } catch (err) {
    $("empty").querySelector(".empty-title").textContent = "Session not found";
    $("empty").lastElementChild.textContent = `${sid}: ${err.message}`;
    message(`Cannot open session ${sid}: ${err.message}`);
    return;
  }
  const st = view.session;
  S.session = { id: st.id, notifyOrigins: view.notify_origins, returnUrl: st.return_url };
  document.body.classList.add("session-mode");
  $("session-tag").textContent = `Session ${st.id} · ${st.name}`;
  $("session-tag").hidden = false;
  // Re-opened after an export: show the boxes that were exported
  const boxes = {};
  if (view.boxes) for (const b of view.boxes.boxes) boxes[b.label] = { x0: b.box_xyxy[0], y0: b.box_xyxy[1], x1: b.box_xyxy[2], y1: b.box_xyxy[3] };
  applyImage(`api/sessions/${st.id}/input`, { ...st, boxes }, () => {
    $("name").disabled = true;  // the interface named the session
    if (view.boxes) { showResult(view); S.exported = true; renderOut(); }
    message(`Session ${st.id} opened`);
  });
}

// Tell the interface that opened this page (new window or iframe) that the result is ready.
function notifyInterface(view) {
  const msg = {
    type: "feature-select:exported",
    session_id: view.session.id,
    status: view.session.status,
    result_url: new URL(`api/sessions/${view.session.id}`, location.href).href,
  };
  const targets = [window.opener, window.parent !== window ? window.parent : null].filter(Boolean);
  for (const t of targets) for (const origin of S.session.notifyOrigins) {
    try { t.postMessage(msg, origin); } catch { /* window closed or origin mismatch */ }
  }
  return targets.length > 0 && S.session.notifyOrigins.length > 0;
}

$("file").addEventListener("change", (e) => { loadFile(e.target.files[0]); e.target.value = ""; });
const stage = $("stage");
stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("dragover"); });
stage.addEventListener("dragleave", () => stage.classList.remove("dragover"));
stage.addEventListener("drop", (e) => {
  e.preventDefault();
  stage.classList.remove("dragover");
  loadFile(e.dataTransfer.files[0]);
});

$("fit").addEventListener("click", () => { fit(); updateStatus(); });
$("zoom100").addEventListener("click", () => {
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1);
  updateStatus();
});

// ------------------------------------------------------------------ 360° coverage
const ring = $("ring");
const rctx = ring.getContext("2d");
const RING = 180;  // css px

let covTimer = null;
function refreshCoverage() {
  clearTimeout(covTimer);
  if (!S.img || missingRoles().length) {
    S.cov = null;
    S.covSeq++;  // drop answers still on the way
    renderCoverage();
    return;
  }
  covTimer = setTimeout(async () => {
    const seq = ++S.covSeq;
    const boxes = {};
    for (const r of ROLES) { const b = S.boxes[r.id]; boxes[r.id] = [b.x0, b.y0, b.x1, b.y1]; }
    try {
      const data = await api("coverage", { width: S.W, height: S.H, boxes });
      if (seq !== S.covSeq) return;
      S.cov = data;
      if (S.covFailed) { S.covFailed = false; message(""); }
    } catch (err) {
      if (seq !== S.covSeq) return;
      S.cov = null;
      S.covFailed = true;
      message(`Coverage check failed: ${err.message}`);
    }
    renderCoverage();
    renderOut();
  }, 60);
}

function renderCoverage() {
  const c = S.cov;
  $("cov-pct").textContent = c ? `${c.coverage_pct} %` : "–";
  const dead = $("cov-dead");
  if (!c) {
    dead.textContent = S.img ? "Draw all three boxes." : "No image loaded.";
    dead.className = "hint";
  } else if (c.dead_zones.length) {
    dead.textContent = `Dead zones: ${zonesText(c.dead_zones)}`;
    dead.className = "hint error";
  } else {
    dead.textContent = "No dead zones.";
    dead.className = "hint ok";
  }
  renderFacingText();
  drawRing();
}

function renderFacingText() {
  const el = $("cov-at"), c = S.cov;
  if (!c) { el.textContent = ""; return; }
  const [feature, method] = c.samples[S.facing];
  if (feature) {
    el.textContent = `At ${S.facing}°: measured from ${feature} (${method === "centroid" ? "centroid" : "edge only"}).`;
    el.className = "hint";
  } else {
    el.textContent = `At ${S.facing}°: no feature usable, no angle.`;
    el.className = "hint error";
  }
}

function drawRing() {
  const dpr = window.devicePixelRatio || 1;
  if (ring.width !== RING * dpr) { ring.width = ring.height = RING * dpr; }
  rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  rctx.clearRect(0, 0, RING, RING);
  const cx = RING / 2, cy = RING / 2, ro = 68, ri = 48;
  const ang = (deg) => ((deg - 90) * Math.PI) / 180;  // 0 deg at the top, clockwise
  for (let d = 0; d < 360; d++) {
    const s = S.cov ? S.cov.samples[d] : null;
    rctx.fillStyle = !s ? COV_COLORS.empty : !s[0] ? COV_COLORS.none : COV_COLORS[s[1]];
    rctx.beginPath();
    rctx.arc(cx, cy, ro, ang(d - 0.5), ang(d + 0.6));
    rctx.arc(cx, cy, ri, ang(d + 0.6), ang(d - 0.5), true);
    rctx.fill();
  }
  rctx.fillStyle = "#a3a3b8";
  rctx.font = "11px Consolas, monospace";
  rctx.textAlign = "center";
  rctx.textBaseline = "middle";
  [[0, cx, 10], [90, RING - 10, cy], [180, cx, RING - 10], [270, 11, cy]].forEach(([t, x, y]) => rctx.fillText(t, x, y));
  if (!S.img) return;
  // Pointer = current facing angle
  const a = ang(S.facing);
  rctx.strokeStyle = "#f5f5f7";
  rctx.lineWidth = 3;
  rctx.beginPath();
  rctx.moveTo(cx + Math.cos(a) * (ri - 6), cy + Math.sin(a) * (ri - 6));
  rctx.lineTo(cx + Math.cos(a) * (ro + 4), cy + Math.sin(a) * (ro + 4));
  rctx.stroke();
  rctx.fillStyle = "#f5f5f7";
  rctx.font = "bold 20px Consolas, monospace";
  rctx.fillText(`${S.facing}°`, cx, cy);
}

function setFacing(deg) {
  S.facing = ((Math.round(deg) % 360) + 360) % 360;
  persistLabel();
  $("facing").value = S.facing;
  $("facing-num").value = S.facing;
  renderFacingText();
  drawRing();
  draw();
}

function showView(on) {
  S.showView = on;
  persistLabel();
  $("show-view").checked = on;
  draw();
}

$("facing").addEventListener("input", (e) => { setFacing(Number(e.target.value)); if (!S.showView) showView(true); });
$("facing-num").addEventListener("change", (e) => {
  setFacing(Number(e.target.value) || 0);
  if (!S.showView) showView(true);
});
$("show-view").addEventListener("change", (e) => showView(e.target.checked));
ring.addEventListener("click", (e) => {
  if (!S.img) return;
  const r = ring.getBoundingClientRect();
  const dx = e.clientX - r.left - RING / 2, dy = e.clientY - r.top - RING / 2;
  setFacing((Math.atan2(dy, dx) * 180) / Math.PI + 90);
  if (!S.showView) showView(true);
});

// ------------------------------------------------------------------ export
$("export").addEventListener("click", async () => {
  if (S.exporting) return;
  // Remember what is being exported: edits or another image while waiting must not be marked "Exported"
  const img = S.img, rev = S.rev;
  const boxes = {};
  for (const r of ROLES) { const b = S.boxes[r.id]; boxes[r.id] = [b.x0, b.y0, b.x1, b.y1]; }
  S.exporting = true;
  S.exportError = null;
  $("export").disabled = true;
  renderOut();
  try {
    const data = S.session
      ? await api(`sessions/${S.session.id}/export`, { boxes })
      : await api("export", { name: $("name").value.trim(), filename: S.fileName, source_sha256: S.sourceSha,
          width: S.W, height: S.H, image_b64: S.b64, boxes });
    message(`Exported to ${data.out_dir || data.result_dir}`);
    if (S.img === img) {
      showResult(data);
      S.exported = S.rev === rev;
      S.stale = !S.exported;
      if (S.session) showHandoff(notifyInterface(data));
    }
  } catch (err) {
    if (S.img === img) S.exportError = err.message;
  } finally {
    S.exporting = false;
    $("export").disabled = !S.img || missingRoles().length > 0;
    renderOut();
    persistLabel();
  }
});

function showHandoff(notified) {
  const el = $("handoff");
  el.hidden = false;
  $("handoff-msg").textContent = notified
    ? "The interface has been notified. You can go back to it."
    : "Result saved for the interface.";
  $("handoff-return").hidden = !S.session.returnUrl;
  if (S.session.returnUrl) {
    const u = new URL(S.session.returnUrl);
    u.searchParams.set("feature_select_session", S.session.id);
    $("handoff-return").href = u.href;
  }
  $("handoff-close").hidden = !window.opener;
}

function showResult(data) {
  S.result = data;
  $("result").hidden = false;
  $("out-dir").textContent = data.out_dir || data.result_dir;
  $("out-table").innerHTML = data.boxes.boxes.map((b) => `
    <tr><td><span class="swatch" style="background:${rgbCss(roleOf(b.label).show)}"></span>${b.label}</td>
    <td>${b.center_px}</td><td>${b.width_px}</td><td>${b.center_angle.toFixed(2)}</td><td>${b.width_deg.toFixed(2)}</td></tr>`).join("");
}

$("handoff-close").addEventListener("click", () => window.close());

// ------------------------------------------------------------------ keep the draft (switch to Frames and back)
// Only in standalone use: a session (opened by the team interface) already lives on the server.
const persistLabel = debounced(() => {
  if (S.session || !S.img) return undefined;
  return Store.set("label-state", {
    width: S.W, height: S.H, filename: S.fileName, name: $("name").value, source_sha256: S.sourceSha,
    warnings: S.warnings || [], boxes: S.boxes, facing: S.facing, showView: S.showView,
    exported: S.exported, stale: S.stale, result: S.result || null,
  });
}, 300);
$("name").addEventListener("input", persistLabel);
keepWorkOnModeSwitch(persistLabel);

async function restoreLabel() {
  const st = await Store.get("label-state"), im = await Store.get("label-image");
  if (!st || !im || im.sha !== st.source_sha256 || S.img) return;
  applyImage(`data:image/png;base64,${im.png_b64}`, { ...st, png_b64: im.png_b64 }, () => {
    setFacing(st.facing || 0);
    showView(!!st.showView);
    if (st.result) showResult(st.result);
    S.exported = !!st.exported;
    S.stale = !!st.stale;
    renderOut();
    message(`Restored ${st.filename} from your last visit.`);
  });
}

// Clear: start again with no label. Exported results on the server are kept.
async function clearLabel() {
  if (!S.img) return;
  if (Object.keys(S.boxes).length && !S.exported
      && !confirm("Clear this label and its boxes? Exported results on the server are kept.")) return;
  S.loadSeq++;  // ignore a load still in progress
  Object.assign(S, { img: null, W: 0, H: 0, fileName: "", b64: "", sourceSha: "", boxes: {}, exported: false,
    stale: false, exportError: null, cov: null, result: null, warnings: [] });
  $("empty").hidden = false;
  $("in-file").textContent = $("in-size").textContent = $("in-scale").textContent = "–";
  $("in-warn").hidden = true;
  $("name").value = "";
  $("name").disabled = true;
  $("result").hidden = true;
  for (const id of ["facing", "facing-num", "show-view", "fit", "zoom100"]) $(id).disabled = true;
  showView(false);
  setFacing(0);
  setActive(ROLES[0].id);
  boxesChanged(true);
  updateStatus();
  await Promise.all([Store.del("label-state"), Store.del("label-image")]);
  message("Cleared. Open a label to start again.");
}
$("clear").addEventListener("click", clearLabel);

// ------------------------------------------------------------------ start
buildRoles();
boxesChanged(true);
drawRing();
const sessionId = new URLSearchParams(location.search).get("session");
if (sessionId) loadSession(sessionId);
else restoreLabel();
new ResizeObserver(() => { resizeCanvas(); draw(); }).observe(canvas);
resizeCanvas();
