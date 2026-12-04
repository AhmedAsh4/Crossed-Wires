FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIPER_MODELS_DIR=/models/piper \
    CW_CONFIG_DIR=/app/factory/config

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 appgroup \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser \
    && pip install --no-cache-dir piper-tts \
    && mkdir -p /models/piper /work \
    && chown -R appuser:appgroup /models /work

# Bake Piper ONNX voices BEFORE copying factory code so Docker caches voice downloads
ARG SKIP_VOICE_DOWNLOAD=0
RUN if [ "$SKIP_VOICE_DOWNLOAD" != "1" ]; then \
      set -e; \
      BASE="https://huggingface.co/rhasspy/piper-voices/resolve/main"; \
      for pair in \
        "en/en_US/amy/medium/en_US-amy-medium" \
        "en/en_US/lessac/medium/en_US-lessac-medium" \
        "en/en_US/bryce/medium/en_US-bryce-medium" \
        "en/en_US/danny/low/en_US-danny-low" \
        "en/en_US/hfc_female/medium/en_US-hfc_female-medium" \
        "en/en_US/hfc_male/medium/en_US-hfc_male-medium" \
        "en/en_US/joe/medium/en_US-joe-medium" \
        "en/en_US/kathleen/low/en_US-kathleen-low" \
        "en/en_US/kristin/medium/en_US-kristin-medium" \
        "en/en_GB/alan/medium/en_GB-alan-medium" \
        "en/en_GB/alba/medium/en_GB-alba-medium" \
        "en/en_GB/cori/medium/en_GB-cori-medium"; do \
        name="${pair##*/}"; \
        curl -fsSL "${BASE}/${pair}.onnx" -o "/models/piper/${name}.onnx"; \
        curl -fsSL "${BASE}/${pair}.onnx.json" -o "/models/piper/${name}.onnx.json"; \
      done; \
      chown -R appuser:appgroup /models/piper; \
    fi

WORKDIR /app
COPY factory /app/factory

RUN pip install --no-cache-dir /app/factory \
    && chown -R appuser:appgroup /app

USER 1000:1000

ENTRYPOINT ["crossed-wires", "tts"]
CMD ["--work-dir", "/work", "--mode", "real"]
