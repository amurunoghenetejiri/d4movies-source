# D4 MOVIES — P-Stream integration source

This public repository is the deployment home for the P-Stream components used by D4 MOVIES.

## Required repository layout

The source bundle must be extracted into these directories:

- `pstream-backend/` — Node/Nitro backend, account sync, TorBox and FebBox integrations.
- `pstream-proxy/` — Node/Nitro media proxy for URLs already discovered by a supported provider or supplied by an administrator.
- `pstream-android/` — Android client (not a Railway web service).
- `pstream-extension/` — browser extension (not a Railway web service).

Only the backend and proxy should be deployed as Railway services. Keep the Android app and extension as client-side components.

## Railway deployment

Create two services from this repository:

| Service | Root directory | Build | Start | Health |
|---|---|---|---|---|
| pstream-backend | `/pstream-backend` | `npm ci && npm run build` | `npm run preview` | `/health` |
| pstream-proxy | `/pstream-proxy` | `corepack enable && pnpm install --frozen-lockfile && pnpm build` | `pnpm start` | `/health` |

Use Node 22+ for the backend and Node 24+ for the proxy. The backend's supplied Dockerfile runs Prisma schema setup on startup; inspect the Prisma schema and use a dedicated Neon database/branch before first production startup.

## Backend variables

Required:
- `DATABASE_URL` — Neon PostgreSQL URL for the P-Stream database only.
- `CRYPTO_SECRET` — stable random secret; never rotate casually because it invalidates sessions and encrypted provider credentials.

Optional integrations:
- `ALLOWED_ORIGINS` — exact D4 MOVIES HTTPS origin.
- `SHOWBOX` — provider catalogue credentials/configuration used by the FebBox catalogue lookup.
- `MDBLIST_API_KEY` — optional episode air-date metadata.
- `META_NAME` — provider-facing backend display name.
- FebBox OAuth, Trakt, Simkl, and subtitle manifest variables only when those integrations are configured.

Do not place secrets in Vite/Vercel public environment variables or commit them to this repository.

## Proxy variables

- `ALLOWED_ORIGINS` — exact D4 MOVIES HTTPS origin(s).
- `MAX_CONCURRENT_FETCHES` — tune conservatively.
- `PROXY_PLAYBACK_TIMEOUT_MS` — optional upstream timeout.
- `DISABLE_STREAMING` — leave unset/false for playback.

Origin restrictions are not authentication. Add application-level authorization/rate limits before exposing a general-purpose proxy.

## What this does — and does not do

- TMDB supplies catalogue metadata, posters, cast and search metadata; it does not provide movie video files.
- D4 MOVIES' existing Supabase `movie_sources` table remains the catalogue of manually uploaded playable source URLs.
- The P-Stream backend adds account sync and provider-specific delivery integrations. Its FebBox lookup requires provider configuration and a viewer's authorised account/connection.
- The proxy relays a known stream URL and adapts it for browser playback. It does not independently discover a universal catalogue of movies.
- Therefore deploying these components does not automatically add titles to D4 MOVIES' 22-title catalogue. A separate authorised catalogue ingestion/discovery workflow is needed to add more title records.

## Licensing

The supplied P-Stream components include GPL-3.0-only notices. Retain each upstream `LICENSE` and notices, and comply with the GPL-3.0 obligations for any modified or redistributed versions.

Use only content and provider accounts you are authorised to access. Do not bypass DRM or access controls.
