# Build stage — bundle src/ to dist/ with esbuild (inlines sse-consumer + @qap/types)
# Build context is the OSS repo root so the internal/ packages are reachable.
FROM node:22-bookworm-slim AS builder
COPY .npmrc /root/.npmrc

WORKDIR /app/scheduler

COPY scheduler/package.json scheduler/package-lock.json ./
RUN npm ci

COPY scheduler/tsconfig.json ./
COPY scheduler/src ./src

# sse-consumer (and the @qap/types it pulls in) are referenced via relative
# imports from src/. esbuild bundles them into dist/index.js, so the runtime
# stage doesn't need them.
COPY internal/sse-consumer/src /app/internal/sse-consumer/src
COPY internal/types /app/internal/types
# titlegen (LLM session-title generation) is imported via ../../internal/titlegen/src
# from src/title-gen.ts; esbuild bundles it. It has no external deps of its own.
COPY internal/titlegen/src /app/internal/titlegen/src

COPY plugins/teamwork/package.json plugins/teamwork/package-lock.json /app/plugins/teamwork/
RUN cd /app/plugins/teamwork && npm ci --ignore-scripts
COPY plugins/teamwork/contracts /app/plugins/teamwork/contracts
COPY plugins/teamwork/server /app/plugins/teamwork/server
COPY plugins/teamwork/worker /app/plugins/teamwork/worker
COPY plugins/teamwork/scripts /app/plugins/teamwork/scripts

RUN npm run build
RUN node /app/plugins/teamwork/scripts/build-smoke.mjs /app/scheduler/dist/teamwork-contract-smoke.js

# Runtime stage — only prod deps + bundled dist
FROM node:22-bookworm-slim
COPY .npmrc /root/.npmrc

WORKDIR /app/scheduler

COPY scheduler/package.json scheduler/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/scheduler/dist ./dist
RUN node dist/teamwork-contract-smoke.js

CMD ["node", "dist/index.js"]
