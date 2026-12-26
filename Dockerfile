# Tenshi backend image.
#
# The image never contains a configuration: the one of the environment (tenshi-config.<environment>.json,
# selected by TENSHI_ENV; tenshi-config.prod.json with NODE_ENV=production; or any path in TENSHI_CONFIG)
# is mounted at runtime, and the secrets come from TENSHI_* environment variables.
# The server refuses to start in production with empty or development secrets.
#
#   docker build -t tenshi-backend .
#   docker run -d -p 3000:3000 \
#     -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" -v tenshi-files:/app/storage \
#     -e TENSHI_ENV=prod --env-file .env.production \
#     tenshi-backend
#
# The image runs a cluster of TENSHI_INSTANCES processes (2 by default): with pm2 when the image has it
# (WITH_PM2=true, the default) and with the native cluster of Node when it does not. pm2 is AGPL-3.0: a company
# that cannot ship it builds with  --build-arg WITH_PM2=false  and the image starts the native cluster.
#   docker build --build-arg WITH_PM2=false -t tenshi-backend .

# Step 1: Build (same base image as the runtime, so native modules such as bcrypt match)
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
COPY tenshi ./tenshi

RUN npm run build && npm prune --omit=dev

# Step 2: Prod
FROM node:22-bookworm-slim

# true: install pm2 globally (npm i -g pm2@7); false: no pm2 in the image, the native cluster of Node runs
ARG WITH_PM2=true

ENV NODE_ENV=production
ENV PM2_HOME=/tmp/.pm2
ENV TENSHI_CLUSTER_PID_FILE=/tmp/tenshi-cluster.pid
RUN if [ "$WITH_PM2" = "true" ]; then npm install -g pm2@7; fi
WORKDIR /app

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/build ./build
# The cluster: scripts/cluster.js uses pm2 when it is installed and the native cluster when it is not
COPY --from=builder --chown=node:node /app/scripts ./scripts
COPY --chown=node:node ecosystem.config.js ./ecosystem.config.js
# The API document of npm run openapi: production serves this file, it never builds the document
COPY --chown=node:node openapi.json ./openapi.json

# Log folder of URL_FILES.SAVE_LOGS ("../../logs" from build/tenshi/utils), and the folder of the uploads
# (FILE_STORAGE.LOCAL.PATH, "storage/files"): mount a volume in /app/storage or they go away with the container
RUN mkdir -p /app/build/logs /app/storage/files && chown -R node:node /app/build/logs /app/storage

# Never run as root
USER node

EXPOSE 3000

# GET /health is public (no JWT, no API key) and does not touch the database
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.TENSHI_PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "scripts/cluster.js", "runtime"]
