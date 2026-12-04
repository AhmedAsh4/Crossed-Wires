FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models/whisper \
    CW_CONFIG_DIR=/app/factory/config

RUN groupadd --gid 1000 appgroup \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser \
    && pip install --no-cache-dir faster-whisper \
    && mkdir -p /models/whisper /work \
    && chown -R appuser:appgroup /models /work

# Cache Whisper tiny + base models BEFORE copying factory code
ARG SKIP_MODEL_DOWNLOAD=0
RUN if [ "$SKIP_MODEL_DOWNLOAD" != "1" ]; then \
      python -c "from faster_whisper import WhisperModel; WhisperModel('tiny', device='cpu', compute_type='int8'); WhisperModel('base', device='cpu', compute_type='int8')"; \
      chown -R appuser:appgroup /models/whisper; \
    fi

WORKDIR /app
COPY factory /app/factory

RUN pip install --no-cache-dir pyyaml \
    && pip install --no-cache-dir --no-deps /app/factory \
    && chown -R appuser:appgroup /app

USER 1000:1000

ENTRYPOINT ["crossed-wires", "stt"]
CMD ["--work-dir", "/work", "--mode", "real"]
