//! Device-local network proxy configuration and outbound HTTP client builder helpers.
//!
//! Supports three modes:
//! - `system`: follows OS proxy settings (Windows Registry / macOS SystemConfiguration / env vars)
//! - `custom`: routes outbound requests through an explicit HTTP, HTTPS, SOCKS5, or SOCKS5H proxy
//! - `direct`: bypasses all proxies
//!
//! Local loopback services (such as the local MCP bridge) explicitly keep `.no_proxy()`.
use reqwest::{Client, ClientBuilder, NoProxy, Proxy, Url};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

#[cfg(windows)]
#[path = "windows_permissions.rs"]
mod windows_permissions;

pub type Result<T> = std::result::Result<T, String>;

const MAX_CONFIG_BYTES: u64 = 16 * 1024;
const MAX_URL_LEN: usize = 2048;
const MAX_USERNAME_LEN: usize = 256;
const MAX_PASSWORD_LEN: usize = 512;
const MAX_NO_PROXY_LEN: usize = 2048;
const SYSTEM_CLIENT_TTL: Duration = Duration::from_secs(5);
const DEFAULT_TEST_URL: &str = "https://github.com";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    #[default]
    System,
    Custom,
    Direct,
}

impl ProxyMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Custom => "custom",
            Self::Direct => "direct",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredProxyConfig {
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub no_proxy: String,
}

impl Default for StoredProxyConfig {
    fn default() -> Self {
        Self {
            mode: ProxyMode::System,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            no_proxy: default_no_proxy().to_owned(),
        }
    }
}

