# syntax=docker/dockerfile:1

ARG NODE_VERSION=22

# ---------- deps: все зависимости (для сборки) ----------
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
# build-essential/python нужны, только если для better-sqlite3 не найдётся готовый бинарник
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

# ---------- build: next build ----------
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# На этапе сборки используются временные значения — реальные секреты передаются только при запуске
RUN DATABASE_PATH=/tmp/build/build.db \
    INVOICE_STORAGE_DIR=/tmp/build/invoice-docs \
    BACKUP_DIR=/tmp/build/backups \
    ADMIN_PASSWORD=docker-build-only-password \
    ADMIN_SESSION_SECRET=docker-build-only-session-secret-0123456789abcdef \
    npm run build

# ---------- prod-deps: только production-зависимости ----------
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---------- runner ----------
FROM node:${NODE_VERSION}-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATABASE_PATH=/app/data/turan.db

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
# typescript нужен Next.js в рантайме для чтения next.config.ts (иначе он пытается доустановить его при старте)
COPY --from=deps --chown=node:node /app/node_modules/typescript ./node_modules/typescript
COPY --from=build --chown=node:node /app/.next ./.next
COPY --chown=node:node package.json package-lock.json next.config.ts tsconfig.json ./
COPY --chown=node:node public ./public
# src нужен в рантайме: шрифты для PDF и импорты из next.config.ts
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod +x docker-entrypoint.sh \
 && mkdir -p /app/data \
 && chown -R node:node /app/data

USER node
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["npm", "run", "start"]
