"""Lightweight lighting / visibility estimate from a frame.

Heuristic only: it reports image-quality conditions (day/dusk/night, reduced visibility from
haze, fog, glare or a dirty lens). It does NOT detect rain. The signal controller uses
"poor" visibility to lengthen the all-red clearance, a conservative response.
"""
from __future__ import annotations

import cv2
import numpy as np


def estimate_scene(frame_bgr, night_below=55.0, dusk_below=95.0, low_contrast=28.0, low_sharp=400.0):
    """Thresholds were calibrated on the bundled 1080p sample (day: contrast ~55, sharpness ~2700;
    synthetic haze/blur: contrast ~14, sharpness ~150). Cameras differ - tune via SCENE_* env vars."""
    small = cv2.resize(frame_bgr, (320, 180), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    brightness = float(gray.mean())
    contrast = float(gray.std())
    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    lighting = "night" if brightness < night_below else "dusk" if brightness < dusk_below else "day"
    # Night frames are naturally low-contrast; judge haze mainly in daylight.
    hazy = contrast < low_contrast and lighting != "night"
    blurry = sharpness < low_sharp
    if hazy and blurry:
        visibility = "poor"
    elif hazy or blurry or lighting == "night":
        visibility = "reduced"
    else:
        visibility = "good"
    return {"lighting": lighting, "visibility": visibility, "brightness": round(brightness, 1),
            "contrast": round(contrast, 1), "sharpness": round(sharpness, 1)}


_ORDER = {"good": 0, "reduced": 1, "poor": 2}
_LIGHT = {"day": 0, "dusk": 1, "night": 2}


def combine(scenes):
    """Worst-case across approaches."""
    scenes = [s for s in scenes if s]
    if not scenes:
        return {"lighting": "day", "visibility": "good"}
    return {"visibility": max((s["visibility"] for s in scenes), key=_ORDER.get),
            "lighting": max((s["lighting"] for s in scenes), key=_LIGHT.get)}


def weather_label(scene):
    if scene["visibility"] == "poor":
        return "Low visibility"
    if scene["lighting"] == "night":
        return "Night"
    if scene["lighting"] == "dusk":
        return "Dusk"
    return "Clear" if scene["visibility"] == "good" else "Reduced visibility"
