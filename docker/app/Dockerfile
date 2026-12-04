# junto-app: chat, DB, GitHub tokens. Locked down (SPEC §3.1 A1, §9.2). Build context: repo root.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG TAILSCALE_IMAGE=tailscale/tailscale:v1.104.2

FROM ${TAILSCALE_IMAGE} AS tailscale

FROM ${NODE_IMAGE} AS build
# Compilers for better-sqlite3 when no prebuilt binary matches (e.g. arm64 or a new Node).
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/helper/package.json packages/helper/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @junto/web build && pnpm --filter @junto/server build
# The four junto binaries members install from this server (SPEC F10.0, ADR 0017). bun is a pinned
# dev dependency; it fetches the cross-compile runtimes during the build. darwin binaries are only
# ad-hoc signed when built where a signer exists (see release.yml).
RUN pnpm --filter @junto/helper build:bin
RUN pnpm --filter @junto/server deploy --legacy --prod /out
# The dev fake identity must never ship (ADR 0006).
RUN sh packages/server/scripts/assert-no-dev-code.sh /out

FROM ${NODE_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates ripgrep \
 && rm -rf /var/lib/apt/lists/*
# uid 1000 is "node" in this base image: rename it to junto (ADR 0005). /data and /workspace
# exist and are owned by 1000 so empty named volumes start with the right owner.
RUN usermod -l junto -d /home/junto node && groupmod -n junto node \
 && mkdir -p /data /workspace && chown 1000:1000 /data /workspace
COPY --from=tailscale /usr/local/bin/tailscaled /usr/local/bin/tailscale /usr/local/bin/
COPY --from=build /out /app
COPY --from=build /src/packages/web/dist /app/public
COPY --chmod=0755 docker/app/entrypoint.sh /app/entrypoint.sh
COPY --chmod=0755 docker/app/askpass.sh /app/git/askpass.sh
COPY --from=build /src/packages/helper/dist/bin/ /app/downloads/
COPY install.sh /app/install.sh
ENV NODE_ENV=production \
    HOME=/tmp \
    JUNTO_DATA_DIR=/data \
    JUNTO_WORKSPACE_DIR=/workspace \
    JUNTO_PORT=3000
USER 1000:1000
WORKDIR /app
ENTRYPOINT ["/app/entrypoint.sh"]
