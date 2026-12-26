#!/bin/bash
# Builds the image and runs it with the configuration of an environment mounted (never inside the image).
# TENSHI_ENV=prod (the default) uses ./tenshi-config.prod.json; TENSHI_ENV=staging uses ./tenshi-config.staging.json.
# The file has no secrets: they come from the TENSHI_* variables in ./.env.production (never committed).
# Before it starts, it checks the configuration the way the server will read it (names only, no values).

set -e

ENVIRONMENT="${TENSHI_ENV:-prod}"
CONFIG_FILE="tenshi-config.${ENVIRONMENT}.json"

if [ ! -f "./${CONFIG_FILE}" ]; then
  echo "Missing ./${CONFIG_FILE} (see docs/en/DEPLOYMENT.md)."
  exit 1
fi

ENV_FILE_ARGS=()
if [ -f "./.env.production" ]; then
  ENV_FILE_ARGS=(--env-file ./.env.production)
fi

echo "Building Docker image 'tenshi-backend'..."
docker build -t tenshi-backend .

echo "Checking the configuration '${ENVIRONMENT}' inside the image..."
docker run --rm \
  -v "$(pwd)/${CONFIG_FILE}:/app/${CONFIG_FILE}:ro" \
  -e "TENSHI_ENV=${ENVIRONMENT}" \
  "${ENV_FILE_ARGS[@]}" \
  tenshi-backend node build/tenshi/cli/config.js check

echo "Cleaning up old container (if exists)..."
docker rm -f tenshi-backend-app 2>/dev/null || true

echo "Running new container 'tenshi-backend-app' on port 3000..."
docker network inspect tenshi >/dev/null 2>&1 || docker network create tenshi
docker run -d -p 3000:3000 --name tenshi-backend-app \
  --restart unless-stopped --network tenshi \
  -v "$(pwd)/${CONFIG_FILE}:/app/${CONFIG_FILE}:ro" \
  -v tenshi-files:/app/storage \
  -e "TENSHI_ENV=${ENVIRONMENT}" \
  "${ENV_FILE_ARGS[@]}" \
  tenshi-backend

echo "Deployment complete. Server is running at http://localhost:3000 (health: /health)"
