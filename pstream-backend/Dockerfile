FROM node:22-alpine AS builder
WORKDIR /app

RUN apk add --no-cache openssl

COPY package*.json ./
COPY nitro.config.ts ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefer-offline --fetch-retries=5 --fetch-retry-mintimeout=20000 \
      --fetch-retry-maxtimeout=180000 --fetch-timeout=600000

COPY . .

ARG DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder
ARG NODE_HEAP_MB=1024
ENV NODE_OPTIONS=--max-old-space-size=${NODE_HEAP_MB}
RUN DATABASE_URL=${DATABASE_URL} npx prisma generate
RUN npm run build

RUN npm prune --omit=dev

FROM node:22-alpine AS production
WORKDIR /app

RUN apk add --no-cache openssl wget

COPY --from=builder /app/.output ./.output
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts

RUN chown -R node:node /app
USER node

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO/dev/null "http://localhost:${PORT}/health" || exit 1

CMD ["sh", "-c", "./node_modules/.bin/prisma db push && exec node .output/server/index.mjs"]
