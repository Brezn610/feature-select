"use strict";

// Frame mode: boxes on camera frames for the training masks. Several boxes per role.
// Colours are fixed (see featsel/frames.py); can goes to mask2, features to mask.
// `rgb` = colour in the mask; `show` = colour on screen. Barcode and can are both blue in their
// masks, so barcode is shown purple here to tell them apart.
const ROLES = [
  { id: "target_center", name: "Target", key: "1", rgb: [255, 0, 0], show: [255, 0, 0], file: "mask", meta: "red → mask" },
  { id: "logo", name: "Logo", key: "2", rgb: [0, 255, 0], show: [0, 255, 0], file: "mask", meta: "green → mask" },
  { id: "barcode", name: "Barcode", key: "3", rgb: [0, 0, 255], show: [170, 60, 255], file: "mask",
    meta: "purple here · blue in mask" },
  { id: "can", name: "Can", key: "4", rgb: [0, 0, 255], show: [0, 0, 255], file: "mask2", meta: "blue → mask2" },
];
const HANDLE_PX = 7;
const MIN_BOX = 2;

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");

const F = {
  set: null, folder: "",       // frame set from the server
  idx: -1,                     // current frame
  img: null, W: 0, H: 0,
  boxes: [],                   // [{id, role, x0, y0, x1, y1}] of the current frame
  selected: null,              // id of the selected box
  active: "can",
  noCan: false,
  dirty: false,
  nextId: 1,
  loadSeq: 0,
  busy: false,
  view: { scale: 1, ox: 0, oy: 0 },
  drag: null, space: false, cursor: null,
  showTags: true,               // L hides the name tags to see what is under them
};

const roleOf = (id) => ROLES.find((r) => r.id === id);
const rgbCss = (rgb, a = 1) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const frame = () => (F.set && F.idx >= 0 ? F.set.frames[F.idx] : null);
const message = (t) => { $("st-msg").textContent = t; };

