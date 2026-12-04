FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models/whisper \
    VOSK_MODEL_PATH=/models/vosk-model-small-en-us-0.15 \
    CW_CONFIG_DIR=/app/factory/config

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates unzip ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 appgroup \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser \
    && pip install --no-cache-dir faster-whisper vosk \
    && mkdir -p /models/whisper /work \
    && chown -R appuser:appgroup /models /work

ARG SKIP_MODEL_DOWNLOAD=0
RUN if [ "$SKIP_MODEL_DOWNLOAD" != "1" ]; then \
      python -c "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8')"; \
      curl -fsSL https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip -o /tmp/vosk.zip; \
      unzip -q /tmp/vosk.zip -d /models; \
      rm -f /tmp/vosk.zip; \
      chown -R appuser:appgroup /models; \
    fi

WORKDIR /app
COPY factory /app/factory

RUN pip install --no-cache-dir "/app/factory[gemini]" \
    && chown -R appuser:appgroup /app

USER 1000:1000

ENTRYPOINT ["crossed-wires", "solver"]
CMD ["--work-dir", "/work", "--mode", "real"]
