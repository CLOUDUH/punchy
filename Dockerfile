FROM node:24-bookworm-slim

# Use Debian's native browser on both amd64 and arm64.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       ca-certificates chromium fonts-liberation fonts-noto-cjk fonts-noto-color-emoji tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /data

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY *.mjs THIRD_PARTY_NOTICES ./
COPY public/ ./public/

ENV NODE_ENV=production CHROME_PATH=/usr/bin/chromium
USER node
EXPOSE 8080
HEALTHCHECK --start-period=15s --interval=30s --timeout=5s --retries=3 \
    CMD ["node","-e","fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.mjs"]
