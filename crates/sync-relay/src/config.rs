use sha2::{Digest, Sha256};
use std::{
    env, fmt, fs,
    net::SocketAddr,
    path::{Path, PathBuf},
};

pub const DEFAULT_BIND: &str = "0.0.0.0:8787";
pub const DEFAULT_DATA_DIR: &str = "/data";
pub const DEFAULT_MAX_GROUPS: usize = 1000;
pub const DEFAULT_MAX_GROUP_BYTES: u64 = 1_073_741_824; // 1 GiB
pub const DEFAULT_MAX_BODY_BYTES: usize = 16_777_216; // 16 MiB
pub const DEFAULT_RATE_LIMIT_PER_MIN: u32 = 600;
const MAX_ACCESS_TOKEN_LEN: usize = 512;
const MIN_BODY_BYTES: usize = 1024;

#[derive(Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub data_dir: PathBuf,
    pub access_token_hash: Option<[u8; 32]>,
    pub cors_origins: Vec<String>,
    pub max_groups: usize,
    pub max_group_bytes: u64,
    pub max_body_bytes: usize,
    pub rate_limit_per_min: u32,
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("bind", &self.bind)
            .field("data_dir", &self.data_dir)
            .field("access_token_configured", &self.access_token_hash.is_some())
            .field("cors_origins", &self.cors_origins)
            .field("max_groups", &self.max_groups)
            .field("max_group_bytes", &self.max_group_bytes)
            .field("max_body_bytes", &self.max_body_bytes)
            .field("rate_limit_per_min", &self.rate_limit_per_min)
            .finish()
    }
}

impl Config {
    /// Creates a configuration anchored to `data_dir` with standard production defaults.
    pub fn for_data_dir(data_dir: impl Into<PathBuf>) -> Self {
        Self {
            bind: DEFAULT_BIND
                .parse()
                .expect("DEFAULT_BIND is a valid SocketAddr"),
            data_dir: data_dir.into(),
            access_token_hash: None,
            cors_origins: Vec::new(),
            max_groups: DEFAULT_MAX_GROUPS,
            max_group_bytes: DEFAULT_MAX_GROUP_BYTES,
            max_body_bytes: DEFAULT_MAX_BODY_BYTES,
            rate_limit_per_min: DEFAULT_RATE_LIMIT_PER_MIN,
        }
    }

    /// Configures an optional Bearer access token (only its SHA-256 digest is retained in memory).
    pub fn with_access_token(mut self, token: &str) -> Result<Self, String> {
        let validated = validate_access_token(token)?;
        self.access_token_hash = (!validated.is_empty()).then(|| hash_secret(&validated));
        Ok(self)
    }

    /// Configures optional explicit CORS allowlist origins for cross-origin browser clients.
    pub fn with_cors_origins<I, S>(mut self, origins: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut parsed = Vec::new();
        for origin in origins {
            let normalized = validate_cors_origin(origin.as_ref())?;
            if !parsed.contains(&normalized) {
                parsed.push(normalized);
            }
        }
        self.cors_origins = parsed;
        Ok(self)
    }

    /// Loads relay configuration from `REPEATY_RELAY_*` environment variables.
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|key| env::var(key).ok())
    }

    pub(crate) fn from_lookup<F>(lookup: F) -> Result<Self, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        let bind_raw = lookup("REPEATY_RELAY_BIND")
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_BIND.to_owned());
        let bind: SocketAddr = bind_raw
            .parse()
            .map_err(|_| format!("invalid REPEATY_RELAY_BIND: {bind_raw}"))?;

        let data_dir = lookup("REPEATY_RELAY_DATA_DIR")
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(DEFAULT_DATA_DIR));

        let access_token_hash =
            load_access_token_from_lookup(&lookup)?.map(|tok| hash_secret(&tok));
        let cors_origins = parse_cors_origins_env(&lookup)?;

        let max_groups =
            parse_usize_env(&lookup, "REPEATY_RELAY_MAX_GROUPS", DEFAULT_MAX_GROUPS, 1)?;
        let max_group_bytes = parse_u64_env(
            &lookup,
            "REPEATY_RELAY_MAX_GROUP_BYTES",
            DEFAULT_MAX_GROUP_BYTES,
            1,
        )?;
        let max_body_bytes = parse_usize_env(
            &lookup,
            "REPEATY_RELAY_MAX_BODY_BYTES",
            DEFAULT_MAX_BODY_BYTES,
            MIN_BODY_BYTES,
        )?;
        let rate_limit_per_min = parse_u32_env(
            &lookup,
            "REPEATY_RELAY_RATE_LIMIT_PER_MIN",
            DEFAULT_RATE_LIMIT_PER_MIN,
        )?;

        Ok(Self {
            bind,
            data_dir,
            access_token_hash,
            cors_origins,
            max_groups,
            max_group_bytes,
            max_body_bytes,
            rate_limit_per_min,
        })
    }
}