pub const fn default_no_proxy() -> &'static str {
    "localhost, 127.0.0.1, ::1"
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyConfigurationInput {
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    #[serde(default)]
    pub no_proxy: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyTestInput {
    #[serde(default)]
    pub configuration: Option<ProxyConfigurationInput>,
    #[serde(default)]
    pub target_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfigurationView {
    pub mode: ProxyMode,
    pub url: String,
    pub username: String,
    pub has_password: bool,
    pub no_proxy: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub configuration: ProxyConfigurationView,
    pub detected_env_proxy: Option<String>,
    pub configuration_error: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub status: u16,
    pub latency_ms: u64,
    pub target_url: String,
    pub mode: ProxyMode,
}

struct ProxyState {
    config: StoredProxyConfig,
    version: u64,
    configuration_error: bool,
}

pub struct ProxyManager {
    path: Option<PathBuf>,
    state: RwLock<ProxyState>,
}

#[derive(Clone, Debug)]
pub enum PreparedProxy {
    System,
    Direct,
    Custom(Proxy),
}

impl PreparedProxy {
    pub fn apply(self, builder: ClientBuilder) -> ClientBuilder {
        match self {
            Self::System => builder,
            Self::Direct => builder.no_proxy(),
            Self::Custom(proxy) => builder.proxy(proxy),
        }
    }
}

impl ProxyManager {
    pub fn new(directory: &Path) -> Arc<Self> {
        let path = directory.join("network-proxy.json");
        let loaded = load_config(&path);
        let (config, configuration_error) = match loaded {
            Ok(config) => (config, false),
            Err(()) => (StoredProxyConfig::default(), true),
        };
        Arc::new(Self {
            path: Some(path),
            state: RwLock::new(ProxyState {
                config,
                version: 1,
                configuration_error,
            }),
        })
    }

    pub fn in_memory(config: StoredProxyConfig) -> Arc<Self> {
        Arc::new(Self {
            path: None,
            state: RwLock::new(ProxyState {
                config,
                version: 1,
                configuration_error: false,
            }),
        })
    }

    pub fn default_in_memory() -> Arc<Self> {
        Self::in_memory(StoredProxyConfig::default())
    }

    pub fn snapshot(&self) -> (u64, StoredProxyConfig) {
        let guard = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        (guard.version, guard.config.clone())
    }

    pub fn mode(&self) -> ProxyMode {
        self.state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .config
            .mode
    }

    pub fn status(&self) -> Result<ProxyStatus> {
        let guard = self
            .state
            .read()
            .map_err(|_| "desktop-proxy-unavailable".to_owned())?;
        Ok(ProxyStatus {
            configuration: ProxyConfigurationView {
                mode: guard.config.mode,
                url: guard.config.url.clone(),
                username: guard.config.username.clone(),
                has_password: !guard.config.password.is_empty(),
                no_proxy: guard.config.no_proxy.clone(),
            },
            detected_env_proxy: detect_env_proxy_summary(),
            configuration_error: guard.configuration_error,
        })
    }

    pub fn configure(&self, input: ProxyConfigurationInput) -> Result<ProxyStatus> {
        let mut guard = self
            .state
            .write()
            .map_err(|_| "desktop-proxy-unavailable".to_owned())?;
        let next = resolve_input(input, &guard.config)?;
        // Validate that reqwest accepts the constructed proxy before persisting.
        if next.mode == ProxyMode::Custom {
            let _ = build_reqwest_proxy(&next)?;
        }
        if let Some(path) = &self.path {
            save_config(path, &next)?;
        }
        guard.config = next;
        guard.version = guard.version.saturating_add(1);
        guard.configuration_error = false;
        drop(guard);
        self.status()
    }

    pub fn apply_to_builder(&self, builder: ClientBuilder) -> Result<ClientBuilder> {
        let (_, config) = self.snapshot();
        apply_config_to_builder(&config, builder)
    }

    pub fn prepare_for_builder(&self) -> Result<PreparedProxy> {
        let (_, config) = self.snapshot();
        match config.mode {
            ProxyMode::System => Ok(PreparedProxy::System),
            ProxyMode::Direct => Ok(PreparedProxy::Direct),
            ProxyMode::Custom => Ok(PreparedProxy::Custom(build_reqwest_proxy(&config)?)),
        }
    }

    /// Configures proxy environment variables on a child process (`tokio::process::Command`).
    pub fn apply_to_command(&self, command: &mut tokio::process::Command) {
        let (_, config) = self.snapshot();
        match config.mode {
            ProxyMode::Direct => {
                // Caller already called env_clear(); ensure no proxy vars are propagated.
            }
            ProxyMode::System => {
                for name in [
                    "HTTPS_PROXY",
                    "HTTP_PROXY",
                    "ALL_PROXY",
                    "NO_PROXY",
                    "https_proxy",
                    "http_proxy",
                    "all_proxy",
                    "no_proxy",
                ] {
                    if let Some(value) = std::env::var_os(name) {
                        command.env(name, value);
                    }
                }
            }
            ProxyMode::Custom => {
                if let Some(proxy_url) = format_proxy_url_for_env(&config) {
                    command
                        .env("HTTPS_PROXY", &proxy_url)
                        .env("HTTP_PROXY", &proxy_url)
                        .env("ALL_PROXY", &proxy_url)
                        .env("https_proxy", &proxy_url)
                        .env("http_proxy", &proxy_url)
                        .env("all_proxy", &proxy_url);
                }
                let no_proxy = normalize_no_proxy_list(&config.no_proxy);
                if !no_proxy.is_empty() {
                    command
                        .env("NO_PROXY", &no_proxy)
                        .env("no_proxy", &no_proxy);
                }
            }
        }
    }
}

/// Reusable `reqwest::Client` cache that automatically invalidates when proxy settings change,
/// and refreshes periodically in `system` mode so OS proxy toggles take effect without restart.
pub struct ProxyClientCache {
    proxy: Arc<ProxyManager>,
    configure: Arc<dyn Fn(ClientBuilder) -> ClientBuilder + Send + Sync>,
    cached: Mutex<Option<(u64, ProxyMode, Instant, Client)>>,
}

impl ProxyClientCache {
    pub fn new<F>(proxy: Arc<ProxyManager>, configure: F) -> Self
    where
        F: Fn(ClientBuilder) -> ClientBuilder + Send + Sync + 'static,
    {
        Self {
            proxy,
            configure: Arc::new(configure),
            cached: Mutex::new(None),
        }
    }

    pub fn client(&self, error_code: &'static str) -> Result<Client> {
        let (version, config) = self.proxy.snapshot();
        let now = Instant::now();
        {
            let guard = self.cached.lock().map_err(|_| error_code.to_owned())?;
            if let Some((cached_ver, cached_mode, created_at, client)) = guard.as_ref() {
                let fresh = *cached_ver == version
                    && *cached_mode == config.mode
                    && (config.mode != ProxyMode::System
                        || now.duration_since(*created_at) < SYSTEM_CLIENT_TTL);
                if fresh {
                    return Ok(client.clone());
                }
            }
        }
        let builder = (self.configure)(Client::builder());
        let builder =
            apply_config_to_builder(&config, builder).map_err(|_| error_code.to_owned())?;
        let client = builder.build().map_err(|_| error_code.to_owned())?;
        if let Ok(mut guard) = self.cached.lock() {
            match guard.as_ref() {
                Some((cached_ver, _, _, newer)) if *cached_ver > version => {
                    return Ok(newer.clone());
                }
                Some((cached_ver, _, created_at, _))
                    if *cached_ver == version
                        && (config.mode != ProxyMode::System || *created_at >= now) => {}
                _ => {
                    *guard = Some((version, config.mode, now, client.clone()));
                }
            }
        }
        Ok(client)
    }
}

fn load_config(path: &Path) -> std::result::Result<StoredProxyConfig, ()> {
    if !path.exists() {
        return Ok(StoredProxyConfig::default());
    }
    if !std::fs::symlink_metadata(path)
        .map_err(|_| ())?
        .file_type()
        .is_file()
    {
        return Err(());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| ())?
        .take(MAX_CONFIG_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ())?;
    if bytes.len() as u64 > MAX_CONFIG_BYTES {
        return Err(());
    }
    let parsed: StoredProxyConfig = serde_json::from_slice(&bytes).map_err(|_| ())?;
    validate_stored_config(&parsed).map_err(|_| ())?;
    Ok(parsed)
}

fn save_config(path: &Path, config: &StoredProxyConfig) -> Result<()> {
    let parent = path.parent().ok_or("desktop-proxy-save-failed")?;
    #[cfg(windows)]
    let mut temporary = windows_permissions::create_restricted_temp(parent)
        .map_err(|_| "desktop-proxy-save-failed")?;
    #[cfg(not(windows))]
    let mut temporary = {
        let file =
            tempfile::NamedTempFile::new_in(parent).map_err(|_| "desktop-proxy-save-failed")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.as_file()
                .set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|_| "desktop-proxy-save-failed")?;
        }
        file
    };
    temporary
        .write_all(&serde_json::to_vec(config).map_err(|_| "desktop-proxy-save-failed")?)
        .map_err(|_| "desktop-proxy-save-failed")?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|_| "desktop-proxy-save-failed")?;
    temporary
        .persist(path)
        .map_err(|_| "desktop-proxy-save-failed")?;
    Ok(())
}

