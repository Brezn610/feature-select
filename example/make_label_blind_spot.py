"""Draw example/label_blind_spot.png: a made-up label whose logo and barcode sit side by side.

With target + logo + barcode, the back of the can has nothing to measure. Using the
nutrition panel instead of the barcode closes the gap. 1600 px = one full turn of the can.
"""
from pathlib import Path

import cv2
import numpy as np

W, H = 1600, 900
AA = cv2.LINE_AA
BG, LIGHT, WHITE, INK = (62, 40, 96), (190, 225, 250), (255, 255, 255), (30, 30, 30)
SIMPLEX, DUPLEX = cv2.FONT_HERSHEY_SIMPLEX, cv2.FONT_HERSHEY_DUPLEX


def main():
    img = np.full((H, W, 3), BG, np.uint8)
    for y in (0, H - 26):
        cv2.rectangle(img, (0, y), (W, y + 26), (120, 150, 240), -1)

    # Nutrition panel (60..300 x 200..600), on the back of the can
    cv2.rectangle(img, (60, 200), (299, 599), WHITE, -1)
    cv2.putText(img, "NUTRITION", (76, 244), DUPLEX, 1.1, INK, 2, AA)
    rows = (("Energy", "80 kJ"), ("Fat", "0 g"), ("Sugar", "4 g"), ("Protein", "0 g"), ("Salt", "0 g"))
    for i, (name, val) in enumerate(rows):
        y = 305 + i * 58
        cv2.line(img, (76, y - 34), (284, y - 34), INK, 2)
        cv2.putText(img, name, (76, y), SIMPLEX, 0.75, INK, 2, AA)
        cv2.putText(img, val, (208, y), SIMPLEX, 0.75, INK, 2, AA)

    # Logo: berry (700..900 x 300..500)
    cv2.circle(img, (800, 400), 99, (90, 70, 225), -1, AA)
    seeds = ((-45, -30), (0, -55), (45, -30), (-55, 20), (-18, 0), (22, 0), (55, 20), (-25, 50), (25, 50))
    for dx, dy in seeds:
        cv2.ellipse(img, (800 + dx, 400 + dy), (5, 10), 0, 0, 360, LIGHT, -1, AA)

    # Target mark (770..830 x 740..800)
    cv2.circle(img, (800, 770), 29, (120, 210, 250), -1, AA)
    cv2.circle(img, (800, 770), 20, BG, -1, AA)
    cv2.circle(img, (800, 770), 9, (120, 210, 250), -1, AA)

    # Barcode (960..1120 x 250..560), right next to the logo
    cv2.rectangle(img, (960, 250), (1119, 559), WHITE, -1)
    rng, y = np.random.default_rng(3), 264
    while y < 540:
        t = int(rng.integers(2, 8))
        cv2.rectangle(img, (972, y), (1106, min(y + t, 546)), (20, 20, 20), -1)
        y += t + int(rng.integers(3, 8))

    cv2.putText(img, "BERA", (650, 210), DUPLEX, 3.4, WHITE, 8, AA)
    cv2.putText(img, "sparkling berry  330 ml", (640, 640), SIMPLEX, 0.95, LIGHT, 2, AA)
    cv2.putText(img, "made-up example label", (1330, 840), SIMPLEX, 0.6, (170, 160, 180), 1, AA)
    cv2.imwrite(str(Path(__file__).with_name("label_blind_spot.png")), img)


if __name__ == "__main__":
    main()
