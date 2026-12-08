FROM node:22-bookworm-slim AS package
ARG TARGETARCH
COPY .npmrc /root/.npmrc
WORKDIR /tmp/agent-browser
RUN set -eu; \
    case "$TARGETARCH" in \
        amd64) arch=x64 ;; \
        arm64) arch=arm64 ;; \
        *) echo "unsupported TARGETARCH=$TARGETARCH" >&2; exit 1 ;; \
    esac; \
    archive=$(npm pack --ignore-scripts --silent "@agent-browser/cli-linux-${arch}-gnu@0.45.0"); \
    tar -xzf "$archive" package/bin/agent-browser; \
    install -m 0755 package/bin/agent-browser /usr/local/bin/agent-browser; \
    agent-browser --version | grep -E '(^| )0\.45\.0$'

# Build-only artifact, not a runtime image.
FROM scratch
COPY --from=package /usr/local/bin/agent-browser /usr/local/bin/agent-browser