/// Loads the optional raw Bearer token from `REPEATY_RELAY_ACCESS_TOKEN` or
/// `REPEATY_RELAY_ACCESS_TOKEN_FILE` (used only by the `--healthcheck` probe).
pub fn load_access_token_from_env() -> Result<Option<String>, String> {
    load_access_token_from_lookup(&|key| env::var(key).ok())
}

fn load_access_token_from_lookup<F>(lookup: &F) -> Result<Option<String>, String>
where
    F: Fn(&str) -> Option<String>,
{
    let direct = lookup("REPEATY_RELAY_ACCESS_TOKEN")
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty());
    let file_path = lookup("REPEATY_RELAY_ACCESS_TOKEN_FILE")
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty());

    match (direct, file_path) {
        (Some(_), Some(_)) => Err(
            "set either REPEATY_RELAY_ACCESS_TOKEN or REPEATY_RELAY_ACCESS_TOKEN_FILE, not both"
                .into(),
        ),
        (Some(raw), None) => Ok(Some(validate_access_token(&raw)?)),
        (None, Some(path)) => {
            let contents = fs::read_to_string(Path::new(&path))
                .map_err(|_| "failed to read REPEATY_RELAY_ACCESS_TOKEN_FILE".to_owned())?;
            let trimmed = contents.trim();
            if trimmed.is_empty() {
                return Err("REPEATY_RELAY_ACCESS_TOKEN_FILE is empty".into());
            }
            Ok(Some(validate_access_token(trimmed)?))
        }
        (None, None) => Ok(None),
    }
}

pub fn validate_access_token(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() > MAX_ACCESS_TOKEN_LEN
        || trimmed
            .bytes()
            .any(|b| b < 0x21 || b == 0x7f || b == b'\r' || b == b'\n')
    {
        return Err("invalid access token format".into());
    }
    Ok(trimmed.to_owned())
}

pub fn hash_secret(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

pub fn validate_cors_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "*"
        || trimmed.len() > 256
        || trimmed
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || b == b'?' || b == b'#' || b == b'@')
    {
        return Err(format!("invalid CORS origin: {trimmed}"));
    }
    let (scheme, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| format!("invalid CORS origin (missing scheme): {trimmed}"))?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err(format!("invalid CORS origin scheme: {trimmed}"));
    }
    if rest.is_empty() || rest.contains('/') {
        return Err(format!(
            "invalid CORS origin (must not include path or trailing slash): {trimmed}"
        ));
    }
    let (host, port_part) = if let Some(after_bracket) = rest.strip_prefix('[') {
        let (ipv6, tail) = after_bracket
            .split_once(']')
            .ok_or_else(|| format!("invalid CORS origin host: {trimmed}"))?;
        if ipv6.is_empty() {
            return Err(format!("invalid CORS origin host: {trimmed}"));
        }
        let port = match tail {
            "" => None,
            t => Some(
                t.strip_prefix(':')
                    .ok_or_else(|| format!("invalid CORS origin port: {trimmed}"))?,
            ),
        };
        (format!("[{}]", ipv6.to_ascii_lowercase()), port)
    } else if let Some((h, p)) = rest.rsplit_once(':') {
        if h.is_empty() || h.contains(':') {
            return Err(format!("invalid CORS origin host: {trimmed}"));
        }
        (h.to_ascii_lowercase(), Some(p))
    } else {
        (rest.to_ascii_lowercase(), None)
    };
    if host.is_empty() {
        return Err(format!("invalid CORS origin host: {trimmed}"));
    }
    if let Some(port) = port_part {
        let parsed_port = port
            .parse::<u16>()
            .map_err(|_| format!("invalid CORS origin port: {trimmed}"))?;
        if parsed_port == 0 {
            return Err(format!("invalid CORS origin port: {trimmed}"));
        }
    }
    if scheme == "http" && host != "localhost" && host != "127.0.0.1" && host != "[::1]" {
        return Err(format!(
            "HTTP CORS origin is only allowed for loopback hosts: {trimmed}"
        ));
    }
    Ok(match port_part {
        Some(port) => format!("{scheme}://{host}:{port}"),
        None => format!("{scheme}://{host}"),
    })
}

fn parse_cors_origins_env<F>(lookup: &F) -> Result<Vec<String>, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(raw) = lookup("REPEATY_RELAY_CORS_ORIGINS") else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for entry in raw.split(',') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let normalized = validate_cors_origin(trimmed)?;
        if !out.contains(&normalized) {
            out.push(normalized);
        }
    }
    Ok(out)
}

fn parse_usize_env<F>(lookup: &F, name: &str, default: usize, min: usize) -> Result<usize, String>
where
    F: Fn(&str) -> Option<String>,
{
    match lookup(name)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
    {
        None => Ok(default),
        Some(raw) => {
            let parsed = raw
                .parse::<usize>()
                .map_err(|_| format!("invalid {name}: {raw}"))?;
            if parsed < min {
                return Err(format!("{name} must be at least {min}"));
            }
            Ok(parsed)
        }
    }
}

