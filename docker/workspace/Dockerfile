# junto-workspace: the AIs' machine. Full sudo, lean image (SPEC §3.1 A2). Build context: repo root.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG TAILSCALE_IMAGE=tailscale/tailscale:v1.104.2
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.13.9

FROM ${TAILSCALE_IMAGE} AS tailscale
FROM ${UV_IMAGE} AS uv

# node:22-bookworm-slim = Debian bookworm-slim + Node 22 LTS (with corepack).
FROM ${NODE_IMAGE}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 git build-essential tmux ripgrep curl ca-certificates sudo procps iproute2 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=tailscale /usr/local/bin/tailscaled /usr/local/bin/tailscale /usr/local/bin/
COPY --from=uv /uv /uvx /usr/local/bin/
# Replace the base image's uid 1000 ("node") with dev, same uid as junto in the app container,
# so files are writable from both. /workspace exists and is owned by 1000 for empty volumes.
RUN userdel -r node \
 && groupadd -g 1000 dev && useradd -m -u 1000 -g 1000 -s /bin/bash dev \
 && echo 'dev ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/dev && chmod 440 /etc/sudoers.d/dev \
 && mkdir -p /workspace && chown 1000:1000 /workspace \
 && corepack enable
COPY --chmod=0755 docker/workspace/bin/ /usr/local/lib/junto/
ENTRYPOINT ["/usr/local/lib/junto/entrypoint.sh"]
