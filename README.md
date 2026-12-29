# Feature Select

**Set up a new product label for an AI camera system without writing code or editing images.**

Open the label, drag three boxes, click export. Feature Select is made for the people who run the line,
not for programmers: it prepares the files for the AI model and shows right away if the camera would have
blind spots. The camera system can then learn to tell which way a can is facing.

![Feature Select with the example label](example/screenshot.png)

## The problem

A camera can work out how far a can is turned by looking for known features on its label, such as a logo
or a barcode. Every new label means someone has to choose those features and paint exact masks by hand
in an image editor. We wanted an operator to do this without image editing or programming.

## What it does

- **Label page (`/`)**: drag three boxes (target, logo, barcode) on the flat 360° label. The export
  (`image.png`, `boxes.json`, `preview.png`) is ready to use as box prompts for a segmentation model such as SAM.
- **360° coverage check**: simulates every facing angle of the can and shows where no feature would be
  usable, before anything is trained. Green = whole feature visible, amber = only one edge, red = no angle.
- **Frames page (`/frames`)**: draw boxes on camera photos, one can box per can plus every visible feature,
  to prepare training masks.
- **API for other interfaces**: create a session, open the page, read the result. See [INTEGRATION.md](INTEGRATION.md).

It needs only Python, NumPy and OpenCV, and works offline.

## Try it

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python app.py                                       # open http://127.0.0.1:7860
python -m pytest -q tests
```

Open `example/label.png`. It is a made-up label drawn by `example/make_label.py`. The image width must be
exactly one full turn of the can.

## Limits

- The coverage check assumes an ideal cylinder and a camera that sees exactly half of the can. A real
  camera sees a little less, so the result is slightly optimistic. The can radius and edge tolerance in
  `featsel/coverage.py` are example values; set them for your own camera.
- The page has no login. Run it on a trusted network only.
- This version was checked with the automated tests and the example label only, not on a production line.

## Background

This module comes from a team project at an industrial AI hackathon in October 2026. The ideas were
developed together by the team; Senqi Cai built this module, with Claude Code as coding assistant.
This version contains no code, images or data from the organiser: the example label is made up, and
the camera values are examples.
