# syntax=docker/dockerfile:1
FROM python:3.12-slim AS caption-model
ADD --checksum=sha256:30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498 https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip /tmp/captions.zip
RUN python -m zipfile -e /tmp/captions.zip /models && cp /usr/share/common-licenses/Apache-2.0 /models/vosk-model-small-en-us-0.15/LICENSE

FROM node:24-bookworm-slim AS frontend
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY scripts/build.mjs scripts/
COPY frontend frontend/
RUN npm run build:web

FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt requirements-whisper.txt ./
RUN pip install --no-cache-dir -r requirements.txt vosk==0.3.45
ARG WITH_WHISPER=0
RUN if [ "$WITH_WHISPER" = "1" ]; then pip install --no-cache-dir -r requirements-whisper.txt; fi
COPY backend backend/
COPY --from=caption-model /models/vosk-model-small-en-us-0.15 /opt/cuepoint/english
ENV CUEPOINT_CAPTION_MODEL=/opt/cuepoint/english
RUN python -c "import os, vosk; vosk.KaldiRecognizer(vosk.Model(os.environ['CUEPOINT_CAPTION_MODEL']), 16000)"
COPY --from=frontend /app/web-dist web-dist/
ENV PORT=8000 PYTHONUNBUFFERED=1 CUEPOINT_DATA_DIR=/app/data
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.cuepoint.api:app --host 0.0.0.0 --port $PORT --proxy-headers"]

