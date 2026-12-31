# P-Stream Backend

Syncs [P-Stream](https://codeberg.org/pee) accounts across devices: bookmarks,
progress, history and settings. It also provides protected TorBox and FebBox
media delivery. Host your own and add its URL in P-Stream under
**Settings → Connections**.

## Requirements

- Docker, or Node.js 20+
- A PostgreSQL database

## Setup

```bash
cp .env.example .env
```

Fill in `DATABASE_URL` and `CRYPTO_SECRET`. Keep `CRYPTO_SECRET` once it is
set: changing it signs everyone out and can make linked credentials unreadable.
Back up the database and secret securely. Keep the database off the public
internet and serve the backend over HTTPS.

## Deploy

### Docker

```bash
docker build -t pstream-backend .
docker run -d -p 3000:3000 --env-file .env pstream-backend
```

The database is set up on every start.

### Node.js

```bash
npm ci
npx prisma generate
npx prisma db push
npm run build
npm run preview
```

Run `npx prisma db push` again after each update. The backend listens on port
3000.

## Playback accounts

Set `ALLOWED_ORIGINS` to the exact HTTPS frontend origin. Serve the backend on
the same site, keep `CRYPTO_SECRET` stable and forward cookies, `Origin` and
`Range`. Disable caching for `/torbox` and `/febbox`. TorBox uses `META_NAME`
for device approval. Viewers connect their own accounts. Keep their playback
keys out of the server configuration.

Optional server settings: `MDBLIST_API_KEY` fills missing episode dates.
`SUBSENSE_MANIFEST` and `ANIMESUB_MANIFEST` accept private HTTPS manifest
URLs with subtitles enabled. Use subtitle-only configurations, disable caching
for `/captions` and keep these settings out of frontend builds and logs.

Essential and Standard use compatible cached MP4 files. Pro can also
transcode a matching file to HLS. A cache miss never queues a torrent.
Quality, audio and preview preferences live in account settings. Signed-in
viewers can use a linked account on another device on the same site.
Guest links stay in the original browser.

## Check it

```bash
curl http://localhost:3000/health
```

## License

[GPL-3.0](https://codeberg.org/pee/backend/src/branch/main/LICENSE)
