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
RUN pip install --no-cache-dir -r requirements.txt
ARG WITH_WHISPER=0
RUN if [ "$WITH_WHISPER" = "1" ]; then pip install --no-cache-dir -r requirements-whisper.txt; fi
COPY backend backend/
COPY --from=frontend /app/web-dist web-dist/
ENV PORT=8000 PYTHONUNBUFFERED=1 CUEPOINT_DATA_DIR=/app/data
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn backend.cuepoint.api:app --host 0.0.0.0 --port $PORT --proxy-headers"]

