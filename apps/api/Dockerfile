# Build from the repo root: docker build -f apps/api/Dockerfile .
FROM node:26-alpine AS build
RUN npm install -g pnpm@10.33.0
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @openrituals/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @openrituals/api... build \
 && pnpm deploy --legacy --filter @openrituals/api --prod /out

FROM node:26-alpine
ARG OPENRITUALS_VERSION=0.0.0-dev
ENV NODE_ENV=production PORT=3000 OPENRITUALS_VERSION=${OPENRITUALS_VERSION}
LABEL org.opencontainers.image.source="https://github.com/NotYuSheng/openrituals" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
COPY --from=build /out .
# Numeric so Kubernetes runAsNonRoot can verify it (1000 = node in node:alpine)
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
CMD ["node", "dist/index.js"]
