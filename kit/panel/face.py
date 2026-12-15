"""python face.py <video> <seconds> [<seconds> ...]
Prints where the main face is, left to right (0..1), over those moments of the video;
prints nothing when no face is found. Used to frame vertical clips on the person.
ponytail: "main" = the biggest face in most frames, not whoever is talking; knowing
the talker needs lip or voice tracking.
"""
import statistics
import sys

import cv2


_DET = None


def centre(frames):
    global _DET
    if _DET is None:
        _DET = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    det = _DET
    xs = []
    for img in frames:
        grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        faces = det.detectMultiScale(grey, 1.1, 5, minSize=(grey.shape[0] // 10,) * 2)
        if len(faces):
            x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
            xs.append((x + w / 2) / grey.shape[1])
    # median_low: with two people it lands on one of them, never the gap between
    return statistics.median_low(xs) if xs else None


def frames(path, times):
    cap = cv2.VideoCapture(path)
    for t in times:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, img = cap.read()
        if ok:
            yield img


if __name__ == "__main__":
    if sys.argv[1] == "--selftest":
        import numpy
        assert centre([numpy.zeros((240, 320, 3), numpy.uint8)]) is None
        print("ok")
    else:
        x = centre(frames(sys.argv[1], [float(t) for t in sys.argv[2:]]))
        if x is not None:
            print(round(x, 3))
