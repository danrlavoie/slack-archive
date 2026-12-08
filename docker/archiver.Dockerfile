# syntax=docker/dockerfile:1

# --- builder stage ---
FROM node:22-slim AS builder
RUN corepack enable
WORKDIR /build

# Copy workspace manifests first for cache-friendly install layer.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/types/package.json packages/types/
COPY archive/package.json archive/
COPY backend/package.json backend/
COPY frontend/package.json frontend/

RUN pnpm install --frozen-lockfile

# Now copy source — cached install layer above stays warm during iteration.
COPY packages/types packages/types
COPY archive archive

RUN pnpm --filter @slack-archive/types build \
 && pnpm --filter @slack-archive/archiver build

# --- runtime stage ---
FROM node:22-slim
RUN corepack enable
WORKDIR /app

# Copy workspace manifests + lockfile so pnpm can do a prod-only install.
COPY --from=builder /build/pnpm-workspace.yaml /build/pnpm-lock.yaml /build/package.json ./
COPY --from=builder /build/packages/types/package.json packages/types/package.json
COPY --from=builder /build/packages/types/dist packages/types/dist
COPY --from=builder /build/archive/package.json archive/package.json
COPY --from=builder /build/archive/dist archive/dist

# Backend and frontend manifests are needed so pnpm can resolve the workspace,
# but we only install archiver's prod deps via the --filter flag.
COPY --from=builder /build/backend/package.json backend/package.json
COPY --from=builder /build/frontend/package.json frontend/package.json

RUN pnpm install --frozen-lockfile --prod --filter @slack-archive/archiver...

# archive's config.ts uses process.cwd() as BASE_DIR. WORKDIR /app means
# OUT_DIR resolves to /app/slack-archive, which matches the bind mounts.
WORKDIR /app

# Pre-create the paths the archiver writes that are NOT bind mounts, so the
# unprivileged `node` user can write them once USER node drops root:
#   /app/logs          winston file transports (path.join(process.cwd(),'logs'))
#   /app/slack-archive OUT_DIR itself — .last-successful-run lives here, and the
#                      data/, backups/, config/ mounts do not cover the parent
# Without this the run dies at import time with
#   EACCES: permission denied, mkdir '/app/logs'
# chown is idempotent and harmless where a bind mount later overlays the path.
RUN mkdir -p /app/logs /app/slack-archive \
 && chown -R node:node /app/logs /app/slack-archive

# Don't run as root. NOTE for deploys: the bind-mounted appdata dirs
# (data/, backups/, config/) must be writable by uid 1000 (the `node`
# user) — on unRAID appdata owned by nobody:users (99:100), chown first:
#   chown -R 1000:100 /mnt/user/appdata/slack-archive
# Otherwise the daily archiver run fails with EACCES on every write.
USER node

ENTRYPOINT ["node", "archive/dist/cli.js"]
CMD []
