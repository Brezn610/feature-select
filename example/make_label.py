"""Draw example/label.png: a made-up drink label, 1600 px = one full turn of the can."""
from pathlib import Path

import cv2
import numpy as np

W, H = 1600, 900
AA = cv2.LINE_AA


def main():
    img = np.full((H, W, 3), (74, 48, 22), np.uint8)
    cv2.rectangle(img, (0, 0), (W, 26), (120, 200, 160), -1)
    cv2.rectangle(img, (0, H - 26), (W, H), (120, 200, 160), -1)

    # Barcode (80..260 x 120..470)
    cv2.rectangle(img, (80, 120), (259, 469), (255, 255, 255), -1)
    rng, y = np.random.default_rng(7), 134
    while y < 452:
        t = int(rng.integers(2, 8))
        cv2.rectangle(img, (92, y), (246, min(y + t, 456)), (20, 20, 20), -1)
        y += t + int(rng.integers(3, 8))

    # Logo: kiwi slice (560..1040 x 170..650)
    c = (800, 410)
    cv2.circle(img, c, 239, (40, 84, 120), -1, AA)
    cv2.circle(img, c, 222, (70, 190, 130), -1, AA)
    cv2.circle(img, c, 80, (190, 235, 225), -1, AA)
    for a in np.arange(0, 360, 15):
        d = np.array([np.cos(np.radians(a)), np.sin(np.radians(a))])
        p, q = (np.array(c) + d * 118).astype(int), (np.array(c) + d * 142).astype(int)
        cv2.line(img, tuple(map(int, p)), tuple(map(int, q)), (30, 40, 30), 9, AA)

    # Target mark (770..830 x 740..800)
    cv2.circle(img, (800, 770), 29, (60, 210, 250), -1, AA)
    cv2.circle(img, (800, 770), 20, (74, 48, 22), -1, AA)
    cv2.circle(img, (800, 770), 9, (60, 210, 250), -1, AA)

    cv2.putText(img, "KIVA", (1160, 380), cv2.FONT_HERSHEY_DUPLEX, 3.6, (255, 255, 255), 8, AA)
    cv2.putText(img, "sparkling kiwi  330 ml", (1165, 450), cv2.FONT_HERSHEY_SIMPLEX, 0.95, (190, 235, 225), 2, AA)
    cv2.putText(img, "made-up example label", (1165, 840), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (160, 160, 150), 1, AA)
    cv2.imwrite(str(Path(__file__).with_name("label.png")), img)


if __name__ == "__main__":
    main()
