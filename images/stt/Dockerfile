FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models/whisper

RUN groupadd --gid 1000 appgroup \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser

WORKDIR /app
COPY factory /app/factory

RUN pip install --no-cache-dir /app/factory faster-whisper \
    && mkdir -p /models/whisper /work \
    && chown -R appuser:appgroup /app /models /work

ARG SKIP_MODEL_DOWNLOAD=0
RUN if [ "$SKIP_MODEL_DOWNLOAD" != "1" ]; then \
      python -c "from faster_whisper import WhisperModel; WhisperModel('tiny', device='cpu', compute_type='int8'); WhisperModel('base', device='cpu', compute_type='int8')"; \
      chown -R appuser:appgroup /models/whisper; \
    fi

USER 1000:1000

ENTRYPOINT ["crossed-wires", "stt"]
CMD ["--work-dir", "/work", "--mode", "real"]
