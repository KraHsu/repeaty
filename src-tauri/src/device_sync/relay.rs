//! Bounded HTTPS client for the Repeaty public sync relay protocol (v2).
use super::{Result, crypto, identity::RelayGroup};
use crate::proxy::{ProxyClientCache, ProxyManager};
use reqwest::{Method, StatusCode, redirect};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;
use url::{Host, Url};

pub(super) const PROTOCOL_VERSION: u32 = 2;
pub(super) const MAX_RELAY_URL_LEN: usize = 2048;
pub(super) const MAX_TOKEN_LEN: usize = 512;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_SMALL_RESPONSE: usize = 1024 * 1024;
const MAX_BATCH_RESPONSE: usize = 16 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct EncryptedEventEnvelope {
    pub device_id: String,
    pub sequence: u64,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HealthResponse {
    pub protocol: u32,
    pub status: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GroupStatusResponse {
    pub protocol: u32,
    pub group_id: String,
    pub received_clock: Value,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PushEventsResponse {
    pub received_clock: Value,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PullEventsResponse {
    pub events: Vec<EncryptedEventEnvelope>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelayObjectEntry {
    pub object_key: String,
    pub meta_nonce: String,
    pub meta_ciphertext: String,
    pub complete: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelayObjectListResponse {
    pub chunk_size: u64,
    pub objects: Vec<RelayObjectEntry>,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InitObjectRequest<'a> {
    pub meta_nonce: &'a str,
    pub meta_ciphertext: &'a str,
    pub chunk_size: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelayObjectProgressResponse {
    pub complete: bool,
    pub received: Vec<u64>,
    pub chunk_size: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EncryptedChunkPayload {
    pub offset: u64,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelayObjectFinishResponse {
    pub complete: bool,
}

/// Validates and normalizes a public relay URL.
/// Requires HTTPS for all remote hosts; allows HTTP only for explicit loopback hosts for local development/testing.
pub(super) fn validate_relay_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_RELAY_URL_LEN {
        return Err("sync-invalid-relay-url".into());
    }
    let Some(sep) = trimmed.find("://") else {
        return Err("sync-invalid-relay-url".into());
    };
    let scheme_prefix = &trimmed[..sep];
    if !scheme_prefix.eq_ignore_ascii_case("https") && !scheme_prefix.eq_ignore_ascii_case("http") {
        return Err("sync-invalid-relay-url".into());
    }
    if trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || (c as u32) < 0x20 || c == '\x7f')
    {
        return Err("sync-invalid-relay-url".into());
    }
    let authority = trimmed[sep + 3..].split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("sync-invalid-relay-url".into());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "sync-invalid-relay-url")?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("sync-invalid-relay-url".into());
    }
    let host = parsed.host().ok_or("sync-invalid-relay-url")?;
    let is_loopback = match host {
        Host::Domain(domain) => domain.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => ip == std::net::Ipv4Addr::LOCALHOST,
        Host::Ipv6(ip) => ip == std::net::Ipv6Addr::LOCALHOST,
    };
    match parsed.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        _ => return Err("sync-invalid-relay-url".into()),
    }
    let normalized = parsed.as_str().trim_end_matches('/').to_owned();
    Ok(normalized)
}

pub(super) fn validate_access_token(token: &str) -> Result<String> {
    let trimmed = token.trim();
    if trimmed.len() > MAX_TOKEN_LEN || trimmed.bytes().any(|b| !(0x21..0x7f).contains(&b)) {
        return Err("sync-invalid-token".into());
    }
    Ok(trimmed.to_owned())
}

#[derive(Clone)]
pub(super) struct RelayClient {
    clients: Arc<ProxyClientCache>,
}

impl RelayClient {
    pub(super) fn new(proxy: Arc<ProxyManager>) -> Result<Self> {
        let clients = Arc::new(ProxyClientCache::new(proxy, |builder| {
            builder
                .redirect(redirect::Policy::none())
                .connect_timeout(CONNECT_TIMEOUT)
                .timeout(REQUEST_TIMEOUT)
        }));
        let _ = clients.client("sync-relay-unavailable")?;
        Ok(Self { clients })
    }

    pub(super) async fn health(
        &self,
        relay_url: &str,
        access_token: &str,
        cancel: &CancellationToken,
    ) -> Result<HealthResponse> {
        let base = validate_relay_url(relay_url)?;
        let url = format!("{base}/v1/health");
        let http = self.clients.client("sync-relay-unavailable")?;
        let mut req = http
            .request(Method::GET, &url)
            .header("X-Repeaty-Protocol", PROTOCOL_VERSION.to_string());
        if !access_token.is_empty() {
            req = req.bearer_auth(access_token);
        }
        let body: HealthResponse = self.send_json(req, MAX_SMALL_RESPONSE, cancel).await?;
        if body.protocol != PROTOCOL_VERSION {
            return Err("sync-protocol-incompatible".into());
        }
        if body.status != "ok" {
            return Err("sync-relay-unavailable".into());
        }
        Ok(body)
    }

    pub(super) async fn group_status(
        &self,
        group: &RelayGroup,
        device_id: &str,
        cancel: &CancellationToken,
    ) -> Result<GroupStatusResponse> {
        let url = format!("{}/v1/groups/{}/status", group.relay_url, group.group_id);
        let req = self.group_request(Method::GET, &url, group, device_id)?;
        let body: GroupStatusResponse = self.send_json(req, MAX_SMALL_RESPONSE, cancel).await?;
        if body.protocol != PROTOCOL_VERSION {
            return Err("sync-protocol-incompatible".into());
        }
        if body.group_id != group.group_id {
            return Err("sync-wrong-group".into());
        }
        Ok(body)
    }

    pub(super) async fn push_events(
        &self,
        group: &RelayGroup,
        device_id: &str,
        events: &[EncryptedEventEnvelope],
        cancel: &CancellationToken,
    ) -> Result<PushEventsResponse> {
        let url = format!("{}/v1/groups/{}/events", group.relay_url, group.group_id);
        let req = self
            .group_request(Method::POST, &url, group, device_id)?
            .json(&json!({ "events": events }));
        self.send_json(req, MAX_SMALL_RESPONSE, cancel).await
    }

    pub(super) async fn pull_events(
        &self,
        group: &RelayGroup,
        device_id: &str,
        clock: &Value,
        limit: usize,
        cancel: &CancellationToken,
    ) -> Result<PullEventsResponse> {
        let url = format!(
            "{}/v1/groups/{}/events/pull",
            group.relay_url, group.group_id
        );
        let req = self
            .group_request(Method::POST, &url, group, device_id)?
            .json(&json!({ "clock": clock, "limit": limit }));
        self.send_json(req, MAX_BATCH_RESPONSE, cancel).await
    }

    pub(super) async fn list_objects(
        &self,
        group: &RelayGroup,
        device_id: &str,
        cancel: &CancellationToken,
    ) -> Result<RelayObjectListResponse> {
        let mut all_objects = Vec::new();
        let mut cursor: Option<String> = None;
        let mut chunk_size = None;
        for _ in 0..200 {
            let url = match &cursor {
                Some(c) => format!(
                    "{}/v1/groups/{}/objects?cursor={c}",
                    group.relay_url, group.group_id
                ),
                None => format!("{}/v1/groups/{}/objects", group.relay_url, group.group_id),
            };
            let req = self.group_request(Method::GET, &url, group, device_id)?;
            let page: RelayObjectListResponse =
                self.send_json(req, MAX_BATCH_RESPONSE, cancel).await?;
            match chunk_size {
                None => chunk_size = Some(page.chunk_size),
                Some(prev) if prev != page.chunk_size => {
                    return Err("sync-invalid-message".into());
                }
                _ => {}
            }
            all_objects.extend(page.objects);
            match page.next_cursor {
                Some(next) if !next.is_empty() => {
                    if cursor.as_ref().is_some_and(|prev| next <= *prev) {
                        return Err("sync-invalid-message".into());
                    }
                    cursor = Some(next);
                }
                _ => {
                    return Ok(RelayObjectListResponse {
                        chunk_size: chunk_size.unwrap_or(0),
                        objects: all_objects,
                        next_cursor: None,
                    });
                }
            }
        }
        Err("sync-message-limit".into())
    }

    pub(super) async fn init_object(
        &self,
        group: &RelayGroup,
        device_id: &str,
        object_key: &str,
        payload: &InitObjectRequest<'_>,
        cancel: &CancellationToken,
    ) -> Result<RelayObjectProgressResponse> {
        let url = format!(
            "{}/v1/groups/{}/objects/{object_key}/init",
            group.relay_url, group.group_id
        );
        let req = self
            .group_request(Method::POST, &url, group, device_id)?
            .json(payload);
        self.send_json(req, MAX_SMALL_RESPONSE, cancel).await
    }

    pub(super) async fn put_chunk(
        &self,
        group: &RelayGroup,
        device_id: &str,
        object_key: &str,
        payload: &EncryptedChunkPayload,
        cancel: &CancellationToken,
    ) -> Result<RelayObjectProgressResponse> {
        let url = format!(
            "{}/v1/groups/{}/objects/{object_key}/chunks/{}",
            group.relay_url, group.group_id, payload.offset
        );
        let req = self
            .group_request(Method::PUT, &url, group, device_id)?
            .json(payload);
        self.send_json(req, MAX_SMALL_RESPONSE, cancel).await
    }

    pub(super) async fn get_chunk(
        &self,
        group: &RelayGroup,
        device_id: &str,
        object_key: &str,
        offset: u64,
        cancel: &CancellationToken,
    ) -> Result<EncryptedChunkPayload> {
        let url = format!(
            "{}/v1/groups/{}/objects/{object_key}/chunks/{offset}",
            group.relay_url, group.group_id
        );
        let req = self.group_request(Method::GET, &url, group, device_id)?;
        self.send_json(req, MAX_SMALL_RESPONSE, cancel).await
    }

    pub(super) async fn finish_object(
        &self,
        group: &RelayGroup,
        device_id: &str,
        object_key: &str,
        chunk_count: u64,
        cancel: &CancellationToken,
    ) -> Result<RelayObjectFinishResponse> {
        let url = format!(
            "{}/v1/groups/{}/objects/{object_key}/finish",
            group.relay_url, group.group_id
        );
        let req = self
            .group_request(Method::POST, &url, group, device_id)?
            .json(&json!({ "chunkCount": chunk_count }));
        self.send_json(req, MAX_SMALL_RESPONSE, cancel).await
    }

    fn group_request(
        &self,
        method: Method,
        url: &str,
        group: &RelayGroup,
        device_id: &str,
    ) -> Result<reqwest::RequestBuilder> {
        let auth = crypto::derive_auth_token(&group.group_key, &group.group_id);
        let http = self.clients.client("sync-relay-unavailable")?;
        let mut req = http
            .request(method, url)
            .header("X-Repeaty-Protocol", PROTOCOL_VERSION.to_string())
            .header("X-Repeaty-Group-Auth", auth)
            .header("X-Repeaty-Device-Id", device_id);
        if !group.access_token.is_empty() {
            req = req.bearer_auth(&group.access_token);
        }
        Ok(req)
    }

    async fn send_json<T: DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
        limit: usize,
        cancel: &CancellationToken,
    ) -> Result<T> {
        let response = tokio::select! {
            _ = cancel.cancelled() => return Err("sync-cancelled".into()),
            result = request.send() => result.map_err(map_reqwest_error)?,
        };
        let status = response.status();
        if !status.is_success() {
            return Err(map_status(status));
        }
        if let Some(len) = response.content_length()
            && len as usize > limit
        {
            return Err("sync-message-limit".into());
        }
        let mut bytes = Vec::new();
        let mut response = response;
        loop {
            let chunk = tokio::select! {
                _ = cancel.cancelled() => return Err("sync-cancelled".into()),
                next = response.chunk() => next.map_err(map_reqwest_error)?,
            };
            let Some(chunk) = chunk else { break };
            if bytes.len().saturating_add(chunk.len()) > limit {
                return Err("sync-message-limit".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| "sync-invalid-message".into())
    }
}

fn map_reqwest_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "sync-timeout".into()
    } else if err.is_connect() {
        "sync-unreachable".into()
    } else {
        "sync-disconnected".into()
    }
}

fn map_status(status: StatusCode) -> String {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "sync-authentication-failed".into(),
        StatusCode::CONFLICT => "sync-equivocation".into(),
        StatusCode::PAYLOAD_TOO_LARGE => "sync-message-limit".into(),
        StatusCode::TOO_MANY_REQUESTS => "sync-rate-limited".into(),
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => "sync-invalid-message".into(),
        StatusCode::NOT_FOUND => "sync-relay-unavailable".into(),
        s if s.is_server_error() => "sync-relay-unavailable".into(),
        _ => "sync-relay-unavailable".into(),
    }
}
