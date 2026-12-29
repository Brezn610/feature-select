"""Feature Select - operator page for drawing the three feature boxes.

Run:  python app.py [--host 127.0.0.1] [--port 7860] [--out outputs]
                    [--public-url URL] [--allow-origin ORIGIN ...]
then open http://127.0.0.1:7860. In a container use --host 0.0.0.0.

Label mode (page "/"): boxes on the flattened label.
* Standalone: the operator opens the page and picks a file. Output goes to
  <out>/<name>_<timestamp>/ (image.png, boxes.json, preview.png).
* From another interface (see INTEGRATION.md): it creates a session with the
  image, opens <page>?session=<id>, and reads the result of that session.
  Output goes to <out>/sessions/<id>/result/.

Frame mode (page "frames"): boxes on real camera frames for the training masks
(can + visible features, several per frame). Output: <out>/framesets/<id>/.

Images are decoded here, so the page shows exactly the pixels that are exported.
Standard library HTTP server only: no CDN, works offline. Page URLs are relative
and routes match on the end of the path, so it works under a proxy sub-path.
GET .../healthz answers "ok" for container health checks.
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import re
import signal
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from featsel import frames, sessions
from featsel.coverage import coverage_summary
from featsel.export import decode_image, encode_png, export, load_label, parse_boxes, sha256
from featsel.label_map import build_label_map

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
MAX_BODY = 64 * 1024 * 1024


class Config:
    def __init__(self, out_root: Path, public_url: str = "", allow_origins=()):
        self.out_root = Path(out_root)
        self.public_url = public_url.rstrip("/") + "/" if public_url else ""
        self.allow_origins = [o.rstrip("/") for o in allow_origins]


# ---------------------------------------------------------------- standalone page
def handle_load(cfg: Config, req: dict) -> dict:
    """Decode the operator's file; the page displays the PNG returned here."""
    data = base64.b64decode(req["image_b64"])
    rgb, warnings = load_label(data)
    return {
        "ok": True,
        "width": rgb.shape[1],
        "height": rgb.shape[0],
        "png_b64": base64.b64encode(encode_png(rgb)).decode(),
        "source_sha256": sha256(data),
        "warnings": warnings,
    }


def handle_export(cfg: Config, req: dict) -> dict:
    rgb = decode_image(base64.b64decode(req["image_b64"]))
    height, width = rgb.shape[:2]
    if [width, height] != [req.get("width"), req.get("height")]:
        raise ValueError(f"image size mismatch: browser {req.get('width')}x{req.get('height')}, "
                         f"file {width}x{height}")
    boxes = parse_boxes(req["boxes"], width, height)
    out = export(cfg.out_root, req.get("name") or "label", rgb, boxes, req.get("filename") or "",
                 req.get("source_sha256") or "")
    return {
        "ok": True,
        "out_dir": str(out),
        "files": ["image.png", "boxes.json", "preview.png"],
        "boxes": json.loads((out / "boxes.json").read_text(encoding="utf-8")),
    }


def handle_coverage(cfg: Config, req: dict) -> dict:
    """360-degree check for the current boxes; the page calls this after every box change."""
    width, height = int(req["width"]), int(req["height"])
    numbers = build_label_map(parse_boxes(req["boxes"], width, height), width)
    summary, samples = coverage_summary(numbers)
    return {"ok": True, **summary, "samples": [[s.feature, s.method] for s in samples]}


# ---------------------------------------------------------------- sessions (integration)
def session_view(cfg: Config, state: dict) -> dict:
    """What the interface and the page get for one session. Paths are relative to the service root."""
    sid = state["id"]
    open_path = f"?session={sid}"
    view = {
        "ok": True,
        "session": state,
        "open_path": open_path,
        "open_url": cfg.public_url + open_path if cfg.public_url else None,
        "result_dir": str(cfg.out_root / "sessions" / sid / "result"),
        "notify_origins": cfg.allow_origins,
        "files": None,
        "boxes": None,
    }
    if state["status"] == "exported":
        view["files"] = {n: f"api/sessions/{sid}/files/{n}" for n in ("image.png", "boxes.json", "preview.png")}
        view["boxes"] = json.loads(sessions.result_path(cfg.out_root, sid, "boxes.json").read_text(encoding="utf-8"))
    return view


