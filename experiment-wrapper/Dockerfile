# Build from the repo root, not from experiment-wrapper/: settings.py serves the
# tone engine from ../docs. deploy/deploy.sh runs
#   podman build -f experiment-wrapper/Dockerfile \
#       --ignorefile experiment-wrapper/.containerignore .
FROM docker.io/library/debian:stable-slim

# uv must remain in the final image because Gunicorn and management commands
# run through it.
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
ENV UV_PYTHON=3.13

# nodejs: `manage.py import_phrases` reads docs/multi-syllable/phrases.js
# through node.
RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/experiment-wrapper

# Install Python dependencies (cached unless pyproject.toml or uv.lock change)
COPY experiment-wrapper/pyproject.toml experiment-wrapper/uv.lock ./
RUN uv sync --frozen --no-dev

# Copy the engine and the application code
COPY docs /app/docs
COPY experiment-wrapper /app/experiment-wrapper

EXPOSE 8000

ENTRYPOINT ["/app/experiment-wrapper/deploy/entrypoint.sh"]
