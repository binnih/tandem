# Both build stages run on the build machine itself (no emulation), so the
# arm64 image builds as fast as the amd64 one. Everything they produce is
# plain JavaScript, which is the same on every architecture.
FROM --platform=$BUILDPLATFORM node:22-alpine AS web
WORKDIR /build/web
COPY web/package*.json ./
RUN npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
WORKDIR /deps
COPY server/package*.json ./
# ssh2's optional native add-on is skipped: it would be built for the build machine's CPU, and the plain JavaScript path is enough.
RUN npm install --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

FROM node:22-alpine
LABEL org.opencontainers.image.title="Tandem" \
      org.opencontainers.image.description="One friendly web interface for Proxmox VE and TrueNAS" \
      org.opencontainers.image.source="https://github.com/serversathome/tandem" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
# Apprise sends the notifications (ntfy, Gotify, Discord, email and 100+ more). Alpine packages it.
RUN apk add --no-cache apprise && apprise --version | head -1
# The list of servers you add is kept here. Mount a volume on it.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
WORKDIR /app/server
COPY --from=deps /deps/node_modules ./node_modules
COPY server/ ./
COPY --from=web /build/web/dist /app/web/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node healthcheck.js
CMD ["node", "index.js"]
