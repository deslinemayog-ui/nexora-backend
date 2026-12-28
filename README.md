# Nexora AI

Nexora AI is a TypeScript and Fastify platform for WhatsApp support, AI workflows, document generation, hiring, and business growth. The backend uses Gemini directly for AI tasks, Firebase for user identity and selected user data, local JSON snapshots for its in-process repository, Redis and BullMQ for production background queues, and local or S3-compatible document storage.

## Requirements

- Node.js 20 or newer
- pnpm 9 or newer
- Redis for production queue workers and cross-instance scheduler locks
- A configured Firebase project for signed-in user authentication and Firebase-backed features
- Chromium for PDF generation (set `CHROME_EXECUTABLE_PATH` when it is not at the default path)

## Setup

```sh
pnpm install
cp .env.example .env
# Set the credentials required by the features you plan to use.
pnpm dev
```

The API listens on `http://localhost:3000` by default. Start the web application in another terminal with `pnpm web:dev`. The web client uses Firebase Authentication and sends ID tokens to protected API routes. Public portal and webhook routes remain available under their route-specific verification rules.

## Configuration

Set production secrets outside source control. In production, `ENCRYPTION_KEY_HEX` must be a private 32-byte hex key and `ADMIN_API_KEY` must be a strong private value. `DOWNLOAD_URL_SECRET` and `ORG_SESSION_SECRET` should also be set to independent random secrets. Set `CORS_ORIGINS` to a comma-separated list of browser origins that may call the API, and set `PUBLIC_WEB_URL` to the deployed web origin.

The JSON repository snapshot defaults to `storage/nexora-repository.json`; set `NEXORA_STATE_PATH` to change it. Keep the storage directory on a persistent volume and back it up. Document files are stored separately under `STORAGE_LOCAL_PATH` unless S3 storage is configured. The repository snapshot is a single-process persistence mechanism; use a shared database-backed repository before scaling API instances that mutate the same repository data.

The Firebase web API key is a public client identifier, not a server secret. Use the matching Firebase project ID and web configuration for your deployment.

## Checks

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm web:build
```

The test runner executes files serially because multiple PDF tests launch Chromium and parallel browser startup can exhaust host resources. Test integrations use mocks and do not require live WhatsApp, Firebase, payment, or AI credentials.

## Deployment

Use the supplied Docker Compose file for the API and Redis, or deploy the API to a host with equivalent persistent storage and Redis. Configure a persistent volume for `/app/storage`, inject production secrets, set `CORS_ORIGINS` and `PUBLIC_WEB_URL`, then build and start the service. See [DEPLOY.md](DEPLOY.md) for the existing host deployment workflow.
