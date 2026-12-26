FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
RUN apt-get update && apt-get install -y --no-install-recommends chromium ffmpeg fonts-liberation ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --chown=1000:1000 . /renderer/
ENV HOME=/tmp PRODUCER_HEADLESS_SHELL_PATH=/usr/bin/chromium PRODUCER_FORCE_SCREENSHOT=true
USER node
ENTRYPOINT ["sh","-ec","mkdir /tmp/input && tar -xf - -C /tmp/input && node /renderer/run.mjs >&2 && test -f /tmp/video.mp4 && test ! -L /tmp/video.mp4 && cat /tmp/video.mp4"]