def handle_session_create(cfg: Config, req: dict) -> dict:
    state = sessions.create(cfg.out_root, base64.b64decode(req["image_b64"]), req.get("name") or "",
                            req.get("filename") or "", req.get("return_url") or "")
    return session_view(cfg, state)


def handle_session_export(cfg: Config, req: dict, sid: str) -> dict:
    return session_view(cfg, sessions.export(cfg.out_root, sid, req["boxes"]))


# ---------------------------------------------------------------- frame mode
def handle_frameset_create(cfg: Config, req: dict) -> dict:
    return {"ok": True, "frameset": frames.create_set(cfg.out_root, req.get("name") or "")}


def handle_frame_add(cfg: Config, req: dict, set_id: str) -> dict:
    entry = frames.add_frame(cfg.out_root, set_id, base64.b64decode(req["image_b64"]), req.get("filename") or "")
    return {"ok": True, "frame": entry}


def handle_frame_save(cfg: Config, req: dict, set_id: str, stem: str) -> dict:
    payload = frames.save_frame(cfg.out_root, set_id, stem, req.get("boxes") or [], bool(req.get("no_can")))
    return {"ok": True, "boxes": payload, "frameset": frames.get_set(cfg.out_root, set_id),
            "folder": str(cfg.out_root / "framesets" / set_id)}


ID = r"([A-Za-z0-9_-]{1,80})"

POST_ROUTES = [
    (re.compile(r"^load$"), handle_load),
    (re.compile(r"^coverage$"), handle_coverage),
    (re.compile(r"^export$"), handle_export),
    (re.compile(r"^sessions$"), handle_session_create),
    (re.compile(r"^sessions/([0-9a-f]{16})/export$"), handle_session_export),
    (re.compile(r"^framesets$"), handle_frameset_create),
    (re.compile(rf"^framesets/{ID}/frames$"), handle_frame_add),
    (re.compile(rf"^framesets/{ID}/frames/{ID}/save$"), handle_frame_save),
]


