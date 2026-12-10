# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS base
WORKDIR /app
ENV PNPM_HOME=/pnpm
ENV COREPACK_HOME=/opt/corepack
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM dependencies AS migration
COPY drizzle ./drizzle
COPY drizzle.config.ts tsconfig.json ./
RUN chmod 0644 package.json pnpm-lock.yaml pnpm-workspace.yaml drizzle.config.ts tsconfig.json && chmod -R a+rX drizzle && chown -R node:node /opt/corepack
USER node
CMD ["pnpm", "db:migrate"]

FROM dependencies AS build
COPY . .
RUN pnpm build

FROM base AS production-dependencies
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM dependencies AS recovery-build
COPY . .
RUN pnpm exec esbuild server/recovery/cli.ts --platform=node --packages=external --bundle --format=esm --outfile=/app/recovery-dist/cli.mjs

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --chmod=0644 package.json ./package.json
RUN chmod -R a+rX /app/dist
EXPOSE 3000
USER node
CMD ["node", "dist/index.js"]