fn has_control_chars(value: &str) -> bool {
    value
        .bytes()
        .any(|b| b < 0x20 || b == 0x7f || b == b'\r' || b == b'\n')
}

pub fn validate_proxy_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URL_LEN {
        return Err("desktop-proxy-invalid-url".into());
    }
    if trimmed
        .bytes()
        .any(|b| b <= 0x20 || b == 0x7f || b == b'\r' || b == b'\n')
    {
        return Err("desktop-proxy-invalid-url".into());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "desktop-proxy-invalid-url")?;
    if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h") {
        return Err("desktop-proxy-invalid-scheme".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("desktop-proxy-embedded-credentials".into());
    }
    if parsed.host_str().is_none()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || (!parsed.path().is_empty() && parsed.path() != "/")
    {
        return Err("desktop-proxy-invalid-url".into());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}

fn validate_no_proxy(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.len() > MAX_NO_PROXY_LEN {
        return Err("desktop-proxy-invalid-no-proxy".into());
    }
    if trimmed
        .bytes()
        .any(|b| (b < 0x20 && b != b'\n' && b != b'\r' && b != b'\t') || b == 0x7f)
    {
        return Err("desktop-proxy-invalid-no-proxy".into());
    }
    Ok(normalize_no_proxy_list(trimmed))
}

fn normalize_no_proxy_list(raw: &str) -> String {
    raw.split([',', ';', '\n', '\r'])
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
}

