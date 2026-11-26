FROM node:22.22.2-bookworm-slim AS build
# ZeroMQ's source-build fallback uses curl to download libzmq.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 build-essential cmake curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY ui/package.json ./ui/
COPY packages/shared/package.json ./packages/shared/
# Build SQLite against this image's glibc and C++ runtime.
RUN npm ci --no-audit --no-fund \
    && npm rebuild sqlite3 --build-from-source
COPY . .
RUN npm run check:deployment && npm run build

# Install only the API and shared package's runtime dependencies.
FROM build AS production-dependencies
RUN npm ci --omit=dev --workspace @solo-pool/shared --include-workspace-root --no-audit --no-fund \
    && npm rebuild sqlite3 --build-from-source \
    && node scripts/audit-production.cjs

FROM node:22.22.2-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/ui/dist/solo-pool ./ui/dist/solo-pool
COPY --from=build --chown=node:node /app/packages/shared/package.json ./packages/shared/
COPY --from=build --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=node:node /app/package.json /app/LICENSE.txt ./
COPY --from=build --chown=node:node /app/scripts/healthcheck.cjs /app/scripts/load-config.cjs /app/scripts/check-native-runtime.cjs ./scripts/
RUN mkdir -p /app/DB && chown node:node /app/DB
USER node
RUN node scripts/check-native-runtime.cjs
EXPOSE 3333 3334
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node scripts/healthcheck.cjs
CMD ["node", "dist/main.js"]
