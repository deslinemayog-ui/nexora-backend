FROM node:22-bookworm-slim AS build

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

# Install the locked dependencies, then compile the TypeScript API.
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY assets ./assets
RUN pnpm build

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    CHROME_EXECUTABLE_PATH=/usr/bin/chromium

# The API generates PDFs and renders pages with playwright-core.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && corepack prepare pnpm@9.15.0 --activate \
  && groupadd --system nexora \
  && useradd --system --gid nexora --home-dir /app --no-create-home nexora

WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile \
  && mkdir -p /app/storage/documents /app/storage/whatsapp-auth /app/node_modules/.cache/nexora-documents /app/node_modules/.cache/nexora-screenshots \
  && chown -R nexora:nexora /app/storage /app/node_modules/.cache

COPY --from=build --chown=nexora:nexora /app/dist ./dist
COPY --from=build --chown=nexora:nexora /app/assets ./assets

USER nexora

# Cloud Run injects PORT; the app binds to 0.0.0.0 through HOST.
EXPOSE 8080
CMD ["node", "dist/main.js"]
