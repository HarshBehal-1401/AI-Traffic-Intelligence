"""Measure whether the ambulance model is trustworthy BEFORE letting it influence signals.

1) Dataset metrics (precision / recall / mAP) on a held-out validation split:
     python evaluate_ambulance.py --weights runs/ambulance/ambulance_yolov8n/weights/best.pt --data datasets/ambulance/data.yaml

2) Field-style check on whole videos with the SAME multi-frame confirmation the service uses.
   Give it footage that contains ambulances (--positive) and, just as important, footage that does not
   (--negative: ordinary vans, buses, white trucks, night traffic). It reports confirmed events per video.
     python evaluate_ambulance.py --weights best.pt --positive amb1.mp4 amb2.mp4 --negative city_day.mp4 city_night.mp4

Rule of thumb for enabling EMERGENCY_VISION_MODE=auto: zero confirmed events on hours of negative footage
AND confirmed events on (nearly) every positive clip. Until then keep EMERGENCY_VISION_MODE=confirm.
"""
import argparse
import sys
from pathlib import Path


def dataset_metrics(model, data, imgsz, device):
    m = model.val(data=data, imgsz=imgsz, device=device or None, plots=False, verbose=False)
    p, r, map50, map5095 = (float(x) for x in (m.box.mp, m.box.mr, m.box.map50, m.box.map))
    print(f"\nDataset validation  precision={p:.3f}  recall={r:.3f}  mAP50={map50:.3f}  mAP50-95={map5095:.3f}")
    if p < 0.9:
        print("  ! Precision < 0.90: expect false alarms. Add negative examples (white vans, buses, trucks).")
    if r < 0.85:
        print("  ! Recall < 0.85: ambulances will be missed. Add more views, distances and lighting.")


def count_events(model, video, conf, hits_needed, clear_misses, every, names):
    import cv2
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        print(f"  cannot open {video}")
        return None
    hits = misses = frame_no = events = 0
    active = False
    seconds = 0.0
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        frame_no += 1
        if frame_no % every:
            continue
        seconds = frame_no / fps
        found = False
        for r in model.predict(frame, conf=conf, verbose=False):
            for b in r.boxes:
                if str(model.names[int(b.cls[0])]).lower().replace("_", " ") in names:
                    found = True
        if found:
            hits += 1
            misses = 0
        else:
            misses += 1
            if misses >= clear_misses:
                hits = 0
                active = False
        if hits >= hits_needed and not active:
            active = True
            events += 1
    cap.release()
    return events, seconds


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--weights", required=True)
    ap.add_argument("--data", help="dataset YAML for validation metrics")
    ap.add_argument("--positive", nargs="*", default=[], help="videos that DO contain ambulances")
    ap.add_argument("--negative", nargs="*", default=[], help="videos that do NOT contain ambulances")
    ap.add_argument("--conf", type=float, default=0.45)
    ap.add_argument("--hits", type=int, default=3)
    ap.add_argument("--clear-misses", type=int, default=8)
    ap.add_argument("--every", type=int, default=5, help="analyse every Nth frame")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--device", default="")
    ap.add_argument("--names", default="ambulance,emergency vehicle")
    a = ap.parse_args()

    if not Path(a.weights).is_file():
        sys.exit(f"Weights not found: {a.weights}")
    from ultralytics import YOLO
    model = YOLO(a.weights)
    names = {x.strip().lower() for x in a.names.split(",")}
    if a.data:
        dataset_metrics(model, a.data, a.imgsz, a.device)

    false_alarms = missed = 0
    for label, vids in (("POSITIVE", a.positive), ("NEGATIVE", a.negative)):
        for v in vids:
            res = count_events(model, v, a.conf, a.hits, a.clear_misses, a.every, names)
            if res is None:
                continue
            events, secs = res
            print(f"{label:8s} {Path(v).name:30s} {events} confirmed event(s) in {secs / 60:.1f} min")
            if label == "NEGATIVE":
                false_alarms += events
            elif events == 0:
                missed += 1
    if a.positive or a.negative:
        print(f"\nSummary: {false_alarms} false alarm(s) on negative footage; {missed}/{len(a.positive)} positive clip(s) missed.")
        print("SAFE TO TRY auto mode only if both numbers are 0 on a large, varied test set." if not (false_alarms or missed)
              else "NOT ready for auto mode. Keep EMERGENCY_VISION_MODE=confirm and improve the dataset.")


if __name__ == "__main__":
    main()
