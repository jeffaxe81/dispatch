# syntax=docker/dockerfile:1
# Candidate base; use a verified registry digest for release homologation.
ARG RECOVERY_MYSQL_BASE=mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea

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

FROM ${RECOVERY_MYSQL_BASE} AS recovery
USER root
RUN set -eux; rpm -e --test mysql-shell; rpm -e mysql-shell; \
    if rpm -q mysql-shell; then exit 1; fi; \
    rm -f /usr/local/bin/gosu; \
    if test -d /usr/lib/mysqlsh; then \
      find /usr/lib/mysqlsh -type f -name '*.pyc' -path '*/__pycache__/*' -exec sh -ec 'for f do if rpm -qf "$f" >/dev/null 2>&1; then exit 1; fi; rm -- "$f"; done' sh {} +; \
      find /usr/lib/mysqlsh -depth -type d -empty -delete; \
    fi; \
    test ! -e /usr/lib/mysqlsh; test ! -e /usr/local/bin/gosu; \
    if command -v mysqlsh; then exit 1; fi; \
    mysql --version; mysqldump --version
COPY --from=migration /usr/local/bin/node /usr/local/bin/node
WORKDIR /work
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=recovery-build /app/recovery-dist/cli.mjs ./cli.mjs
COPY --chmod=0644 package.json ./package.json
COPY drizzle ./drizzle
RUN chmod -R a+rX /work/drizzle && chmod 0644 /work/cli.mjs
ENV NODE_ENV=production HOME=/tmp TMPDIR=/tmp
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/node", "/work/cli.mjs"]
CMD ["--help"]

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --chmod=0644 package.json ./package.json
RUN chmod -R a+rX /app/dist
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:3000/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
USER node
CMD ["node", "dist/index.js"]
