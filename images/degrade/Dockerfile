FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CW_CONFIG_DIR=/app/factory/config

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg sox libsox-fmt-all \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 appgroup \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser

WORKDIR /app
COPY factory /app/factory

RUN pip install --no-cache-dir /app/factory \
    && mkdir -p /work \
    && chown -R appuser:appgroup /app /work

USER 1000:1000

ENTRYPOINT ["crossed-wires", "degrade"]
CMD ["--work-dir", "/work", "--mode", "real"]