fn validate_stored_config(config: &StoredProxyConfig) -> Result<()> {
    if config.username.len() > MAX_USERNAME_LEN || has_control_chars(&config.username) {
        return Err("desktop-proxy-invalid-credentials".into());
    }
    if config.password.len() > MAX_PASSWORD_LEN || has_control_chars(&config.password) {
        return Err("desktop-proxy-invalid-credentials".into());
    }
    if !config.no_proxy.trim().is_empty() {
        let _ = validate_no_proxy(&config.no_proxy)?;
    }
    if config.mode == ProxyMode::Custom || !config.url.trim().is_empty() {
        let _ = validate_proxy_url(&config.url)?;
    }
    Ok(())
}

fn resolve_input(
    input: ProxyConfigurationInput,
    current: &StoredProxyConfig,
) -> Result<StoredProxyConfig> {
    let url = if input.mode == ProxyMode::Custom {
        validate_proxy_url(&input.url)?
    } else if input.url.trim().is_empty() {
        String::new()
    } else {
        validate_proxy_url(&input.url)?
    };
    let username = input.username.trim().to_owned();
    if username.len() > MAX_USERNAME_LEN || has_control_chars(&username) {
        return Err("desktop-proxy-invalid-credentials".into());
    }
    let same_target = url == current.url && username == current.username;
    let password = if input.clear_password {
        String::new()
    } else if let Some(raw_pw) = input.password {
        if raw_pw.is_empty() {
            if same_target {
                current.password.clone()
            } else {
                String::new()
            }
        } else {
            if raw_pw.len() > MAX_PASSWORD_LEN || has_control_chars(&raw_pw) {
                return Err("desktop-proxy-invalid-credentials".into());
            }
            raw_pw
        }
    } else if same_target {
        current.password.clone()
    } else {
        String::new()
    };
    if !password.is_empty() && username.is_empty() {
        return Err("desktop-proxy-username-required".into());
    }
    let no_proxy = validate_no_proxy(&input.no_proxy)?;
    let resolved = StoredProxyConfig {
        mode: input.mode,
        url,
        username,
        password,
        no_proxy,
    };
    validate_stored_config(&resolved)?;
    Ok(resolved)
}

fn build_reqwest_proxy(config: &StoredProxyConfig) -> Result<Proxy> {
    let url = validate_proxy_url(&config.url)?;
    let mut proxy = Proxy::all(&url).map_err(|_| "desktop-proxy-invalid-url")?;
    if !config.username.is_empty() {
        proxy = proxy.basic_auth(&config.username, &config.password);
    }
    let no_proxy = normalize_no_proxy_list(&config.no_proxy);
    if !no_proxy.is_empty() {
        // reqwest::NoProxy expects comma-separated tokens without spaces around separators.
        let compact = no_proxy
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(",");
        proxy = proxy.no_proxy(NoProxy::from_string(&compact));
    }
    Ok(proxy)
}

fn apply_config_to_builder(
    config: &StoredProxyConfig,
    builder: ClientBuilder,
) -> Result<ClientBuilder> {
    match config.mode {
        ProxyMode::System => Ok(builder),
        ProxyMode::Direct => Ok(builder.no_proxy()),
        ProxyMode::Custom => Ok(builder.proxy(build_reqwest_proxy(config)?)),
    }
}

fn format_proxy_url_for_env(config: &StoredProxyConfig) -> Option<String> {
    let mut parsed = Url::parse(config.url.trim()).ok()?;
    if !config.username.is_empty() {
        parsed.set_username(&config.username).ok()?;
        if !config.password.is_empty() {
            parsed.set_password(Some(&config.password)).ok()?;
        }
    }
    Some(parsed.into())
}

fn redact_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut parsed = Url::parse(trimmed).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
    }
    parsed.set_query(None);
    parsed.set_fragment(None);
    Some(parsed.as_str().trim_end_matches('/').to_owned())
}

fn detect_env_proxy_summary() -> Option<String> {
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        if let Ok(value) = std::env::var(key)
            && let Some(clean) = redact_proxy_url(&value)
        {
            return Some(clean);
        }
    }
    None
}

