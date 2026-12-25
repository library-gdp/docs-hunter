FROM node:24.20.0-bookworm-slim AS base
WORKDIR /srv
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" --no-audit --no-fund
COPY packages/auth/package.json packages/auth/
COPY packages/data/package.json packages/data/
COPY packages/worker/package.json packages/worker/
COPY apps/web/package.json apps/web/
COPY apps/mcp/package.json apps/mcp/

FROM base AS build-web
RUN --mount=type=cache,target=/pnpm pnpm --filter @hunter/web... install --frozen-lockfile --store-dir /pnpm
COPY packages/auth/src packages/auth/src
COPY packages/data/src packages/data/src
COPY apps/web apps/web
RUN pnpm --filter @hunter/web build && rm -rf apps/web/.next/cache

FROM base AS runtime
ENV NODE_ENV=production
RUN --mount=type=cache,target=/pnpm pnpm install --prod --frozen-lockfile --store-dir /pnpm
COPY packages packages
USER node

FROM runtime AS auth
WORKDIR /srv/packages/auth
CMD ["node", "--import", "tsx", "src/server.ts"]

FROM runtime AS mcp
COPY apps/mcp apps/mcp
WORKDIR /srv/apps/mcp
CMD ["node", "--import", "tsx", "src/server.ts"]

FROM runtime AS worker
# The slim base lacks a system trust store for the native Codex client.
USER root
RUN mkdir -p /etc/ssl/certs && node -p "require('node:tls').rootCertificates.join('\n')" > /etc/ssl/certs/ca-certificates.crt
USER node
WORKDIR /srv/packages/worker
CMD ["node", "--import", "tsx", "src/main.ts"]

FROM runtime AS web
WORKDIR /srv/apps/web
COPY apps/web/next.config.mjs .
COPY --from=build-web --chown=node:node /srv/apps/web/.next .next
CMD ["node", "node_modules/next/dist/bin/next", "start"]
