pub mod config;
pub mod http;
pub mod store;

use config::Config;
use http::AppState;
use std::future::Future;
use tokio::net::TcpListener;

pub const PROTOCOL_VERSION: u32 = 2;
pub const CHUNK_SIZE: u64 = 262_144;
pub const MAX_PULL_LIMIT: usize = 128;

/// Opens the persistent relay store and serves the Open Relay HTTP API v1 until `shutdown` resolves.
pub async fn serve(
    listener: TcpListener,
    config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> Result<(), String> {
    let store = store::Store::open(&config.data_dir, config.max_groups, config.max_group_bytes)
        .map_err(|err| format!("failed to open relay store: {err}"))?;
    let state = AppState::new(store, config);
    let app = http::router(state);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await
    .map_err(|err| format!("relay server error: {err}"))
}