async function api(path, body) {
  const res = await fetch(`api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { throw new Error(`HTTP ${res.status}`); }
  if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ------------------------------------------------------------------ view
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function fit() {
  if (!F.img) return;
  const cw = canvas.clientWidth, ch = canvas.clientHeight, pad = 24;
  const scale = Math.min((cw - 2 * pad) / F.W, (ch - 2 * pad) / F.H);
  F.view = { scale, ox: (cw - F.W * scale) / 2, oy: (ch - F.H * scale) / 2 };
  draw();
  updateStatus();
}

function zoomAt(sx, sy, scale) {
  const v = F.view;
  scale = clamp(scale, 0.05, 32);
  const ix = (sx - v.ox) / v.scale, iy = (sy - v.oy) / v.scale;
  F.view = { scale, ox: sx - ix * scale, oy: sy - iy * scale };
  draw();
  updateStatus();
}

const toImg = (sx, sy) => ({ x: (sx - F.view.ox) / F.view.scale, y: (sy - F.view.oy) / F.view.scale });
const toScr = (ix, iy) => ({ x: F.view.ox + ix * F.view.scale, y: F.view.oy + iy * F.view.scale });

function updateStatus() {
  $("st-size").textContent = F.img ? `${F.W} × ${F.H}` : "–";
  $("st-zoom").textContent = F.img ? `${Math.round(F.view.scale * 100)} %` : "–";
}

// ------------------------------------------------------------------ drawing
function draw() {
  const cw = canvas.clientWidth, ch = canvas.clientHeight;
  ctx.clearRect(0, 0, cw, ch);
  if (!F.img) return;
  const v = F.view;
  ctx.imageSmoothingEnabled = v.scale < 2;
  ctx.drawImage(F.img, v.ox, v.oy, F.W * v.scale, F.H * v.scale);
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 1;
  ctx.strokeRect(v.ox - 0.5, v.oy - 0.5, F.W * v.scale + 1, F.H * v.scale + 1);

  // cans first (underneath), selected box last (on top)
  const order = [...F.boxes].sort((a, b) => (a.role === "can" ? 0 : 1) - (b.role === "can" ? 0 : 1)
    || (a.id === F.selected) - (b.id === F.selected));
  for (const b of order) drawBox(b);
  if (F.showTags) drawTags();
  const sel = F.boxes.find((b) => b.id === F.selected);
  if (sel) drawHandles(sel);  // handles on top of everything

  if (F.noCan) {
    ctx.fillStyle = "rgba(0,0,40,0.55)";
    ctx.fillRect(v.ox, v.oy, F.W * v.scale, F.H * v.scale);
    ctx.fillStyle = "#f5f5f7";
    ctx.font = "bold 18px Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("NO CAN · empty frame", v.ox + F.W * v.scale / 2, v.oy + F.H * v.scale / 2);
    ctx.textAlign = "left";
  }

  if (F.cursor && !F.noCan && (!F.drag || F.drag.type === "draw") && !F.space) {
    const p = toScr(F.cursor.x, F.cursor.y);
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, Math.round(p.y) + 0.5); ctx.lineTo(cw, Math.round(p.y) + 0.5);
    ctx.moveTo(Math.round(p.x) + 0.5, 0); ctx.lineTo(Math.round(p.x) + 0.5, ch);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawBox(b) {
  const role = roleOf(b.role), sel = b.id === F.selected, active = b.role === F.active;
  const a = toScr(b.x0, b.y0), c = toScr(b.x1, b.y1), w = c.x - a.x, h = c.y - a.y;
  if (b.role !== "can") {
    ctx.fillStyle = rgbCss(role.show, sel ? 0.2 : 0.1);
    ctx.fillRect(a.x, a.y, w, h);
  }
  const dash = b.role === "can" ? [10, 6] : [];
  ctx.setLineDash(dash);
  ctx.strokeStyle = "rgba(0,0,0,0.75)";
  ctx.lineWidth = sel ? 5 : 4;
  ctx.strokeRect(a.x, a.y, w, h);
  ctx.strokeStyle = rgbCss(role.show, active || sel ? 1 : 0.7);
  ctx.lineWidth = sel ? 3 : 2;
  ctx.strokeRect(a.x, a.y, w, h);
  ctx.setLineDash([]);
}

function drawHandles(b) {
  const role = roleOf(b.role);
  for (const [hx, hy] of handlePoints(b)) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(hx - 4, hy - 4, 8, 8);
    ctx.strokeStyle = rgbCss(role.show);
    ctx.lineWidth = 2;
    ctx.strokeRect(hx - 4, hy - 4, 8, 8);
  }
}

// Name tags go where they cover no other tag: features above their box, then below, then inside;
// cans below the can first (features usually sit near its top edge). The selected box is placed
// first, so its tag gets the best spot. Each spot may also slide right along the edge.
function drawTags() {
  const TAG_H = 18, ch = canvas.clientHeight;
  ctx.font = "12px Consolas, monospace";
  const placed = [];
  const hits = (r) => placed.some((q) => r.x < q.x + q.w && q.x < r.x + r.w && r.y < q.y + q.h && q.y < r.y + r.h);
  const order = [...F.boxes].sort((a, b) => (b.id === F.selected) - (a.id === F.selected));
  for (const b of order) {
    const role = roleOf(b.role);
    const text = `${role.name}  ${b.x1 - b.x0}×${b.y1 - b.y0}`;
    const w = ctx.measureText(text).width + 8;
    const a = toScr(b.x0, b.y0), c = toScr(b.x1, b.y1);
    const spots = b.role === "can"
      ? [c.y + 1, a.y - TAG_H - 1, c.y - TAG_H - 2, a.y + 2]
      : [a.y - TAG_H - 1, c.y + 1, a.y + 2, c.y - TAG_H - 2];
    let tag = null;
    for (const y of spots) {
      if (y < 0 || y + TAG_H > ch) continue;
      for (let dx = 0; dx <= Math.max(0, c.x - a.x - w) && !tag; dx += w + 4) {
        const r = { x: a.x + dx, y, w, h: TAG_H };
        if (!hits(r)) tag = r;
      }
      if (tag) break;
    }
    tag = tag || { x: a.x, y: Math.max(0, spots[0]), w, h: TAG_H };  // crowded: overlap rather than hide
    placed.push({ ...tag, role: b.role });
    ctx.fillStyle = rgbCss(role.show);
    ctx.fillRect(tag.x, tag.y, w, TAG_H);
    ctx.fillStyle = b.role === "logo" ? "#000" : "#fff";
    ctx.fillText(text, tag.x + 4, tag.y + 13);
  }
  F.tags = placed;  // where the tags ended up (screen px), for checks
}

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
function handlePoints(b) {
  const a = toScr(b.x0, b.y0), c = toScr(b.x1, b.y1), mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
  return [[a.x, a.y], [mx, a.y], [c.x, a.y], [c.x, my], [c.x, c.y], [mx, c.y], [a.x, c.y], [a.x, my]];
}
const CURSORS = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
  n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", move: "move" };

// What a mouse press at (sx, sy) would do: resize the selected box, move a box of the
// active role (the smallest one under the cursor), or draw a new box.
function hitTest(sx, sy) {
  const sel = F.boxes.find((b) => b.id === F.selected);
  if (sel) {
    const pts = handlePoints(sel);
    for (let i = 0; i < pts.length; i++) {
      if (Math.abs(sx - pts[i][0]) <= HANDLE_PX && Math.abs(sy - pts[i][1]) <= HANDLE_PX) {
        return { type: "resize", box: sel, handle: HANDLES[i] };
      }
    }
  }
  const p = toImg(sx, sy);
  const under = F.boxes.filter((b) => b.role === F.active && p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1)
    .sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0));
  return under.length ? { type: "move", box: under[0] } : { type: "draw" };
}

// ------------------------------------------------------------------ mouse
function eventPos(e) {
  const r = canvas.getBoundingClientRect();
  return { sx: e.clientX - r.left, sy: e.clientY - r.top };
}

canvas.addEventListener("mousedown", (e) => {
  if (!F.img) return;
  e.preventDefault();
  if (document.activeElement && document.activeElement.tagName === "INPUT") document.activeElement.blur();
  const { sx, sy } = eventPos(e);
  if (F.space || e.button === 1) {
    F.drag = { type: "pan", sx, sy, ox: F.view.ox, oy: F.view.oy };
    return;
  }
  if (e.button !== 0) return;
  const p = toImg(sx, sy);
  const hit = hitTest(sx, sy);
  if (hit.type === "resize") {
    F.drag = { type: "resize", id: hit.box.id, handle: hit.handle, start: { ...hit.box } };
  } else if (hit.type === "move") {
    F.selected = hit.box.id;
    F.drag = { type: "move", id: hit.box.id, p, start: { ...hit.box } };
  } else if (F.noCan) {
    message("This frame is marked 'no can'. Untick it to draw boxes.");
  } else {
    F.drag = { type: "draw", p: { x: clamp(p.x, 0, F.W), y: clamp(p.y, 0, F.H) }, box: null };
  }
  render();
});

window.addEventListener("mousemove", (e) => {
  if (!F.img) return;
  const { sx, sy } = eventPos(e);
  const p = toImg(sx, sy);
  const inside = p.x >= 0 && p.y >= 0 && p.x < F.W && p.y < F.H;
  F.cursor = inside ? p : null;
  $("st-cursor").textContent = inside ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : "–";
  const d = F.drag;
  if (!d) {
    if (e.target === canvas) {
      const hit = hitTest(sx, sy);
      canvas.style.cursor = F.space ? "grab" : (CURSORS[hit.handle || (hit.type === "move" ? "move" : "")] || "crosshair");
      draw();
    }
    return;
  }
  if (d.type === "pan") {
    F.view.ox = d.ox + sx - d.sx;
    F.view.oy = d.oy + sy - d.sy;
    draw();
    return;
  }
  if (d.type === "draw") {
    const q = { x: clamp(p.x, 0, F.W), y: clamp(p.y, 0, F.H) };
    d.box = { x0: Math.round(Math.min(d.p.x, q.x)), y0: Math.round(Math.min(d.p.y, q.y)),
      x1: Math.round(Math.max(d.p.x, q.x)), y1: Math.round(Math.max(d.p.y, q.y)) };
    if (!d.added && d.box.x1 - d.box.x0 >= MIN_BOX && d.box.y1 - d.box.y0 >= MIN_BOX) {
      d.added = { id: F.nextId++, role: F.active, ...d.box };
      F.boxes.push(d.added);
      F.selected = d.added.id;
    } else if (d.added) {
      Object.assign(d.added, d.box);
    }
  } else {
    const b = F.boxes.find((x) => x.id === d.id), s = d.start;
    if (d.type === "move") {
      const w = s.x1 - s.x0, h = s.y1 - s.y0;
      const x0 = clamp(s.x0 + Math.round(p.x - d.p.x), 0, F.W - w), y0 = clamp(s.y0 + Math.round(p.y - d.p.y), 0, F.H - h);
      Object.assign(b, { x0, y0, x1: x0 + w, y1: y0 + h });
    } else {
      const x = Math.round(clamp(p.x, 0, F.W)), y = Math.round(clamp(p.y, 0, F.H));
      const n = { ...s };
      if (d.handle.includes("w")) n.x0 = Math.min(x, s.x1 - MIN_BOX);
      if (d.handle.includes("e")) n.x1 = Math.max(x, s.x0 + MIN_BOX);
      if (d.handle.includes("n")) n.y0 = Math.min(y, s.y1 - MIN_BOX);
      if (d.handle.includes("s")) n.y1 = Math.max(y, s.y0 + MIN_BOX);
      Object.assign(b, { x0: n.x0, y0: n.y0, x1: n.x1, y1: n.y1 });
    }
  }
  F.dirty = true;
  render();
});

window.addEventListener("mouseup", () => {
  const d = F.drag;
  if (!d) return;
  F.drag = null;
  if (d.type === "draw" && !d.added) {
    F.selected = null;  // a plain click on empty space deselects
  }
  render();
});

canvas.addEventListener("wheel", (e) => {
  if (!F.img) return;
  e.preventDefault();
  const { sx, sy } = eventPos(e);
  zoomAt(sx, sy, F.view.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
}, { passive: false });

canvas.addEventListener("mouseleave", () => { F.cursor = null; $("st-cursor").textContent = "–"; draw(); });

// ------------------------------------------------------------------ keyboard
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.code === "Space") { F.space = true; canvas.style.cursor = "grab"; e.preventDefault(); return; }
  if (!F.img) return;
  const role = ROLES.find((r) => r.key === e.key);
  if (role) return setActive(role.id);
  if (e.key === "f" || e.key === "F") return fit();
  if (e.key === "l" || e.key === "L") { F.showTags = !F.showTags; draw(); return; }
  if (e.key === "PageUp") { e.preventDefault(); return go(F.idx - 1); }
  if (e.key === "PageDown") { e.preventDefault(); return go(F.idx + 1); }
  if (e.key === "Enter" && e.target.tagName !== "BUTTON") { e.preventDefault(); return save(true); }
  const b = F.boxes.find((x) => x.id === F.selected);
  if (!b) return;
  if (e.key === "Delete" || e.key === "Backspace") { removeBox(b.id); return; }
  const step = e.shiftKey ? 10 : 1;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (!d) return;
  e.preventDefault();
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  const x0 = clamp(b.x0 + d[0], 0, F.W - w), y0 = clamp(b.y0 + d[1], 0, F.H - h);
  Object.assign(b, { x0, y0, x1: x0 + w, y1: y0 + h });
  F.dirty = true;
  render();
});
window.addEventListener("keyup", (e) => {
  if (e.code === "Space") { F.space = false; canvas.style.cursor = "crosshair"; }
});

// ------------------------------------------------------------------ side panel
function buildRoles() {
  $("roles").innerHTML = ROLES.map((r) => `
    <button class="frame-role" data-role="${r.id}">
      <span class="swatch" style="background:${rgbCss(r.show)}"></span>
      <span class="role-name">${r.key} · ${r.name}</span>
      <span class="role-meta">${r.meta}</span>
    </button>`).join("");
  for (const el of document.querySelectorAll(".frame-role")) {
    el.addEventListener("click", () => setActive(el.dataset.role));
  }
}

function setActive(id) {
  F.active = id;
  const sel = F.boxes.find((b) => b.id === F.selected);
  if (sel && sel.role !== id) F.selected = null;
  render();
}

function removeBox(id) {
  F.boxes = F.boxes.filter((b) => b.id !== id);
  if (F.selected === id) F.selected = null;
  F.dirty = true;
  render();
}

function renderBoxRows() {
  const order = ["can", "target_center", "logo", "barcode"];  // same order as the saved json
  const rows = [...F.boxes].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.x0 - b.x0);
  $("box-rows").innerHTML = rows.map((b) => {
    const r = roleOf(b.role);
    return `<tr data-id="${b.id}" class="${b.id === F.selected ? "selected" : ""}">
      <td><span class="swatch" style="background:${rgbCss(r.show)}"></span>${r.name}</td>
      <td>${b.x0}</td><td>${b.y0}</td><td>${b.x1 - b.x0}</td><td>${b.y1 - b.y0}</td>
      <td><button class="btn ghost del" title="Delete box">✕</button></td></tr>`;
  }).join("") || `<tr><td colspan="6" class="muted">${F.noCan ? "Empty frame: no boxes." : "No boxes yet."}</td></tr>`;
  for (const tr of $("box-rows").querySelectorAll("tr[data-id]")) {
    const id = Number(tr.dataset.id);
    tr.addEventListener("click", (e) => {
      if (e.target.closest(".del")) return removeBox(id);
      const b = F.boxes.find((x) => x.id === id);
      F.active = b.role;
      F.selected = id;
      render();
    });
  }
}

function renderFrameList() {
  const fs = F.set ? F.set.frames : [];
  $("frame-list").innerHTML = fs.map((f, i) => `
    <li data-i="${i}" class="${i === F.idx ? "current" : ""}">
      <span class="dot ${f.status}" title="${f.status}"></span>
      <span class="stem">${f.stem}</span>
      <span class="muted num">${f.status === "todo" ? "" : f.status === "no_can" ? "no can" : `${f.boxes} boxes`}</span>
    </li>`).join("");
  for (const li of $("frame-list").querySelectorAll("li")) {
    li.addEventListener("click", () => go(Number(li.dataset.i)));
  }
  const done = fs.filter((f) => f.status !== "todo").length;
  $("set-done").textContent = F.set ? `${done} / ${fs.length} frames saved` : "–";
  $("set-folder").textContent = F.folder || "–";
}

function render() {
  persistFrames();
  draw();
  for (const el of document.querySelectorAll(".frame-role")) el.classList.toggle("active", el.dataset.role === F.active);
  renderBoxRows();
  renderFrameList();
  const has = !!frame();
  $("counter").textContent = has ? `${F.idx + 1} / ${F.set.frames.length}` : "–";
  $("prev").disabled = !has || F.idx <= 0;
  $("next").disabled = !has || F.idx >= F.set.frames.length - 1;
  $("save").disabled = $("save-next").disabled = !F.img || F.busy;
  $("no-can").disabled = !F.img;
  $("clear-boxes").disabled = !F.img || (!F.boxes.length && !F.noCan);
  $("new-set").disabled = !F.set || F.busy;
  $("no-can").checked = F.noCan;
  $("fit").disabled = $("zoom100").disabled = !F.img;
  if (has && !F.busy) {
    const f = frame();
    if (F.dirty) setSaveMsg("Unsaved changes on this frame.", "warn");
    else if (f.status === "todo") setSaveMsg("Not saved yet.");
    else setSaveMsg(`Saved (${f.status === "no_can" ? "no can" : `${f.boxes} boxes`}).`, "ok");
  }
}

function setSaveMsg(text, cls) {
  const el = $("save-msg");
  el.textContent = text;
  el.className = "hint" + (cls ? " " + cls : "");
}

// ------------------------------------------------------------------ frames
async function go(i, draft = null) {
  if (!F.set || i < 0 || i >= F.set.frames.length) return;
  if (F.dirty && i !== F.idx && !confirm("This frame has unsaved boxes. Discard them?")) return;
  const seq = ++F.loadSeq;
  const f = F.set.frames[i];
  let saved = null;
  try {
    saved = (await api(`framesets/${F.set.id}/frames/${f.stem}`)).boxes;
  } catch (err) {
    message(`Cannot open ${f.stem}: ${err.message}`);
    return;
  }
  const img = new Image();
  img.onload = () => {
    if (seq !== F.loadSeq) return;
    const first = !F.img;
    Object.assign(F, { idx: i, img, W: f.width, H: f.height, selected: null, dirty: false,
      noCan: !!saved && saved.status === "no_can" });
    F.boxes = (saved ? saved.boxes : []).map((b) => ({ id: F.nextId++, role: b.label,
      x0: b.box_xyxy[0], y0: b.box_xyxy[1], x1: b.box_xyxy[2], y1: b.box_xyxy[3] }));
    if (draft && draft.stem === f.stem) {  // unsaved work from before a page switch
      F.boxes = draft.boxes.map((b) => ({ ...b, id: F.nextId++ }));
      F.noCan = draft.noCan;
      F.dirty = true;
    }
    if (!F.boxes.length) F.active = "can";
    $("empty").hidden = true;
    if (first) fit(); else { draw(); updateStatus(); }
    render();
    message(`${f.stem} (${f.source_file})`);
  };
  img.onerror = () => message(`Cannot display ${f.stem}.`);
  img.src = `api/framesets/${F.set.id}/frames/${f.stem}/image`;
}

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.split(",", 2)[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function addFiles(files) {
  files = [...files].filter((f) => !f.name.endsWith(":Zone.Identifier"));
  if (!files.length || F.busy) return;
  F.busy = true;
  render();
  try {
    if (!F.set) {
      const res = await api("framesets", { name: $("set-name").value.trim() });
      F.set = res.frameset;
      F.folder = "";
      $("set-name").disabled = true;
    }
    for (let k = 0; k < files.length; k++) {
      setSaveMsg(`Uploading ${k + 1} / ${files.length}: ${files[k].name}…`);
      try {
        const res = await api(`framesets/${F.set.id}/frames`, { image_b64: await toBase64(files[k]), filename: files[k].name });
        F.set.frames.push(res.frame);
      } catch (err) {
        message(`Skipped ${files[k].name}: ${err.message}`);
      }
      renderFrameList();
    }
    const info = await api(`framesets/${F.set.id}`);
    F.set = info.frameset;
    F.folder = info.folder;
  } catch (err) {
    message(`Cannot open frames: ${err.message}`);
  } finally {
    F.busy = false;
  }
  if (F.idx < 0 && F.set && F.set.frames.length) await go(0);
  render();
}

async function save(andNext) {
  const f = frame();
  if (!f || F.busy) return;
  F.busy = true;
  setSaveMsg("Saving…");
  try {
    const res = await api(`framesets/${F.set.id}/frames/${f.stem}/save`, {
      no_can: F.noCan,
      boxes: F.boxes.map((b) => ({ label: b.role, box_xyxy: [b.x0, b.y0, b.x1, b.y1] })),
    });
    F.set = res.frameset;
    F.folder = res.folder;
    F.dirty = false;
    message(`Saved ${f.stem}`);
    F.busy = false;
    if (andNext) {
      const todo = F.set.frames.findIndex((x, i) => i > F.idx && x.status === "todo");
      if (todo >= 0) return go(todo);
      if (F.idx < F.set.frames.length - 1) return go(F.idx + 1);
      message("Last frame saved.");
    }
  } catch (err) {
    F.busy = false;
    render();
    setSaveMsg(`Not saved: ${err.message}`, "error");
    return;
  }
  render();
}

// ------------------------------------------------------------------ wiring
$("files").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
const stage = $("stage");
stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("dragover"); });
stage.addEventListener("dragleave", () => stage.classList.remove("dragover"));
stage.addEventListener("drop", (e) => {
  e.preventDefault();
  stage.classList.remove("dragover");
  addFiles(e.dataTransfer.files);
});
$("fit").addEventListener("click", fit);
$("zoom100").addEventListener("click", () => zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1));
$("prev").addEventListener("click", () => go(F.idx - 1));
$("next").addEventListener("click", () => go(F.idx + 1));
$("save").addEventListener("click", () => save(false));
$("save-next").addEventListener("click", () => save(true));
$("no-can").addEventListener("change", (e) => {
  if (e.target.checked && F.boxes.length && !confirm("Mark as empty frame and delete its boxes?")) {
    e.target.checked = false;
    return;
  }
  F.noCan = e.target.checked;
  if (F.noCan) { F.boxes = []; F.selected = null; }
  F.dirty = true;
  render();
});

// ------------------------------------------------------------------ keep the work (switch to Label and back)
// The saved frames are on the server; the browser only remembers which set and frame is open
// and the unsaved boxes of that frame.
const persistFrames = debounced(() => {
  if (!F.set) return undefined;
  const f = frame();
  return Store.set("frames", {
    setId: F.set.id, idx: F.idx, active: F.active,
    draft: F.dirty && f ? { stem: f.stem, noCan: F.noCan, boxes: F.boxes.map(({ id, ...b }) => b) } : null,
  });
}, 300);

async function restoreFrames() {
  const st = await Store.get("frames");
  if (!st || !st.setId || F.set) return;
  try {
    const info = await api(`framesets/${st.setId}`);
    F.set = info.frameset;
    F.folder = info.folder;
  } catch {
    Store.del("frames");  // the set is gone on the server
    return;
  }
  $("set-name").value = F.set.name;
  $("set-name").disabled = true;
  F.active = st.active || "can";
  render();
  if (F.set.frames.length) await go(Math.min(Math.max(st.idx, 0), F.set.frames.length - 1), st.draft);
  message(`Restored frame set ${F.set.name}${st.draft ? " (with unsaved boxes)" : ""}.`);
}

// New set: close this set and start an empty one. Saved frames stay on the server.
async function newSet() {
  if (!F.set) return;
  if (!confirm(F.dirty
    ? "This frame has unsaved boxes. Close the set anyway? Saved frames stay on the server."
    : "Close this frame set and start a new one? Saved frames stay on the server.")) return;
  F.loadSeq++;
  Object.assign(F, { set: null, folder: "", idx: -1, img: null, W: 0, H: 0, boxes: [], selected: null,
    noCan: false, dirty: false, active: "can" });
  $("set-name").disabled = false;
  $("empty").hidden = false;
  updateStatus();
  render();
  setSaveMsg("Open frames to start.");
  await Store.del("frames");
  message("New frame set: name it and open frames.");
}

// Clear boxes: remove all boxes of this frame (and the 'no can' mark); Save to keep it that way.
function clearBoxes() {
  if (!F.img || (!F.boxes.length && !F.noCan)) return;
  if (F.boxes.length > 1 && !confirm(`Remove all ${F.boxes.length} boxes of this frame?`)) return;
  F.boxes = [];
  F.selected = null;
  F.noCan = false;
  F.dirty = true;
  render();
}

$("new-set").addEventListener("click", newSet);
keepWorkOnModeSwitch(persistFrames);
$("clear-boxes").addEventListener("click", clearBoxes);

buildRoles();
render();
restoreFrames();
new ResizeObserver(() => { resizeCanvas(); draw(); }).observe(canvas);
resizeCanvas();
