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
COPY apps/mcp apps/mcp
COPY apps/web/next.config.mjs apps/web/
COPY --from=build-web /srv/apps/web/.next apps/web/.next
# The slim base lacks a system trust store for the native Codex client.
RUN mkdir -p /etc/ssl/certs && node -p "require('node:tls').rootCertificates.join('\n')" > /etc/ssl/certs/ca-certificates.crt
COPY deploy/start.mjs deploy/gateway.mjs ./
EXPOSE 8870
CMD ["node", "start.mjs"]
