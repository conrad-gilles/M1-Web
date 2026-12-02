# Fabrique les fichiers de test (FFmpeg) : aucun FFmpeg n'est nécessaire sur la machine.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /media
COPY manifest.mjs generate.mjs ./
ENTRYPOINT ["node", "generate.mjs"]
