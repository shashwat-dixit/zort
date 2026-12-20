# Zort hosted pilot image (zort-hosted-pilot-approach.md D2, D3). Built on an arm64 runner for the
# t4g host. The runtime image holds the bundled server and the built web app, nothing else.
FROM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@11.18.0 --activate
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/board/package.json packages/board/
RUN pnpm install --frozen-lockfile --filter @zort/web... --filter @zort/server...
COPY apps apps
COPY packages packages
# Public values: the Cognito issuer and the zort app client ID.
ARG VITE_OIDC_ISSUER
ARG VITE_OIDC_CLIENT_ID
ENV VITE_OIDC_ISSUER=$VITE_OIDC_ISSUER VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID
RUN pnpm --filter @zort/web build && pnpm --filter @zort/server build

FROM node:22-alpine
ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=200 \
    ZORT_HOST=0.0.0.0 ZORT_STATIC_DIR=/app/web ZORT_DB_PATH=/data/zort.sqlite
WORKDIR /app
COPY --from=build /src/apps/server/dist/ server/
COPY --from=build /src/apps/web/dist/ web/
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 1234
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:1234/api/health >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.mjs"]
