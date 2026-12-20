# New deployment image; existing development launch scripts are unchanged.
FROM node:24.21.0-bookworm-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile
COPY . .
ARG NODE_OPTIONS
RUN pnpm install --offline --frozen-lockfile && pnpm --filter @hms/api build && pnpm --filter @hms/web build
FROM postgres:17.5-bookworm AS runtime
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
ENV NODE_ENV=production
USER postgres
CMD ["node","apps/api/dist/production.js"]
FROM caddy:2.10.0-alpine AS edge
COPY --from=build /app/apps/web/dist /srv
COPY tools/ops/deploy/Caddyfile /etc/caddy/Caddyfile