fn validate_test_target_url(raw: Option<&str>) -> Result<String> {
    let candidate = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_TEST_URL);
    if candidate.len() > MAX_URL_LEN || has_control_chars(candidate) {
        return Err("desktop-proxy-invalid-test-url".into());
    }
    let parsed = Url::parse(candidate).map_err(|_| "desktop-proxy-invalid-test-url")?;
    let local = matches!(
        parsed.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    if !(parsed.scheme() == "https" || (parsed.scheme() == "http" && local))
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
    {
        return Err("desktop-proxy-invalid-test-url".into());
    }
    Ok(parsed.into())
}

fn map_test_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        return "desktop-proxy-test-timeout".into();
    }
    if err.is_connect() {
        return "desktop-proxy-test-connect-failed".into();
    }
    "desktop-proxy-test-failed".into()
}

pub async fn run_proxy_test(
    config: &StoredProxyConfig,
    target_url: &str,
) -> Result<ProxyTestResult> {
    let builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(15));
    let client = apply_config_to_builder(config, builder)?
        .build()
        .map_err(|_| "desktop-proxy-test-failed")?;
    let started = Instant::now();
    let response = client
        .head(target_url)
        .header("User-Agent", "Repeaty-Proxy-Check")
        .send()
        .await
        .map_err(map_test_error)?;
    let status = response.status().as_u16();
    if status == 407 {
        return Err("desktop-proxy-auth-required".into());
    }
    let latency_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
    Ok(ProxyTestResult {
        ok: (200..400).contains(&status),
        status,
        latency_ms,
        target_url: target_url.to_owned(),
        mode: config.mode,
    })
}