# ---------------------------------------------------------------- HTTP
def make_handler(cfg: Config):
    class Handler(BaseHTTPRequestHandler):
        timeout = 30  # seconds; a client that stops sending must not hold a thread forever

        def _cors(self):
            origin = (self.headers.get("Origin") or "").rstrip("/")
            if "*" in cfg.allow_origins:
                self.send_header("Access-Control-Allow-Origin", "*")
            elif origin and origin in cfg.allow_origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")

        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self._cors()
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, obj: dict):
            self._send(code, json.dumps(obj).encode(), "application/json")

        def _file(self, path: Path):
            ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            self._send(200, path.read_bytes(), ctype)

        def do_OPTIONS(self):  # CORS preflight for JSON POSTs from another origin
            self.send_response(204)
            self._cors()
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            # Match on the end of the path, so a proxy prefix (/some/prefix/...) does not matter
            path = self.path.split("?", 1)[0]
            if path.endswith("/healthz"):
                return self._send(200, b"ok", "text/plain")
            if "/api/" in path:
                return self._api_get(path.rsplit("/api/", 1)[1])
            if path.endswith("/"):
                name = "index.html"
            elif path.endswith("/frames"):
                name = "frames.html"
            elif "/static/" in path:
                name = path.rsplit("/static/", 1)[1]
            else:
                return self._send(404, b"not found", "text/plain")
            file = (STATIC / name).resolve()
            if file.parent != STATIC or not file.is_file():
                return self._send(404, b"not found", "text/plain")
            self._file(file)

        def _api_get(self, route: str):
            try:
                if route.startswith("framesets/"):
                    return self._frames_get(route)
                m = re.match(r"^sessions/([0-9a-f]{16})(?:/(input|files/([A-Za-z0-9_.-]+)))?$", route)
                if not m:
                    return self._json(404, {"ok": False, "error": "not found"})
                sid, part, name = m.groups()
                if part is None:
                    return self._json(200, session_view(cfg, sessions.get(cfg.out_root, sid)))
                if part == "input":
                    return self._file(sessions.input_path(cfg.out_root, sid))
                return self._file(sessions.result_path(cfg.out_root, sid, name))
            except KeyError as e:
                self._json(404, {"ok": False, "error": e.args[0] if e.args else "not found"})
            except Exception as e:
                traceback.print_exc()
                self._json(500, {"ok": False, "error": f"server error: {type(e).__name__}: {e}"})

        def _frames_get(self, route: str):
            m = re.match(rf"^framesets/{ID}(?:/frames/{ID}(?:/(image|preview))?)?$", route)
            if not m:
                return self._json(404, {"ok": False, "error": "not found"})
            set_id, stem, part = m.groups()
            if stem is None:
                return self._json(200, {"ok": True, "frameset": frames.get_set(cfg.out_root, set_id),
                                        "folder": str(cfg.out_root / "framesets" / set_id)})
            if part == "image":
                return self._file(frames.frame_image(cfg.out_root, set_id, stem))
            if part == "preview":
                return self._file(frames.preview_path(cfg.out_root, set_id, stem))
            return self._json(200, {"ok": True, "boxes": frames.frame_boxes(cfg.out_root, set_id, stem)})

        def do_POST(self):
            path = self.path.split("?", 1)[0]
            route = path.rsplit("/api/", 1)[1] if "/api/" in path else ""
            match = next(((h, m) for rx, h in POST_ROUTES if (m := rx.match(route))), None)
            if match is None:
                return self._json(404, {"ok": False, "error": "not found"})
            handler, m = match
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json(411, {"ok": False, "error": "Content-Length required"})
            if not 0 <= length <= MAX_BODY:
                return self._json(413, {"ok": False, "error": "request too large (max 64 MB)"})
            try:
                req = json.loads(self.rfile.read(length))
                if not isinstance(req, dict):
                    raise ValueError("request must be a JSON object")
                self._json(200, handler(cfg, req, *m.groups()))
            except KeyError as e:  # unknown session, or a missing field in the request
                msg = e.args[0] if e.args else "missing field"
                code = 404 if str(msg).startswith(("unknown ", "not saved")) else 400
                self._json(code, {"ok": False, "error": msg if code == 404 else f"missing field: {msg}"})
            except (ValueError, TypeError, OverflowError) as e:
                self._json(400, {"ok": False, "error": str(e) or type(e).__name__})
            except Exception as e:  # anything else (disk full, read-only volume...) still gets an answer
                traceback.print_exc()
                self._json(500, {"ok": False, "error": f"server error: {type(e).__name__}: {e}"})

        def log_message(self, fmt, *args):
            if self.command == "POST" and re.search(r"/api/(export|sessions|framesets/.*/save)", self.path):
                super().log_message(fmt, *args)

    return Handler


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=7860)
    ap.add_argument("--out", type=Path, default=HERE / "outputs")
    ap.add_argument("--public-url", default="",
                    help="URL the operator's browser uses to reach this page, e.g. http://server:7860/ "
                         "(then session answers carry a ready-to-open open_url)")
    ap.add_argument("--allow-origin", action="append", default=[],
                    help="origin of the calling interface allowed to call the API from the browser and to "
                         "receive the export message, e.g. http://server:8080 (repeatable, '*' = any)")
    args = ap.parse_args()
    cfg = Config(args.out.resolve(), args.public_url, args.allow_origin)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(cfg))
    # docker stop sends SIGTERM; as PID 1 the default handler would ignore it
    signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
    print(f"Feature Select on http://{args.host}:{args.port}  (outputs: {cfg.out_root})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    server.server_close()
    sys.exit(0)


if __name__ == "__main__":
    main()
