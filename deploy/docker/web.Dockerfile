FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build

WORKDIR /workspace
ARG NEXT_PUBLIC_API_URL=same-origin
ARG NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION=false
ARG OPEN_TRIAGE_BUILD_SHA=local
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION=${NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION}
ENV OPEN_TRIAGE_BUILD_SHA=${OPEN_TRIAGE_BUILD_SHA}
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN npm ci
COPY apps/api apps/api
COPY apps/web apps/web
COPY tests/fixtures tests/fixtures
COPY tests/helpers tests/helpers
COPY defines defines
COPY packages/contracts packages/contracts
COPY packages/database/scripts/lib packages/database/scripts/lib
COPY packages/database/config/identifying-elements.json packages/database/config/identifying-elements.json
COPY deploy/docker/nginx.conf deploy/docker/nginx.conf
COPY deploy/docker/generate-nginx-config.mjs deploy/docker/generate-nginx-config.mjs
RUN npm run build -w @open-triage/contracts && npm run build -w @open-triage/api && npm run build -w @open-triage/web
RUN node deploy/docker/generate-nginx-config.mjs deploy/docker/nginx.conf apps/web/out /tmp/nginx.conf

FROM nginx/nginx-unprivileged:1.31.10-alpine@sha256:0b6e0a5899ea3f5f9cb08ffa346501ffce05bc2e7b88f45e1289386667eaaf97
USER root
RUN apk upgrade --no-cache
USER 101
ENV OPEN_TRIAGE_PUBLIC_SITE_HOST=public-site.invalid
COPY --from=build /tmp/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /workspace/apps/web/out /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
