FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CW_CONFIG_DIR=/app/factory/config

RUN groupadd --gid 1000 appgroup \
    && useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser

WORKDIR /app
COPY factory /app/factory

RUN pip install --no-cache-dir /app/factory \
    && mkdir -p /work /publish \
    && chown -R appuser:appgroup /app /work /publish

USER 1000:1000

ENTRYPOINT ["crossed-wires", "select-publish"]
CMD ["--work-dir", "/work", "--publish-dir", "/publish"]
