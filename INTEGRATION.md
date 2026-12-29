# Using Feature Select from another interface

Feature Select runs as its own small web service. The calling interface does three things:
**hand over the label image, open the page, read the result.** No knowledge of its internals is needed.

```
calling interface                               Feature Select  (python app.py ...)
──────────────                               ──────────────
1. POST api/sessions {image_b64, name}  ──►  stores the image, returns session id + open_path
2. open <feature-select>/?session=<id>       operator drags 3 boxes, presses Export
   (new window or iframe)
3. ◄── window message "feature-select:exported" (to the page that opened it)
4. GET api/sessions/<id>                ──►  status + boxes.json content + file URLs
   GET api/sessions/<id>/files/image.png     -> input for SAM
```

A working example is `integration/demo_interface.html` (plain HTML + JS, ~100 lines).

## Start Feature Select for integration

```bash
python app.py --host 0.0.0.0 --port 7860 --out /data/feature_select \
  --public-url http://<server>:7860/ \
  --allow-origin http://<server>:8080
```

| Option | Meaning |
| --- | --- |
| `--out` | Where results go. Mount a persistent volume here (shared with the interface if it reads files directly). |
| `--public-url` | The address **the operator's browser** uses to reach Feature Select (can include a proxy path, e.g. `https://ops.example/featsel/`). Then every answer contains a ready `open_url`. |
| `--allow-origin` | The address of **the calling interface page** (scheme + host + port, no path). Allows its JavaScript to call the API and to receive the export message. Repeat for several, `*` = any (only on a closed network). |

Two addresses are easy to mix up in Docker: a backend inside the same compose network reaches the
service as `http://featsel:7860/` (service name), but the operator's browser needs the published or
proxied address (`--public-url`).

## API

All paths are relative to the service root (`<base>` = e.g. `http://featsel:7860/`). Answers are JSON
with `"ok": true`, or `"ok": false, "error": "<text for the operator>"` and HTTP 400/404/500.

### `POST <base>api/sessions`

```json
{"image_b64": "<base64 of the label file: PNG/BMP/JPG/TIFF>",
 "name": "cola_500ml", "filename": "cola_flat.png",
 "return_url": "http://<server>:8080/products/cola_500ml"}
```
`name`, `filename`, `return_url` are optional. With `return_url`, the page shows a
"Return to the interface" button after export, linking to `return_url?feature_select_session=<id>`
(use it when you open Feature Select in the same tab).

Answer (also the format of `GET api/sessions/<id>`):
```json
{
  "ok": true,
  "session": {"id": "3085bf42b1f9bb17", "status": "open", "name": "cola_500ml", "width": 1600, "height": 900,
              "warnings": [], "exports": 0, "created_at": "...", "exported_at": null, ...},
  "open_path": "?session=3085bf42b1f9bb17",
  "open_url": "http://<server>:7860/?session=3085bf42b1f9bb17",
  "result_dir": "/data/feature_select/sessions/3085bf42b1f9bb17/result",
  "files": null,
  "boxes": null
}
```
After export: `status` is `"exported"`, `files` maps `image.png`, `boxes.json`, `preview.png` to
`api/sessions/<id>/files/<name>`, and `boxes` holds the full `boxes.json` (see README.md).
The operator may export again; the result is replaced and `exports` counts up.

### `GET <base>api/sessions/<id>/files/<image.png|boxes.json|preview.png>`
The result files. 404 until the first export.

### Window message
When the operator exports, the page posts to `window.opener` (new window) and `window.parent` (iframe),
only to the origins given with `--allow-origin`:
```js
{type: "feature-select:exported", session_id: "3085bf42b1f9bb17", status: "exported",
 result_url: "http://<server>:7860/api/sessions/3085bf42b1f9bb17"}
```
Always check `event.origin` before trusting it. If you cannot receive messages (e.g. a Python UI),
poll `GET api/sessions/<id>` until `status` is `"exported"`.

## Browser example (JavaScript)

```js
// Inside the click handler: open the window first, browsers block window.open after an await
const win = window.open("about:blank", "feature-select");
const res = await fetch(FS + "api/sessions", {
  method: "POST", headers: {"Content-Type": "application/json"},
  body: JSON.stringify({image_b64, name: "cola_500ml"}),
});
const view = await res.json();
win.location = new URL(view.open_path, FS).href;

window.addEventListener("message", async (e) => {
  if (e.origin !== new URL(FS).origin || e.data?.type !== "feature-select:exported") return;
  const result = await (await fetch(e.data.result_url)).json();
  // result.boxes = boxes.json, result.files["image.png"] = path of image.png
});
```

## Backend example (Python, standard library only)

```python
import base64, json, time, urllib.request

FS = "http://featsel:7860/"          # address inside the Docker network

def call(method, path, body=None):
    req = urllib.request.Request(FS + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())

view = call("POST", "api/sessions", {
    "image_b64": base64.b64encode(open("cola_flat.png", "rb").read()).decode(),
    "name": "cola_500ml"})
print("give the operator:", view["open_url"])        # needs --public-url

while (view := call("GET", f"api/sessions/{view['session']['id']}"))["session"]["status"] != "exported":
    time.sleep(2)

boxes = view["boxes"]["boxes"]                        # [{label, color, box_xyxy, ...}, ...]
image_png = urllib.request.urlopen(FS + view["files"]["image.png"]).read()
```

With a shared volume you can also read the files directly from `result_dir`.

## Docker compose (sketch)

```yaml
services:
  featsel:
    image: <any image with Python 3.11 + numpy + opencv>   # no Dockerfile in this folder yet
    working_dir: /app/feature_select                          # where this folder is copied/mounted
    command: python app.py --host 0.0.0.0 --port 7860 --out /data/feature_select
             --public-url http://<server>:7860/ --allow-origin http://<server>:8080
    ports: ["7860:7860"]
    volumes: ["app-data:/data"]
    healthcheck: {test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:7860/healthz')"]}
  interface:
    ports: ["8080:8080"]
    volumes: ["app-data:/data"]    # optional: read results from /data/feature_select/sessions/<id>/result
volumes:
  app-data:
```

## Try it locally

```bash
python app.py --public-url http://127.0.0.1:7860/ --allow-origin http://127.0.0.1:8090
python -m http.server 8090 --directory integration     # second terminal
# open http://127.0.0.1:8090/demo_interface.html
```

## Notes

- Sessions are kept on disk and survive a restart; nothing deletes old sessions yet.
- No authentication: anyone who reaches the port can create sessions. Keep it on the internal network.
- Standalone use (operator opens the page and picks a file) still works and writes to
  `<out>/<name>_<timestamp>/`.
