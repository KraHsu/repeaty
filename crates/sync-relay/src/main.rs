use repeaty_sync_relay::{
    PROTOCOL_VERSION,
    config::{Config, load_access_token_from_env},
    serve,
};
use std::{
    env,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    process::ExitCode,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--version" || arg == "-V") {
        println!(
            "repeaty-sync-relay {} (protocol {})",
            env!("CARGO_PKG_VERSION"),
            PROTOCOL_VERSION
        );
        return ExitCode::SUCCESS;
    }

    if args.iter().any(|arg| arg == "--healthcheck") {
        return match run_healthcheck().await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("healthcheck failed: {err}");
                ExitCode::FAILURE
            }
        };
    }

    let config = match Config::from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("configuration error: {err}");
            return ExitCode::FAILURE;
        }
    };

    let listener = match TcpListener::bind(config.bind).await {
        Ok(l) => l,
        Err(err) => {
            eprintln!("failed to bind {}: {err}", config.bind);
            return ExitCode::FAILURE;
        }
    };
    let bound_addr = listener.local_addr().unwrap_or(config.bind);
    eprintln!(
        "repeaty-sync-relay {} listening on {} (protocol {}, auth_enabled={}, max_groups={}, max_group_bytes={}, max_body_bytes={}, rate_limit_per_min={})",
        env!("CARGO_PKG_VERSION"),
        bound_addr,
        PROTOCOL_VERSION,
        config.access_token_hash.is_some(),
        config.max_groups,
        config.max_group_bytes,
        config.max_body_bytes,
        config.rate_limit_per_min,
    );

    if let Err(err) = serve(listener, config, shutdown_signal()).await {
        eprintln!("{err}");
        return ExitCode::FAILURE;
    }
    eprintln!("repeaty-sync-relay shut down cleanly");
    ExitCode::SUCCESS
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut sig) => {
                let _ = sig.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

async fn run_healthcheck() -> Result<(), String> {
    let config = Config::from_env()?;
    let token = load_access_token_from_env()?;
    let target = match config.bind.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), config.bind.port())
        }
        IpAddr::V6(ip) if ip.is_unspecified() => {
            SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), config.bind.port())
        }
        _ => config.bind,
    };

    let mut req = format!(
        "GET /v1/health HTTP/1.1\r\nHost: localhost\r\nX-Repeaty-Protocol: {PROTOCOL_VERSION}\r\nConnection: close\r\n"
    );
    if let Some(tok) = token {
        req.push_str("Authorization: Bearer ");
        req.push_str(&tok);
        req.push_str("\r\n");
    }
    req.push_str("\r\n");

    let mut stream = timeout(Duration::from_secs(3), TcpStream::connect(target))
        .await
        .map_err(|_| "connect timeout".to_owned())?
        .map_err(|err| format!("connect failed: {err}"))?;
    timeout(Duration::from_secs(3), stream.write_all(req.as_bytes()))
        .await
        .map_err(|_| "write timeout".to_owned())?
        .map_err(|err| format!("write failed: {err}"))?;

    let mut buf = Vec::with_capacity(512);
    timeout(Duration::from_secs(3), stream.read_to_end(&mut buf))
        .await
        .map_err(|_| "read timeout".to_owned())?
        .map_err(|err| format!("read failed: {err}"))?;

    let response = std::str::from_utf8(&buf).map_err(|_| "non-utf8 response".to_owned())?;
    let status_line = response
        .lines()
        .next()
        .ok_or_else(|| "empty response".to_owned())?;
    if !status_line.starts_with("HTTP/1.1 200") && !status_line.starts_with("HTTP/1.0 200") {
        return Err(format!("unexpected status: {status_line}"));
    }
    let body = response
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.trim())
        .ok_or_else(|| "malformed HTTP response".to_owned())?;
    let parsed: serde_json::Value =
        serde_json::from_str(body).map_err(|_| "invalid health JSON".to_owned())?;
    if parsed["protocol"].as_u64() != Some(u64::from(PROTOCOL_VERSION))
        || parsed["status"].as_str() != Some("ok")
    {
        return Err("unexpected health payload".to_owned());
    }
    Ok(())
}
