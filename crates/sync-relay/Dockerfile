# syntax=docker/dockerfile:1

FROM rust:1-bookworm AS builder

WORKDIR /app

# Cache dependency compilation separately from application sources.
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src && \
    echo 'fn main() {}' > src/main.rs && \
    echo '' > src/lib.rs && \
    cargo build --release --locked --bin repeaty-sync-relay && \
    rm -rf src \
        target/release/repeaty-sync-relay \
        target/release/deps/repeaty_sync_relay* \
        target/release/deps/librepeaty_sync_relay* \
        target/release/.fingerprint/repeaty-sync-relay-*

COPY src ./src
RUN find src -type f -exec touch {} + && \
    cargo build --release --locked --bin repeaty-sync-relay && \
    strip target/release/repeaty-sync-relay && \
    ./target/release/repeaty-sync-relay --version | grep -q 'repeaty-sync-relay'

FROM debian:bookworm-slim AS runtime

RUN groupadd --gid 10001 --system repeaty && \
    useradd --uid 10001 --gid 10001 --system --no-create-home --shell /usr/sbin/nologin repeaty && \
    install -d -o repeaty -g repeaty -m 0700 /data

COPY --from=builder /app/target/release/repeaty-sync-relay /usr/local/bin/repeaty-sync-relay

USER repeaty:repeaty

ENV REPEATY_RELAY_BIND=0.0.0.0:8787 \
    REPEATY_RELAY_DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["/usr/local/bin/repeaty-sync-relay", "--healthcheck"]

ENTRYPOINT ["/usr/local/bin/repeaty-sync-relay"]
