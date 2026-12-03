FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend/python
COPY backend/python/requirements.txt .
# CPU-only PyTorch first: avoids downloading ~2 GB of unused CUDA libraries. (On a GPU host remove this line.)
RUN pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir -r requirements.txt
COPY backend/python ./
COPY traffic-system/public/traffic.mp4 /app/traffic-system/public/traffic.mp4
RUN mkdir -p /app/backend/python/data /app/backend/python/videos && useradd -m app && chown -R app /app
USER app
EXPOSE 8000
HEALTHCHECK --interval=20s --timeout=5s CMD python -c "import urllib.request as u;u.urlopen('http://127.0.0.1:8000/health',timeout=4)" || exit 1
CMD ["python", "main.py"]
