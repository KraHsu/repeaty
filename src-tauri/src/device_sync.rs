//! Public Relay E2EE Store-and-Forward Sync service.
//! Device keys and group secrets live strictly in app_data_dir; the relay only sees opaque ciphertexts.
#[path = "device_sync/crypto.rs"]
mod crypto;
#[path = "device_sync/identity.rs"]
mod identity;
#[path = "device_sync/relay.rs"]
mod relay;

use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
pub(crate) use identity::RelayGroup;
#[cfg(windows)]
pub(crate) use identity::restrict_owner_only;
use identity::{Identity, Store};
use relay::{
    EncryptedChunkPayload, EncryptedEventEnvelope, InitObjectRequest, PROTOCOL_VERSION, RelayClient,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    path::Path,
    sync::{Arc, Mutex},
};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

pub type Result<T> = std::result::Result<T, String>;

pub const CHUNK_SIZE: u64 = 256 * 1024;
const MAX_EVENT_BATCH: usize = 256;
const MAX_DOCUMENT_OBJECT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TEXT_MEDIA_BYTES: u64 = 1024 * 1024;
const MAX_MEDIA_OBJECT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_OBJECT_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ERRORS: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scope {
    pub token: String,
    pub workspace_id: String,
    pub group_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Invitation {
    pub version: u32,
    pub group_id: String,
    pub relay_url: String,
    pub group_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ObjectMeta {
    kind: String,
    id: String,
    mime: String,
    hash: String,
    size: u64,
}

#[derive(Clone)]
struct Context {
    scope: Scope,
    epoch: String,
    cancel: CancellationToken,
}

struct State {
    store: Store,
    scope: Option<Scope>,
    epoch: String,
    operations: CancellationToken,
    paused: bool,
    errors: VecDeque<String>,
}

pub struct SyncService {
    identity: Identity,
    relay: RelayClient,
    state: Mutex<State>,
    outgoing: Arc<Semaphore>,
}

fn same_relay_origin(left: &str, right: &str) -> bool {
    match (url::Url::parse(left), url::Url::parse(right)) {
        (Ok(a), Ok(b)) => a.origin() == b.origin(),
        _ => false,
    }
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub(crate) fn group_valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn device_id_valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn hash_valid(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn decode_group_key(encoded: &str) -> Result<[u8; 32]> {
    if encoded.len() != 43 {
        return Err("sync-invalid-invitation".into());
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| "sync-invalid-invitation")?;
    bytes
        .try_into()
        .map_err(|_| "sync-invalid-invitation".into())
}

fn is_allowed_media_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png"
            | "image/jpeg"
            | "image/webp"
            | "image/gif"
            | "text/markdown"
            | "text/plain"
            | "text/html"
            | "application/pdf"
            | "application/epub+zip"
            | "application/json"
            | "application/octet-stream"
            | "audio/mpeg"
            | "audio/ogg"
            | "audio/mp4"
            | "audio/webm"
            | "audio/flac"
            | "audio/aac"
            | "audio/wav"
            | "audio/x-wav"
    )
}

impl ObjectMeta {
    fn validate(&self) -> Result<()> {
        if !hash_valid(&self.hash) || self.id.is_empty() || self.id.encode_utf16().count() > 150 {
            return Err("sync-invalid-object".into());
        }
        let limit = match self.kind.as_str() {
            "document" if self.mime == "text/markdown" && self.id == self.hash => {
                MAX_DOCUMENT_OBJECT_BYTES
            }
            "media" => {
                if self.size == 0 || !is_allowed_media_mime(&self.mime) {
                    return Err("sync-invalid-object".into());
                }
                if matches!(
                    self.mime.as_str(),
                    "application/pdf"
                        | "application/epub+zip"
                        | "text/html"
                        | "application/octet-stream"
                ) {
                    MAX_OBJECT_BYTES
                } else if self.mime.starts_with("text/") {
                    MAX_TEXT_MEDIA_BYTES
                } else {
                    MAX_MEDIA_OBJECT_BYTES
                }
            }
            _ => return Err("sync-invalid-object".into()),
        };
        if self.size > limit {
            return Err("sync-invalid-object".into());
        }
        Ok(())
    }
}

fn parse_object_meta(value: &Value) -> Result<ObjectMeta> {
    let meta: ObjectMeta =
        serde_json::from_value(value.clone()).map_err(|_| "sync-invalid-object")?;
    meta.validate()?;
    Ok(meta)
}

fn public_error(code: &str) -> String {
    match code {
        "sync-unavailable"
        | "sync-not-enabled"
        | "sync-workspace-changed"
        | "sync-paused"
        | "sync-cancelled"
        | "sync-timeout"
        | "sync-busy"
        | "sync-invalid-message"
        | "sync-message-limit"
        | "sync-protocol-incompatible"
        | "sync-incompatible"
        | "sync-authentication-failed"
        | "sync-unreachable"
        | "sync-disconnected"
        | "sync-relay-required"
        | "sync-invalid-relay-url"
        | "sync-invalid-token"
        | "sync-relay-unavailable"
        | "sync-rate-limited"
        | "sync-equivocation"
        | "sync-decryption-failed"
        | "sync-crypto-error"
        | "sync-invalid-invitation"
        | "sync-already-grouped"
        | "sync-wrong-group"
        | "sync-storage-error"
        | "sync-disk-full"
        | "sync-hash-mismatch"
        | "sync-invalid-object"
        | "sync-object-missing"
        | "sync-object-limit"
        | "sync-object-incomplete"
        | "sync-object-conflict"
        | "sync-unsafe-object"
        | "sync-conflict"
        | "sync-invalid-data"
        | "sync-identity-error"
        | "sync-invalid-group"
        | "sync-invalid-method" => code.into(),
        _ => "sync-operation-failed".into(),
    }
}

impl State {
    fn current(&self, context: &Context) -> Result<()> {
        if self.scope.as_ref() != Some(&context.scope) || self.epoch != context.epoch {
            return Err("sync-workspace-changed".into());
        }
        if context.cancel.is_cancelled() {
            return Err("sync-cancelled".into());
        }
        if self.paused {
            return Err("sync-paused".into());
        }
        Ok(())
    }

    fn cancel_operations(&mut self) {
        self.operations.cancel();
        self.operations = CancellationToken::new();
    }
}

impl SyncService {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn new(directory: &Path) -> Result<Arc<Self>> {
        Self::new_with_proxy(directory, crate::proxy::ProxyManager::default_in_memory())
    }

    pub fn new_with_proxy(
        directory: &Path,
        proxy: Arc<crate::proxy::ProxyManager>,
    ) -> Result<Arc<Self>> {
        let (store, identity) = Store::open(directory)?;
        let relay = RelayClient::new(proxy)?;
        Ok(Arc::new(Self {
            identity,
            relay,
            outgoing: Arc::new(Semaphore::new(8)),
            state: Mutex::new(State {
                store,
                scope: None,
                epoch: id(),
                operations: CancellationToken::new(),
                paused: false,
                errors: VecDeque::new(),
            }),
        }))
    }

    pub fn device_id(&self) -> &str {
        &self.identity.id
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, State>> {
        self.state.lock().map_err(|_| "sync-unavailable".into())
    }

    fn current(&self, context: &Context) -> Result<()> {
        self.lock()?.current(context)
    }

    fn record(&self, context: &Context, code: &str) {
        if let Ok(mut state) = self.lock() {
            if state.scope.as_ref() != Some(&context.scope) || state.epoch != context.epoch {
                return;
            }
            let code = public_error(code);
            if state.errors.back() != Some(&code) {
                state.errors.push_back(code);
            }
            while state.errors.len() > MAX_ERRORS {
                state.errors.pop_front();
            }
        }
    }

    pub fn activate(&self, scope: Scope) -> Result<Value> {
        if scope.token.is_empty()
            || scope.token.len() > 256
            || scope.workspace_id.is_empty()
            || scope.workspace_id.len() > 256
            || !group_valid(&scope.group_id)
        {
            return Err("sync-invalid-data".into());
        }
        {
            let mut state = self.lock()?;
            if state.scope.as_ref() != Some(&scope) {
                state.cancel_operations();
                state.scope = Some(scope);
                state.epoch = id();
                state.paused = false;
                state.errors.clear();
            }
        }
        self.status()
    }

    pub fn deactivate(&self) {
        if let Ok(mut state) = self.lock() {
            state.cancel_operations();
            state.scope = None;
            state.epoch = id();
            state.paused = false;
            state.errors.clear();
        }
    }

    pub fn status(&self) -> Result<Value> {
        let state = self.lock()?;
        let group_id = state.scope.as_ref().map(|s| s.group_id.clone());
        let record = match &state.scope {
            Some(scope) => state.store.group(&scope.workspace_id, &scope.group_id)?,
            None => None,
        };
        let enabled = record.is_some();
        let relay_url = record
            .as_ref()
            .filter(|g| !g.relay_url.is_empty())
            .map(|g| g.relay_url.clone());
        let has_access_token = record.as_ref().is_some_and(|g| !g.access_token.is_empty());
        Ok(json!({
            "protocol": PROTOCOL_VERSION,
            "mode": "public-relay",
            "deviceId": self.identity.id,
            "enabled": enabled,
            "paused": state.paused,
            "group": group_id,
            "relayUrl": relay_url,
            "hasAccessToken": has_access_token,
            "errors": state.errors,
        }))
    }

    /// Diagnostics deliberately omit deviceId, groupId, relayUrl, groupKey, accessToken, and study content.
    pub fn diagnostics(&self) -> Result<Value> {
        let state = self.lock()?;
        let record = match &state.scope {
            Some(scope) => state.store.group(&scope.workspace_id, &scope.group_id)?,
            None => None,
        };
        let enabled = record.is_some();
        let relay_configured = record.as_ref().is_some_and(|g| !g.relay_url.is_empty());
        let has_access_token = record.as_ref().is_some_and(|g| !g.access_token.is_empty());
        Ok(json!({
            "protocol": PROTOCOL_VERSION,
            "mode": "public-relay",
            "enabled": enabled,
            "paused": state.paused,
            "relayConfigured": relay_configured,
            "hasAccessToken": has_access_token,
            "errors": state.errors,
        }))
    }

    pub fn validate_start_inputs(
        group_id: &str,
        relay_url: Option<&str>,
        access_token: Option<&str>,
    ) -> Result<(Option<String>, Option<String>)> {
        if !group_valid(group_id) {
            return Err("sync-invalid-group".into());
        }
        let validated_url = match relay_url {
            Some(raw) if !raw.trim().is_empty() => Some(relay::validate_relay_url(raw)?),
            _ => None,
        };
        let validated_token = match access_token {
            Some(raw) => {
                let token = relay::validate_access_token(raw)?;
                (!token.is_empty()).then_some(token)
            }
            None => None,
        };
        Ok((validated_url, validated_token))
    }

    pub fn start_group(
        &self,
        scope: Scope,
        relay_url: Option<String>,
        access_token: Option<String>,
    ) -> Result<Value> {
        if scope.token.is_empty()
            || scope.token.len() > 256
            || scope.workspace_id.is_empty()
            || scope.workspace_id.len() > 256
            || !group_valid(&scope.group_id)
        {
            return Err("sync-invalid-data".into());
        }
        let validated_url = match relay_url {
            Some(ref raw) if !raw.trim().is_empty() => Some(relay::validate_relay_url(raw)?),
            _ => None,
        };
        let validated_token = match access_token {
            Some(ref raw) => {
                let token = relay::validate_access_token(raw)?;
                (!token.is_empty()).then_some(token)
            }
            None => None,
        };
        {
            let mut state = self.lock()?;
            let group = match state.store.group(&scope.workspace_id, &scope.group_id)? {
                Some(mut existing) => {
                    let origin_changed = validated_url.as_deref().is_some_and(|url| {
                        !existing.relay_url.is_empty()
                            && !same_relay_origin(&existing.relay_url, url)
                    });
                    if let Some(url) = validated_url {
                        existing.relay_url = url;
                    }
                    if let Some(token) = validated_token {
                        existing.access_token = token;
                    } else if origin_changed {
                        existing.access_token.clear();
                    }
                    existing
                }
                None => RelayGroup {
                    group_id: scope.group_id.clone(),
                    relay_url: validated_url.unwrap_or_default(),
                    group_key: crypto::generate_group_key()?,
                    access_token: validated_token.unwrap_or_default(),
                },
            };
            state.store.save_group(&scope.workspace_id, &group)?;
            if state.scope.as_ref() != Some(&scope) {
                state.cancel_operations();
                state.scope = Some(scope);
                state.epoch = id();
                state.paused = false;
                state.errors.clear();
            }
        }
        self.status()
    }

    pub fn validate_configure_inputs(
        relay_url: &str,
        access_token: Option<&str>,
        clear_access_token: bool,
    ) -> Result<(String, Option<String>)> {
        let validated_url = relay::validate_relay_url(relay_url)?;
        let validated_token = if clear_access_token {
            None
        } else {
            match access_token {
                Some(raw) => {
                    let token = relay::validate_access_token(raw)?;
                    (!token.is_empty()).then_some(token)
                }
                None => None,
            }
        };
        Ok((validated_url, validated_token))
    }

    pub fn configure_group(
        &self,
        expected: Scope,
        relay_url: &str,
        access_token: Option<&str>,
        clear_access_token: bool,
    ) -> Result<Value> {
        let (validated_url, validated_token) =
            Self::validate_configure_inputs(relay_url, access_token, clear_access_token)?;
        {
            let mut state = self.lock()?;
            if state.scope.as_ref() != Some(&expected) {
                return Err("sync-workspace-changed".into());
            }
            let mut group = state
                .store
                .group(&expected.workspace_id, &expected.group_id)?
                .ok_or("sync-not-enabled")?;
            let origin_changed =
                !group.relay_url.is_empty() && !same_relay_origin(&group.relay_url, &validated_url);
            group.relay_url = validated_url;
            if clear_access_token {
                group.access_token.clear();
            } else if let Some(token) = validated_token {
                group.access_token = token;
            } else if origin_changed {
                group.access_token.clear();
            }
            state.store.save_group(&expected.workspace_id, &group)?;
            state.cancel_operations();
            state.errors.clear();
        }
        self.status()
    }

    pub(crate) fn validate_invitation(invitation: Invitation) -> Result<RelayGroup> {
        if invitation.version != PROTOCOL_VERSION {
            return Err("sync-protocol-incompatible".into());
        }
        if !group_valid(&invitation.group_id) {
            return Err("sync-invalid-invitation".into());
        }
        let relay_url = relay::validate_relay_url(&invitation.relay_url)?;
        let group_key = decode_group_key(&invitation.group_key)?;
        let access_token = match invitation.access_token.as_deref() {
            Some(raw) => relay::validate_access_token(raw)?,
            None => String::new(),
        };
        Ok(RelayGroup {
            group_id: invitation.group_id,
            relay_url,
            group_key,
            access_token,
        })
    }

    pub(crate) fn join_group(&self, scope: Scope, group: RelayGroup) -> Result<Value> {
        if scope.token.is_empty()
            || scope.token.len() > 256
            || scope.workspace_id.is_empty()
            || scope.workspace_id.len() > 256
            || !group_valid(&scope.group_id)
            || scope.group_id != group.group_id
        {
            return Err("sync-invalid-data".into());
        }
        {
            let mut state = self.lock()?;
            state.store.save_group(&scope.workspace_id, &group)?;
            state.cancel_operations();
            state.scope = Some(scope);
            state.epoch = id();
            state.paused = false;
            state.errors.clear();
        }
        self.status()
    }

    pub fn leave_group(&self, workspace_id: &str, group_id: &str) -> Result<()> {
        let mut state = self.lock()?;
        state.store.remove_group(workspace_id, group_id)?;
        state.cancel_operations();
        state.scope = None;
        state.epoch = id();
        state.paused = false;
        state.errors.clear();
        Ok(())
    }

    pub fn invite(&self) -> Result<Invitation> {
        let state = self.lock()?;
        if state.paused {
            return Err("sync-paused".into());
        }
        let scope = state.scope.as_ref().ok_or("sync-not-enabled")?;
        let group = state
            .store
            .group(&scope.workspace_id, &scope.group_id)?
            .ok_or("sync-not-enabled")?;
        if group.relay_url.is_empty() {
            return Err("sync-relay-required".into());
        }
        Ok(Invitation {
            version: PROTOCOL_VERSION,
            group_id: group.group_id.clone(),
            relay_url: group.relay_url.clone(),
            group_key: URL_SAFE_NO_PAD.encode(group.group_key),
            access_token: (!group.access_token.is_empty()).then(|| group.access_token.clone()),
        })
    }

    pub fn pause(&self, paused: bool) -> Result<Value> {
        {
            let mut state = self.lock()?;
            state.cancel_operations();
            state.paused = paused;
        }
        self.status()
    }

    pub fn cancel(&self) -> Result<Value> {
        self.lock()?.cancel_operations();
        self.status()
    }

    pub async fn check_relay(
        &self,
        relay_url: Option<&str>,
        access_token: Option<&str>,
        clear_access_token: bool,
    ) -> Result<Value> {
        let (url, token, cancel) = {
            let state = self.lock()?;
            let stored = match &state.scope {
                Some(scope) => state.store.group(&scope.workspace_id, &scope.group_id)?,
                None => None,
            };
            let explicit_url = match relay_url {
                Some(raw) if !raw.trim().is_empty() => Some(relay::validate_relay_url(raw)?),
                _ => None,
            };
            let explicit_token = if clear_access_token {
                None
            } else {
                match access_token {
                    Some(raw) => {
                        let tok = relay::validate_access_token(raw)?;
                        (!tok.is_empty()).then_some(tok)
                    }
                    None => None,
                }
            };
            let (url, token) = match explicit_url {
                Some(url) => {
                    // Never send a stored access token to a different relay URL.
                    let token = if let Some(tok) = explicit_token {
                        tok
                    } else if !clear_access_token
                        && let Some(group) = &stored
                        && group.relay_url == url
                    {
                        group.access_token.clone()
                    } else {
                        String::new()
                    };
                    (url, token)
                }
                None => {
                    let group = stored.ok_or("sync-relay-required")?;
                    if group.relay_url.is_empty() {
                        return Err("sync-relay-required".into());
                    }
                    let token = if clear_access_token {
                        String::new()
                    } else if let Some(tok) = explicit_token {
                        tok
                    } else {
                        group.access_token.clone()
                    };
                    (group.relay_url.clone(), token)
                }
            };
            (url, token, state.operations.child_token())
        };
        let _permit = self
            .outgoing
            .clone()
            .try_acquire_owned()
            .map_err(|_| "sync-busy")?;
        let health = self.relay.health(&url, &token, &cancel).await?;
        Ok(json!({
            "protocol": health.protocol,
            "status": health.status,
        }))
    }

    fn relay_context(&self, expected: &Scope) -> Result<(Context, RelayGroup, [u8; 32])> {
        let state = self.lock()?;
        if state.scope.as_ref() != Some(expected) {
            return Err("sync-workspace-changed".into());
        }
        if state.paused {
            return Err("sync-paused".into());
        }
        let group = state
            .store
            .group(&expected.workspace_id, &expected.group_id)?
            .ok_or("sync-not-enabled")?;
        if group.relay_url.is_empty() {
            return Err("sync-relay-required".into());
        }
        let enc_key = crypto::derive_enc_key(&group.group_key, &group.group_id);
        let context = Context {
            scope: expected.clone(),
            epoch: state.epoch.clone(),
            cancel: state.operations.child_token(),
        };
        Ok((context, group, enc_key))
    }

    pub async fn relay_request(
        &self,
        expected: Scope,
        method: &str,
        payload: Value,
    ) -> Result<Value> {
        let (context, group, enc_key) = self.relay_context(&expected)?;
        let result = self
            .relay_request_inner(&context, &group, &enc_key, method, payload)
            .await;
        match result {
            Ok(value) => {
                self.current(&context)?;
                Ok(value)
            }
            Err(error) => {
                let code = public_error(&error);
                self.record(&context, &code);
                Err(code)
            }
        }
    }

    async fn relay_request_inner(
        &self,
        context: &Context,
        group: &RelayGroup,
        enc_key: &[u8; 32],
        method: &str,
        payload: Value,
    ) -> Result<Value> {
        let _permit = self
            .outgoing
            .clone()
            .try_acquire_owned()
            .map_err(|_| "sync-busy")?;
        match method {
            "relay/status" => {
                let status = self
                    .relay
                    .group_status(group, &self.identity.id, &context.cancel)
                    .await?;
                if !status.received_clock.is_object() {
                    return Err("sync-invalid-message".into());
                }
                Ok(json!({
                    "groupId": status.group_id,
                    "receivedClock": status.received_clock,
                }))
            }
            "relay/events/push" => {
                let events = payload["events"].as_array().ok_or("sync-invalid-data")?;
                if events.len() > MAX_EVENT_BATCH {
                    return Err("sync-message-limit".into());
                }
                let mut envelopes = Vec::with_capacity(events.len());
                for event in events {
                    if event["groupId"].as_str() != Some(group.group_id.as_str()) {
                        return Err("sync-wrong-group".into());
                    }
                    let device_id = event["deviceId"]
                        .as_str()
                        .filter(|d| device_id_valid(d))
                        .ok_or("sync-invalid-data")?;
                    let sequence = event["sequence"]
                        .as_u64()
                        .filter(|s| *s > 0)
                        .ok_or("sync-invalid-data")?;
                    let plaintext = crypto::canonical_json(event)?.into_bytes();
                    let aad = crypto::event_aad(&group.group_id, device_id, sequence);
                    let (nonce, ciphertext) =
                        crypto::encrypt_deterministic(enc_key, &aad, &plaintext)?;
                    envelopes.push(EncryptedEventEnvelope {
                        device_id: device_id.to_owned(),
                        sequence,
                        nonce,
                        ciphertext,
                    });
                }
                let response = self
                    .relay
                    .push_events(group, &self.identity.id, &envelopes, &context.cancel)
                    .await?;
                if !response.received_clock.is_object() {
                    return Err("sync-invalid-message".into());
                }
                Ok(json!({ "receivedClock": response.received_clock }))
            }
            "relay/events/pull" => {
                let clock = payload
                    .get("clock")
                    .filter(|v| v.is_object())
                    .ok_or("sync-invalid-data")?;
                let limit = payload["limit"].as_u64().unwrap_or(128) as usize;
                if limit == 0 || limit > MAX_EVENT_BATCH {
                    return Err("sync-invalid-data".into());
                }
                let response = self
                    .relay
                    .pull_events(group, &self.identity.id, clock, limit, &context.cancel)
                    .await?;
                if response.events.len() > limit {
                    return Err("sync-invalid-message".into());
                }
                let mut decrypted = Vec::with_capacity(response.events.len());
                for env in response.events {
                    if !device_id_valid(&env.device_id) || env.sequence == 0 {
                        return Err("sync-invalid-message".into());
                    }
                    let aad = crypto::event_aad(&group.group_id, &env.device_id, env.sequence);
                    let plaintext = crypto::decrypt(enc_key, &aad, &env.nonce, &env.ciphertext)?;
                    let event: Value =
                        serde_json::from_slice(&plaintext).map_err(|_| "sync-decryption-failed")?;
                    if event["groupId"].as_str() != Some(group.group_id.as_str())
                        || event["deviceId"].as_str() != Some(env.device_id.as_str())
                        || event["sequence"].as_u64() != Some(env.sequence)
                    {
                        return Err("sync-decryption-failed".into());
                    }
                    decrypted.push(event);
                }
                Ok(Value::Array(decrypted))
            }
            "relay/objects/list" => {
                let response = self
                    .relay
                    .list_objects(group, &self.identity.id, &context.cancel)
                    .await?;
                if response.chunk_size != CHUNK_SIZE {
                    return Err("sync-invalid-message".into());
                }
                let mut objects = Vec::with_capacity(response.objects.len());
                for entry in response.objects {
                    let aad = crypto::object_meta_aad(&group.group_id, &entry.object_key);
                    let plaintext =
                        crypto::decrypt(enc_key, &aad, &entry.meta_nonce, &entry.meta_ciphertext)?;
                    let meta: ObjectMeta =
                        serde_json::from_slice(&plaintext).map_err(|_| "sync-decryption-failed")?;
                    meta.validate().map_err(|_| "sync-decryption-failed")?;
                    let expected_key =
                        crypto::derive_object_key(enc_key, &meta.kind, &meta.id, &meta.hash);
                    if expected_key != entry.object_key {
                        return Err("sync-decryption-failed".into());
                    }
                    objects.push(json!({
                        "kind": meta.kind,
                        "id": meta.id,
                        "mime": meta.mime,
                        "hash": meta.hash,
                        "size": meta.size,
                        "complete": entry.complete,
                    }));
                }
                Ok(json!({
                    "chunkSize": CHUNK_SIZE,
                    "objects": objects,
                }))
            }
            "relay/objects/init" => {
                let meta = parse_object_meta(&payload["object"])?;
                let object_key =
                    crypto::derive_object_key(enc_key, &meta.kind, &meta.id, &meta.hash);
                let meta_value = serde_json::to_value(&meta).map_err(|_| "sync-invalid-object")?;
                let plaintext = crypto::canonical_json(&meta_value)?.into_bytes();
                let aad = crypto::object_meta_aad(&group.group_id, &object_key);
                let (meta_nonce, meta_ciphertext) =
                    crypto::encrypt_deterministic(enc_key, &aad, &plaintext)?;
                let response = self
                    .relay
                    .init_object(
                        group,
                        &self.identity.id,
                        &object_key,
                        &InitObjectRequest {
                            meta_nonce: &meta_nonce,
                            meta_ciphertext: &meta_ciphertext,
                            chunk_size: CHUNK_SIZE,
                        },
                        &context.cancel,
                    )
                    .await?;
                if response.chunk_size != CHUNK_SIZE {
                    return Err("sync-invalid-message".into());
                }
                Ok(json!({
                    "complete": response.complete,
                    "received": response.received,
                    "chunkSize": CHUNK_SIZE,
                }))
            }
            "relay/objects/write" => {
                let meta = parse_object_meta(&payload["object"])?;
                let offset = payload["offset"].as_u64().ok_or("sync-invalid-object")?;
                if offset % CHUNK_SIZE != 0 || offset >= meta.size {
                    return Err("sync-invalid-object".into());
                }
                let chunk_hash = payload["chunkHash"]
                    .as_str()
                    .filter(|h| hash_valid(h))
                    .ok_or("sync-invalid-object")?;
                let data_b64 = payload["data"].as_str().ok_or("sync-invalid-object")?;
                if data_b64.len() > (CHUNK_SIZE as usize).div_ceil(3) * 4 {
                    return Err("sync-invalid-object".into());
                }
                let raw = STANDARD
                    .decode(data_b64)
                    .map_err(|_| "sync-invalid-object")?;
                let expected_len = (meta.size - offset).min(CHUNK_SIZE) as usize;
                if raw.len() != expected_len || crypto::sha256_hex(&raw) != chunk_hash {
                    return Err("sync-hash-mismatch".into());
                }
                let object_key =
                    crypto::derive_object_key(enc_key, &meta.kind, &meta.id, &meta.hash);
                let aad = crypto::object_chunk_aad(&group.group_id, &object_key, offset);
                let (nonce, ciphertext) = crypto::encrypt_deterministic(enc_key, &aad, &raw)?;
                let response = self
                    .relay
                    .put_chunk(
                        group,
                        &self.identity.id,
                        &object_key,
                        &EncryptedChunkPayload {
                            offset,
                            nonce,
                            ciphertext,
                        },
                        &context.cancel,
                    )
                    .await?;
                if response.chunk_size != CHUNK_SIZE {
                    return Err("sync-invalid-message".into());
                }
                Ok(json!({
                    "complete": response.complete,
                    "received": response.received,
                    "chunkSize": CHUNK_SIZE,
                }))
            }
            "relay/objects/read" => {
                let meta = parse_object_meta(&payload["object"])?;
                let offset = payload["offset"].as_u64().ok_or("sync-invalid-object")?;
                if offset % CHUNK_SIZE != 0 || offset >= meta.size {
                    return Err("sync-invalid-object".into());
                }
                let object_key =
                    crypto::derive_object_key(enc_key, &meta.kind, &meta.id, &meta.hash);
                let response = self
                    .relay
                    .get_chunk(
                        group,
                        &self.identity.id,
                        &object_key,
                        offset,
                        &context.cancel,
                    )
                    .await?;
                if response.offset != offset {
                    return Err("sync-decryption-failed".into());
                }
                let aad = crypto::object_chunk_aad(&group.group_id, &object_key, offset);
                let raw = crypto::decrypt(enc_key, &aad, &response.nonce, &response.ciphertext)?;
                let expected_len = (meta.size - offset).min(CHUNK_SIZE) as usize;
                if raw.len() != expected_len {
                    return Err("sync-hash-mismatch".into());
                }
                let chunk_hash = crypto::sha256_hex(&raw);
                Ok(json!({
                    "offset": offset,
                    "data": STANDARD.encode(&raw),
                    "chunkHash": chunk_hash,
                }))
            }
            "relay/objects/finish" => {
                let meta = parse_object_meta(&payload["object"])?;
                let object_key =
                    crypto::derive_object_key(enc_key, &meta.kind, &meta.id, &meta.hash);
                let chunk_count = meta.size.div_ceil(CHUNK_SIZE);
                let response = self
                    .relay
                    .finish_object(
                        group,
                        &self.identity.id,
                        &object_key,
                        chunk_count,
                        &context.cancel,
                    )
                    .await?;
                if !response.complete {
                    return Err("sync-object-incomplete".into());
                }
                Ok(json!({ "complete": true }))
            }
            _ => Err("sync-invalid-method".into()),
        }
    }
}

impl Drop for SyncService {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.cancel_operations();
        }
    }
}

#[cfg(test)]
#[path = "device_sync/tests.rs"]
mod tests;
