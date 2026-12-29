# Label Setup for Visual Inspection

**Teach an AI camera a new product label by dragging three boxes. No code, no image editing, and it warns
you before training if the camera would go blind.**

**[▶ Try it in your browser](https://brezn610.github.io/feature-select/)** (nothing to install, works on a phone)

![An operator boxes the label, sees a blind zone, picks a better feature and fixes it](example/demo.gif)

*What happens here: with the barcode right next to the logo, the camera has nothing to measure for 86° of the
turn (76.1 % coverage, red zone). The operator boxes the nutrition panel instead and coverage goes to 100 %.
That takes seconds here. Found only after training, it can mean labelling and training again.*

My part of our team's work on the Siemens AG challenge *Time Series Model for Visual Inspection*,
AI and Robotics Hackathon 2026.

## The problem

The camera has to tell which way a can is turned. It does that by finding known features on the label and
converting their position into an angle. The hard part is not the running system, it is **the next label**:

| | By hand | With this tool |
|---|---|---|
| Mark the features | paint pixel-exact masks, layer by layer, in an image editor | drag one box per feature |
| Get the angles | run a script on the exported masks | computed while you drag |
| Find out a feature choice is bad | not checked during setup | immediately, on the coverage ring |
| Who can do it | someone who knows image editing and scripting | designed for a line operator |

## The idea: people give intent, models give shape

```mermaid
flowchart LR
  A[Flat label image] --> B["Operator drags 3 boxes<br/><b>this tool</b>"]
  B --> C{360° coverage<br/>check}
  C -- blind zone --> B
  C -- ok --> D["SAM turns boxes<br/>into exact masks<br/>(teammate)"]
  D --> E[Training and<br/>angle measurement]
```

Knowing *which* print on a label matters needs a person. Tracing its outline does not. So the operator only
draws boxes, and the boxes become prompts for a segmentation model (SAM).

## How the blind-spot check works

For each of the 360 directions the can may face, the tool simulates what a camera would see:

1. A feature at surface angle *t* appears at `y = R · sin(t)`. Beyond ±90° it is on the back.
2. A feature cut off by the edge of the can must not be measured by its centre, because that would shift the
   angle. The tool falls back to the edge that is still visible, or skips the feature.
3. The first usable feature wins. If there is none, that direction is a **blind zone**.

One pixel of error costs `1 / (R · cos t)` radians, so measurements get unstable near the rim. So a
feature can be visible and still be a poor choice. Code: [`featsel/coverage.py`](featsel/coverage.py).

## Why not fully automatic?

The operator draws the boxes by design. I also tested whether a detector could take over: Grounding DINO, an
open-vocabulary model, had to find the same features on six camera frames (prompts written for that label,
IoU ≥ 0.5, score threshold 0.25):

| Feature | Found |
|---|---|
| Can | 7 of 8 |
| Barcode | 2 of 3 |
| Logo | 1 of 5 |
| Target mark | 0 of 3 |
| **Boxes proposed on an empty belt** | **23** |

Raising the threshold to 0.35 cuts the false boxes on the empty belt to 2, but then only 6 of all 19 features are
found instead of 10. The model is good at cans and poor at the small marks that define the angle. Six frames is a
small sample, not a benchmark. It still supports the choice: a person picks the features, and automatic proposals
stay a possible helper for later.

## What came out of it

- **Used by the team:** the core of this module was integrated into our shared code. The coverage check went in
  unchanged and is called by the team's orchestrator.
- **Two modes:** the flat label, and a Frames page for boxing cans and features on camera photos.
- **Easy to plug in:** another interface creates a session, opens the page and reads the result
  ([INTEGRATION.md](INTEGRATION.md)).
- **Runs offline:** only Python, NumPy and OpenCV, no cloud service.
- **Tested:** 42 automated tests in this repository. One checks that the online demo (`docs/`) gives the same numbers
  as the Python tool on 1,500 random cases.

## The team's platform around it

[![Start page of VIC, our team's demo platform](example/team-platform.png)](https://vic-web.whiteforest-04122911.swedencentral.azurecontainerapps.io/)

*VIC (Vision in Context), the demo platform our team showed at the end of the pitch.
[Open it](https://vic-web.whiteforest-04122911.swedencentral.azurecontainerapps.io/) (it may go offline some day).*

This tool covers one part of a longer path. In our pitch, a new can went through seven steps, and a person approved the
results along the way:

```mermaid
flowchart LR
  A[1 Scan label] --> B[<b>2 Select features</b>] --> C[3 Take photos] --> D[<b>4 Select features<br/>on photos</b>] --> E[5 Review] --> F[6 Train] --> G[7 Export]
```

The core of my module (angles, blind-spot check, export for SAM) runs in step 2, and our pitch showed my Frames page
for boxing the training photos (step 4). Teammates built the capture, automatic selection, masking and interface.

| Our team's pitch numbers | Before | With our workflow |
|---|---|---|
| Engineering time per new can | 3 h | 30 min (83 % less) |
| Masking the training photos | 200 min | 20 to 40 s |

These are the team's own figures from the pitch, for the whole workflow, not a controlled study of this tool.

## Try it

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python app.py                                       # open http://127.0.0.1:7860
```

Open `example/label_blind_spot.png` and repeat the demo above. The barcode slot accepts any solid printed block.
Tests: `pip install pytest && python -m pytest -q tests`

## What is not proven yet

- Our team tested it ourselves. **No line operator has tried it yet**, and I have not measured the time saved.
- The check assumes an ideal cylinder with exactly half of it visible. A real camera sees
  `180° − 2·arcsin(R/d)`, a little less, so the result is slightly optimistic.
- Can radius and edge tolerance are example values. Set them for your own camera.
- There is no login. Use it on a trusted network only.

## Credits

The ideas came from the whole team. I (Senqi Cai) built this module, with Claude Code as coding assistant.
This repository contains no code, images or data from Siemens: the labels are made up and the camera values are
examples. The tool calls itself *Feature Select* in its interface. This is not an official Siemens project.
