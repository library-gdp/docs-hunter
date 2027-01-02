FROM node:24.20.0-bookworm-slim AS base
WORKDIR /srv
RUN install -d -o node -g node -m 0750 /var/lib/documents
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" --no-audit --no-fund
COPY packages/renderer/package.json packages/renderer/
COPY apps/codex/package.json apps/codex/
COPY packages/auth/package.json packages/auth/
COPY packages/data/package.json packages/data/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY apps/mcp/package.json apps/mcp/

# pnpm installs the render skill's local viewer package. Mount the harness only
# during installation so it never becomes part of the app image.
FROM base AS build-web
RUN --mount=type=bind,source=apps/codex/agents,target=/srv/apps/codex/agents \
    --mount=type=cache,target=/pnpm pnpm --filter @hunter/web... install --frozen-lockfile --store-dir /pnpm
COPY packages/auth/src packages/auth/src
COPY packages/data/src packages/data/src
COPY apps/web apps/web
RUN pnpm --filter @hunter/web build && rm -rf apps/web/.next/cache

FROM base AS codex
ENV NODE_ENV=production
RUN --mount=type=bind,source=apps/codex/agents,target=/srv/apps/codex/agents \
    --mount=type=cache,target=/pnpm pnpm --filter @hunter/codex... install --prod --frozen-lockfile --store-dir /pnpm
COPY packages/renderer/src packages/renderer/src
COPY packages/data/src packages/data/src
COPY apps/codex/src apps/codex/src
# The slim base lacks a system trust store for the native Codex client.
RUN mkdir -p /etc/ssl/certs && node -p "require('node:tls').rootCertificates.join('\n')" > /etc/ssl/certs/ca-certificates.crt
WORKDIR /srv/apps/codex
RUN node src/native.mjs && codex --version && test -x src/codex-exec.sh
WORKDIR /srv/apps/codex/agents
COPY apps/codex/agents/ ./
USER node
CMD ["node", "--import", "tsx", "../src/main.ts"]

FROM base AS app
ENV NODE_ENV=production
RUN --mount=type=bind,source=apps/codex/agents,target=/srv/apps/codex/agents \
    --mount=type=cache,target=/pnpm pnpm --filter '!@hunter/codex' install --prod --frozen-lockfile --store-dir /pnpm
COPY packages packages
COPY apps/worker apps/worker
COPY apps/mcp apps/mcp
COPY apps/web/next.config.mjs apps/web/
COPY --from=build-web /srv/apps/web/.next apps/web/.next
COPY deploy/start.mjs deploy/gateway.mjs ./
EXPOSE 8870
CMD ["node", "start.mjs"]
