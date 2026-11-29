# Build from the repo root: docker build -f apps/web/Dockerfile .
FROM node:26-alpine AS build
RUN npm install -g pnpm@10.33.0
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @openrituals/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @openrituals/web... build

FROM nginxinc/nginx-unprivileged:alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
