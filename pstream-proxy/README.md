# P-Stream Proxy

Lets [P-Stream](https://codeberg.org/pee) play streams from servers that refuse
browsers. It fetches a URL for the browser and hands it back with headers the
browser accepts. Host your own and add its URL in P-Stream under **Settings →
Connections**.

The proxy keeps temporary link and quality data in memory. It needs no database.

## Requirements

- Docker, or Node.js 24+ with pnpm

## Setup

To change the defaults, create a local configuration file:

```bash
cp .env.example .env
```

Set `ALLOWED_ORIGINS` to your frontend hostnames, separated by commas.
Subdomains are included. For a household instance, restrict network access
to your household too. Browser origin checks do not authenticate clients.
Keep the proxy cache private to the instance.

## Deploy

### Docker

```bash
docker compose up -d
```

### Node.js

```bash
pnpm install
pnpm build
pnpm start
```

### Cloudflare Workers

```bash
pnpm install
pnpm build:cloudflare
npx wrangler deploy
```

### Netlify

```bash
pnpm install
pnpm build:netlify
npx netlify deploy --prod
```

Many streaming sites block the addresses of Cloudflare, Netlify and other
serverless platforms, so a VPS or a home server usually finds more sources.

## Check it

```bash
curl http://localhost:3000/health
```

## Endpoints

| Route       | What it does                               |
| ----------- | ------------------------------------------ |
| `/`         | Fetches `?url=` for the browser            |
| `/stream`   | Plays a video stream through the proxy     |
| `/fragment` | Video segments for `/stream`               |
| `/cache`    | Shares links that were already found       |
| `/quality`  | Remembers the best quality seen per source |
| `/health`   | Status and uptime                          |

## License

[GPL-3.0](https://codeberg.org/pee/proxy/src/branch/main/LICENSE)
