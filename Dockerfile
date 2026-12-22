# syntax=docker/dockerfile:1
# Production image for insytech.mx: every page is prerendered and served as a
# static file; only POST /api/lead/ and /api/consent/ run on demand. TLS ends at Traefik.
#
# Pinned by digest so the Node patch level is exact (24.24.0, latest 24.x on
# 2026-12-14). To bump: docker buildx imagetools inspect node:<version>-bookworm-slim
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The pnpm version comes from packageManager in package.json.
RUN corepack enable && corepack install

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
# GA4 measurement ID, inlined into the HTML at build time. It is public (it
# ships in every page), so a build arg is fine:
#   docker build --build-arg PUBLIC_GA_ID=G-XXXXXXXXXX .
# Empty means no analytics snippet at all.
ARG PUBLIC_GA_ID=""
ENV PUBLIC_GA_ID=${PUBLIC_GA_ID}
# Umami (stats.insytech.mx): website ID del sitio, también público. Vacío
# significa que no se carga el tracker.
#   docker build --build-arg PUBLIC_UMAMI_WEBSITE_ID=<uuid> .
ARG PUBLIC_UMAMI_WEBSITE_ID=""
ENV PUBLIC_UMAMI_WEBSITE_ID=${PUBLIC_UMAMI_WEBSITE_ID}
RUN pnpm run build

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4321
WORKDIR /app
# Root-owned and world-readable: the node user can run the app, not rewrite it.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server/ ./server/
# CRM_LEAD_URL and CRM_LEAD_KEY are runtime env (set in Dokploy), never build
# args, so the key never lands in an image layer.
USER node
EXPOSE 4321
# A static file: cheap, and exercises the same server that serves the pages.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/robots.txt').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/server.mjs"]
