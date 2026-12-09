# syntax=docker/dockerfile:1.7
# API and worker image (one image, two Render services). Build from the repo root:
#   docker build -f apps/api/Dockerfile --build-arg GIT_SHA=$(git rev-parse HEAD) -t adspherio-api .
# API:    default CMD
# Worker: node --enable-source-maps --import ./dist/instrument.js dist/worker.js
# Pre-deploy (migrations): node dist/migrate.js

ARG NODE_VERSION=24
ARG TURBO_VERSION=2.11.13

FROM node:${NODE_VERSION}-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1
# pnpm version comes from "packageManager" in package.json
RUN corepack enable
WORKDIR /app

# 1. Prune the monorepo to the API and the workspace packages it uses
FROM base AS pruner
ARG TURBO_VERSION
COPY . .
RUN npx --yes turbo@${TURBO_VERSION} prune @adspherio/api --docker

# 2–3. Install with the frozen lockfile (package.json files first, for layer caching), then build
FROM base AS builder
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts
COPY --from=pruner /app/out/full/ .
# turbo prune does not copy the shared TypeScript base config
COPY tsconfig.base.json ./
RUN pnpm turbo run build --filter=@adspherio/api

# Production dependencies only
FROM base AS prod-deps
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts --filter @adspherio/api

# 4. Final image
FROM node:${NODE_VERSION}-slim AS runner
ENV NODE_ENV=production
# ffmpeg/ffprobe for the video ad job (CRE-02). The worker runs from this same image.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
# Fonts and logo for invoice PDFs (read from the working directory at runtime)
COPY --from=builder /app/apps/api/assets ./apps/api/assets
WORKDIR /app/apps/api

# Git commit of this build = Sentry release (Render also sets RENDER_GIT_COMMIT at runtime)
ARG GIT_SHA=""
ENV GIT_SHA=${GIT_SHA}

# Files stay owned by root, so the app cannot change its own code
USER node
EXPOSE 4000
CMD ["node", "--enable-source-maps", "--import", "./dist/instrument.js", "dist/server.js"]
