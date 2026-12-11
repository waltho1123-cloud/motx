# Container image for a build platform such as Coolify: the Vite + React single page app and the Node (Hono)
# server are built with Node, then a single Node process serves the API and the built SPA.
# Needs a Postgres database: DATABASE_URL (and APP_ORIGIN in production) must be set at run time.
# See docs/RUNBOOK_GO_LIVE.md for the full list of environment variables.
#
#   docker build -f deploy/coolify/Dockerfile -t motx .
#   docker run --rm -p 8080:80 -e DATABASE_URL=... -e APP_ORIGIN=http://localhost:8080 motx

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --include=dev: a build platform may set NODE_ENV=production, which would skip the dev dependencies
# (vite, typescript, tailwind, esbuild) that the build needs.
RUN npm ci --include=dev
COPY . .
# "npm run build" type-checks and builds the front end (dist/), then type-checks the server and bundles it
# into server/dist/server.cjs (hono and pg are bundled in, so the image needs no node_modules).
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/server/dist/server.cjs ./server.cjs
ENV NODE_ENV=production PORT=80
# Run as the unprivileged "node" user that ships with the image. Binding port 80 as non-root works because
# Docker sets net.ipv4.ip_unprivileged_port_start=0 inside containers (verified with docker run).
# The server listens on 0.0.0.0.
USER node
EXPOSE 80
# 127.0.0.1, not localhost: busybox wget in Alpine tries ::1 first for "localhost".
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
CMD ["node", "server.cjs"]
