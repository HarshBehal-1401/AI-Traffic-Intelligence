"""Train a dedicated YOLO ambulance detector.

Dataset must be YOLO detection format with train/val images and labels.
Example: python train_ambulance.py --data datasets/ambulance/data.yaml
"""
import argparse
from pathlib import Path
from ultralytics import YOLO


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', required=True, help='Path to YOLO dataset data.yaml')
    parser.add_argument('--base', default='yolov8n.pt', help='Base YOLO weights')
    parser.add_argument('--epochs', type=int, default=100)
    parser.add_argument('--imgsz', type=int, default=640)
    parser.add_argument('--batch', type=int, default=8)
    parser.add_argument('--device', default='', help='cpu, mps, 0, etc.; empty lets Ultralytics choose')
    parser.add_argument('--project', default='runs/ambulance')
    parser.add_argument('--name', default='ambulance_yolov8n')
    args = parser.parse_args()

    data = Path(args.data).expanduser().resolve()
    if not data.is_file():
        raise SystemExit(f'Dataset YAML not found: {data}')
    model = YOLO(args.base)
    results = model.train(data=str(data), epochs=args.epochs, imgsz=args.imgsz,
                          batch=args.batch, device=args.device or None,
                          project=args.project, name=args.name, patience=20,
                          plots=True, save=True, workers=2)
    best = Path(results.save_dir) / 'weights' / 'best.pt'
    print(f'\nTraining finished. Best weights: {best.resolve()}')
    print('Next: python evaluate_ambulance.py --weights <best.pt> --data <data.yaml> (check precision/recall), then set AMBULANCE_MODEL_PATH in .env')


if __name__ == '__main__':
    main()
