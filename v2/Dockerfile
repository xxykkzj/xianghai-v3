# Local synthetic development only; the production image is tools/ops/deploy/Dockerfile.
FROM node:24.21.0-bookworm-slim AS development
ENV PNPM_HOME=/opt/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
RUN npm install --global pnpm@10.20.0
WORKDIR /workspace
RUN chown node:node /workspace
USER node
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile
EXPOSE 5173
CMD ["node", "tools/dev/container.mjs"]