fn parse_u64_env<F>(lookup: &F, name: &str, default: u64, min: u64) -> Result<u64, String>
where
    F: Fn(&str) -> Option<String>,
{
    match lookup(name)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
    {
        None => Ok(default),
        Some(raw) => {
            let parsed = raw
                .parse::<u64>()
                .map_err(|_| format!("invalid {name}: {raw}"))?;
            if parsed < min {
                return Err(format!("{name} must be at least {min}"));
            }
            Ok(parsed)
        }
    }
}

fn parse_u32_env<F>(lookup: &F, name: &str, default: u32) -> Result<u32, String>
where
    F: Fn(&str) -> Option<String>,
{
    match lookup(name)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
    {
        None => Ok(default),
        Some(raw) => raw
            .parse::<u32>()
            .map_err(|_| format!("invalid {name}: {raw}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn defaults_and_custom_env_parsing() {
        let defaults = Config::from_lookup(|_| None).unwrap();
        assert_eq!(defaults.bind, "0.0.0.0:8787".parse::<SocketAddr>().unwrap());
        assert_eq!(defaults.data_dir, PathBuf::from("/data"));
        assert!(defaults.access_token_hash.is_none());
        assert_eq!(defaults.max_groups, 1000);
        assert_eq!(defaults.max_group_bytes, 1_073_741_824);
        assert_eq!(defaults.max_body_bytes, 16_777_216);
        assert_eq!(defaults.rate_limit_per_min, 600);

        let mut map = HashMap::new();
        map.insert("REPEATY_RELAY_BIND", "127.0.0.1:9999");
        map.insert("REPEATY_RELAY_DATA_DIR", "/tmp/relay-test");
        map.insert("REPEATY_RELAY_ACCESS_TOKEN", "s3cr3t-token");
        map.insert("REPEATY_RELAY_MAX_GROUPS", "42");
        map.insert("REPEATY_RELAY_MAX_GROUP_BYTES", "2048");
        map.insert("REPEATY_RELAY_MAX_BODY_BYTES", "4096");
        map.insert("REPEATY_RELAY_RATE_LIMIT_PER_MIN", "0");

        let cfg = Config::from_lookup(|k| map.get(k).map(|v| (*v).to_owned())).unwrap();
        assert_eq!(cfg.bind, "127.0.0.1:9999".parse::<SocketAddr>().unwrap());
        assert_eq!(cfg.data_dir, PathBuf::from("/tmp/relay-test"));
        assert_eq!(cfg.access_token_hash, Some(hash_secret("s3cr3t-token")));
        assert_eq!(cfg.max_groups, 42);
        assert_eq!(cfg.max_group_bytes, 2048);
        assert_eq!(cfg.max_body_bytes, 4096);
        assert_eq!(cfg.rate_limit_per_min, 0);

        let debug_str = format!("{cfg:?}");
        assert!(!debug_str.contains("s3cr3t-token"));
        assert!(debug_str.contains("access_token_configured: true"));
    }

    #[test]
    fn token_file_and_conflict_rejection() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("token.txt");
        fs::write(&path, "  file-secret-token\n").unwrap();
        let path_str = path.to_string_lossy().into_owned();

        let cfg = Config::from_lookup(|k| match k {
            "REPEATY_RELAY_ACCESS_TOKEN_FILE" => Some(path_str.clone()),
            _ => None,
        })
        .unwrap();
        assert_eq!(
            cfg.access_token_hash,
            Some(hash_secret("file-secret-token"))
        );

        let err = Config::from_lookup(|k| match k {
            "REPEATY_RELAY_ACCESS_TOKEN" => Some("inline".into()),
            "REPEATY_RELAY_ACCESS_TOKEN_FILE" => Some(path_str.clone()),
            _ => None,
        })
        .unwrap_err();
        assert!(err.contains("not both"));
    }

    #[test]
    fn cors_origins_parsing_and_validation() {
        let defaults = Config::from_lookup(|_| None).unwrap();
        assert!(defaults.cors_origins.is_empty());

        let cfg = Config::from_lookup(|k| match k {
            "REPEATY_RELAY_CORS_ORIGINS" => Some(
                "https://Krahsu.github.io, http://localhost:5173, https://krahsu.github.io".into(),
            ),
            _ => None,
        })
        .unwrap();
        assert_eq!(
            cfg.cors_origins,
            vec![
                "https://krahsu.github.io".to_owned(),
                "http://localhost:5173".to_owned()
            ]
        );

        for invalid in [
            "*",
            "https://example.com/",
            "https://example.com/path",
            "http://example.com",
            "ftp://example.com",
            "https://user@example.com",
        ] {
            assert!(
                validate_cors_origin(invalid).is_err(),
                "expected invalid CORS origin: {invalid}"
            );
        }
    }
}