pub async fn test_connection(
    manager: &ProxyManager,
    input: Option<ProxyTestInput>,
) -> Result<ProxyTestResult> {
    let (_, current) = manager.snapshot();
    let (config, target_url) = match input {
        Some(payload) => {
            let cfg = match payload.configuration {
                Some(draft) => resolve_input(draft, &current)?,
                None => current,
            };
            let target = validate_test_target_url(payload.target_url.as_deref())?;
            (cfg, target)
        }
        None => (current, DEFAULT_TEST_URL.to_owned()),
    };
    run_proxy_test(&config, &target_url).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn validates_schemes_rejects_embedded_credentials_and_preserves_password_on_blank_update() {
        assert_eq!(
            validate_proxy_url("http://127.0.0.1:7890/").unwrap(),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            validate_proxy_url("socks5h://127.0.0.1:7891").unwrap(),
            "socks5h://127.0.0.1:7891"
        );
        assert_eq!(
            validate_proxy_url("socks5://[::1]:1080").unwrap(),
            "socks5://[::1]:1080"
        );
        assert_eq!(
            validate_proxy_url("https://proxy.example.com:8443").unwrap(),
            "https://proxy.example.com:8443"
        );
        assert_eq!(
            validate_proxy_url("ftp://127.0.0.1:21").unwrap_err(),
            "desktop-proxy-invalid-scheme"
        );
        assert_eq!(
            validate_proxy_url("http://alice:secret@127.0.0.1:7890").unwrap_err(),
            "desktop-proxy-embedded-credentials"
        );
        assert_eq!(
            validate_proxy_url("http://127.0.0.1:7890/path").unwrap_err(),
            "desktop-proxy-invalid-url"
        );

        let dir = tempfile::tempdir().unwrap();
        let manager = ProxyManager::new(dir.path());
        let saved = manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "http://127.0.0.1:7890".into(),
                username: "alice".into(),
                password: Some("s3cr3t".into()),
                clear_password: false,
                no_proxy: "localhost; 127.0.0.1\n::1".into(),
            })
            .unwrap();
        assert_eq!(saved.configuration.mode, ProxyMode::Custom);
        assert_eq!(saved.configuration.url, "http://127.0.0.1:7890");
        assert_eq!(saved.configuration.username, "alice");
        assert!(saved.configuration.has_password);
        assert_eq!(saved.configuration.no_proxy, "localhost, 127.0.0.1, ::1");

        // Blank password preserves previously stored password when URL and username match.
        let updated = manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "http://127.0.0.1:7890".into(),
                username: "alice".into(),
                password: Some(String::new()),
                clear_password: false,
                no_proxy: "localhost".into(),
            })
            .unwrap();
        assert!(updated.configuration.has_password);
        assert_eq!(manager.snapshot().1.password, "s3cr3t");

        // Reloading from disk recovers the saved configuration cleanly.
        let reopened = ProxyManager::new(dir.path());
        assert_eq!(reopened.snapshot().1.url, "http://127.0.0.1:7890");
        assert_eq!(reopened.snapshot().1.password, "s3cr3t");

        // Changing the proxy URL or username clears the stored password instead of leaking it.
        let different_url = resolve_input(
            ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "socks5h://127.0.0.1:7891".into(),
                username: "alice".into(),
                password: None,
                clear_password: false,
                no_proxy: "localhost".into(),
            },
            &manager.snapshot().1,
        )
        .unwrap();
        assert!(different_url.password.is_empty());

        let different_user = resolve_input(
            ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "http://127.0.0.1:7890".into(),
                username: "bob".into(),
                password: Some(String::new()),
                clear_password: false,
                no_proxy: "localhost".into(),
            },
            &manager.snapshot().1,
        )
        .unwrap();
        assert!(different_user.password.is_empty());

        let switched_url = manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "socks5h://127.0.0.1:7891".into(),
                username: "alice".into(),
                password: None,
                clear_password: false,
                no_proxy: "localhost".into(),
            })
            .unwrap();
        assert!(!switched_url.configuration.has_password);
        assert!(manager.snapshot().1.password.is_empty());

        // Re-setting a password and explicitly clearing it removes it.
        manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "socks5h://127.0.0.1:7891".into(),
                username: "alice".into(),
                password: Some("next-secret".into()),
                clear_password: false,
                no_proxy: "localhost".into(),
            })
            .unwrap();
        let cleared = manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: "socks5h://127.0.0.1:7891".into(),
                username: String::new(),
                password: None,
                clear_password: true,
                no_proxy: String::new(),
            })
            .unwrap();
        assert!(!cleared.configuration.has_password);
        assert!(manager.snapshot().1.password.is_empty());
    }

    #[test]
    fn custom_proxy_preparation_fails_closed_and_cache_rejects_stale_version_overwrite() {
        let invalid = ProxyManager::in_memory(StoredProxyConfig {
            mode: ProxyMode::Custom,
            url: "ftp://invalid.example:21".into(),
            ..StoredProxyConfig::default()
        });
        assert_eq!(
            invalid.prepare_for_builder().unwrap_err(),
            "desktop-proxy-invalid-scheme"
        );

        let manager = ProxyManager::default_in_memory();
        let cache = ProxyClientCache::new(manager.clone(), |b| b);
        let newer = Client::new();
        *cache.cached.lock().unwrap() = Some((99, ProxyMode::Direct, Instant::now(), newer));
        // Manager is still at version 1; calling client() must not clobber cached version 99.
        let _ = cache.client("err").unwrap();
        assert_eq!(cache.cached.lock().unwrap().as_ref().unwrap().0, 99);
    }

    #[test]
    fn corrupt_proxy_config_falls_back_to_system_without_destroying_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("network-proxy.json");
        std::fs::write(&file, "{broken json").unwrap();
        let manager = ProxyManager::new(dir.path());
        let status = manager.status().unwrap();
        assert!(status.configuration_error);
        assert_eq!(status.configuration.mode, ProxyMode::System);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{broken json");
    }

    #[tokio::test]
    async fn custom_proxy_routes_http_requests_with_auth_and_rebuilds_cached_client_on_mode_change()
    {
        let proxy_hits = Arc::new(AtomicUsize::new(0));
        let seen_auth = Arc::new(Mutex::new(String::new()));
        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_addr = proxy_listener.local_addr().unwrap();

        let hits_clone = proxy_hits.clone();
        let auth_clone = seen_auth.clone();
        let proxy_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = proxy_listener.accept().await else {
                    break;
                };
                let hits = hits_clone.clone();
                let auth = auth_clone.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    hits.fetch_add(1, Ordering::SeqCst);
                    for line in req.lines() {
                        if line
                            .to_ascii_lowercase()
                            .starts_with("proxy-authorization:")
                        {
                            *auth.lock().unwrap() = line.trim().to_owned();
                        }
                    }
                    let _ = socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\nvia-proxy!")
                        .await;
                });
            }
        });

        let origin_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin_addr = origin_listener.local_addr().unwrap();
        let origin_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = origin_listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 2048];
                    let _ = socket.read(&mut buf).await;
                    let _ = socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\nvia-direct!")
                        .await;
                });
            }
        });

        let manager = ProxyManager::default_in_memory();
        let cache = ProxyClientCache::new(manager.clone(), |b| {
            b.redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(5))
        });

        // 1. Custom HTTP proxy (noProxy empty so even 127.0.0.1 goes through proxy)
        manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: format!("http://{proxy_addr}"),
                username: "repeaty".into(),
                password: Some("pass123".into()),
                clear_password: false,
                no_proxy: String::new(),
            })
            .unwrap();

        let body = cache
            .client("err")
            .unwrap()
            .get(format!("http://{origin_addr}/check"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, "via-proxy!");
        assert_eq!(proxy_hits.load(Ordering::SeqCst), 1);
        assert!(
            seen_auth
                .lock()
                .unwrap()
                .contains("Basic cmVwZWF0eTpwYXNzMTIz")
        );

        // 2. Switching noProxy to bypass 127.0.0.1 immediately hits origin directly
        manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Custom,
                url: format!("http://{proxy_addr}"),
                username: "repeaty".into(),
                password: None,
                clear_password: false,
                no_proxy: "127.0.0.1, localhost".into(),
            })
            .unwrap();
        let body = cache
            .client("err")
            .unwrap()
            .get(format!("http://{origin_addr}/check"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, "via-direct!");
        assert_eq!(proxy_hits.load(Ordering::SeqCst), 1);

        // 3. Switching to Direct mode also bypasses proxy immediately
        manager
            .configure(ProxyConfigurationInput {
                mode: ProxyMode::Direct,
                url: format!("http://{proxy_addr}"),
                username: "repeaty".into(),
                password: None,
                clear_password: false,
                no_proxy: String::new(),
            })
            .unwrap();
        let body = cache
            .client("err")
            .unwrap()
            .get(format!("http://{origin_addr}/check"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, "via-direct!");
        assert_eq!(proxy_hits.load(Ordering::SeqCst), 1);

        proxy_task.abort();
        origin_task.abort();
    }

    #[tokio::test]
    async fn proxy_test_reports_success_and_maps_407_authentication_errors() {
        let ok_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ok_addr = ok_listener.local_addr().unwrap();
        let ok_task = tokio::spawn(async move {
            let (mut socket, _) = ok_listener.accept().await.unwrap();
            let mut buf = vec![0u8; 2048];
            let _ = socket.read(&mut buf).await;
            let _ = socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
        });

        let auth_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let auth_addr = auth_listener.local_addr().unwrap();
        let auth_task = tokio::spawn(async move {
            let (mut socket, _) = auth_listener.accept().await.unwrap();
            let mut buf = vec![0u8; 2048];
            let _ = socket.read(&mut buf).await;
            let _ = socket
                .write_all(
                    b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await;
        });

        let ok_cfg = StoredProxyConfig {
            mode: ProxyMode::Custom,
            url: format!("http://{ok_addr}"),
            username: String::new(),
            password: String::new(),
            no_proxy: String::new(),
        };
        let res = run_proxy_test(&ok_cfg, "http://127.0.0.1:9/")
            .await
            .unwrap();
        assert!(res.ok);
        assert_eq!(res.status, 200);
        assert_eq!(res.mode, ProxyMode::Custom);

        let auth_cfg = StoredProxyConfig {
            mode: ProxyMode::Custom,
            url: format!("http://{auth_addr}"),
            username: String::new(),
            password: String::new(),
            no_proxy: String::new(),
        };
        let err = run_proxy_test(&auth_cfg, "http://127.0.0.1:9/")
            .await
            .unwrap_err();
        assert_eq!(err, "desktop-proxy-auth-required");

        ok_task.abort();
        auth_task.abort();
    }
}
