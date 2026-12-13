use super::*;
use axum::{
    Json, Router,
    extract::{Path as AxumPath, State as AxumState},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
use repeaty_workspace::library::Library;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    time::Duration,
};
use tokio::net::TcpListener;

#[derive(Clone, Default)]
struct MockRelayData {
    required_bearer: Option<String>,
    protocol_override: Option<u32>,
    delay: Duration,
    force_status: Option<StatusCode>,
    group_auth: HashMap<String, String>,
    /// group_id -> (device_id, sequence) -> EncryptedEventEnvelope
    events: HashMap<String, BTreeMap<(String, u64), EncryptedEventEnvelope>>,
    /// group_id -> object_key -> StoredObject
    objects: HashMap<String, BTreeMap<String, StoredObject>>,
    /// All raw HTTP payloads observed by the relay (for zero-knowledge checks)
    observed_blobs: Vec<String>,
}

#[derive(Clone)]
struct StoredObject {
    meta_nonce: String,
    meta_ciphertext: String,
    chunks: BTreeMap<u64, EncryptedChunkPayload>,
    complete: bool,
}

struct MockRelay {
    url: String,
    data: Arc<Mutex<MockRelayData>>,
    shutdown: CancellationToken,
}

impl Drop for MockRelay {
    fn drop(&mut self) {
        self.shutdown.cancel();
    }
}

fn check_headers(
    headers: &HeaderMap,
    data: &MockRelayData,
    require_group_auth: Option<&str>,
) -> std::result::Result<(), StatusCode> {
    if let Some(status) = data.force_status {
        return Err(status);
    }
    let proto = headers
        .get("X-Repeaty-Protocol")
        .and_then(|v| v.to_str().ok());
    if proto != Some("2") {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(expected) = &data.required_bearer {
        let auth = headers.get("Authorization").and_then(|v| v.to_str().ok());
        if auth != Some(&format!("Bearer {expected}")) {
            return Err(StatusCode::UNAUTHORIZED);
        }
    }
    if let Some(_group_id) = require_group_auth {
        let group_auth = headers
            .get("X-Repeaty-Group-Auth")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let device_id = headers
            .get("X-Repeaty-Device-Id")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
            .ok_or(StatusCode::BAD_REQUEST)?;
        let _ = (group_auth, device_id);
    }
    Ok(())
}

fn verify_or_bind_group_auth(
    headers: &HeaderMap,
    data: &mut MockRelayData,
    group_id: &str,
) -> std::result::Result<(), StatusCode> {
    check_headers(headers, data, Some(group_id))?;
    let provided = headers
        .get("X-Repeaty-Group-Auth")
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if let Some(expected) = data.group_auth.get(group_id) {
        if expected != provided {
            return Err(StatusCode::UNAUTHORIZED);
        }
    } else {
        data.group_auth
            .insert(group_id.to_owned(), provided.to_owned());
    }
    Ok(())
}

fn relay_received_clock(
    events: &BTreeMap<(String, u64), EncryptedEventEnvelope>,
) -> BTreeMap<String, u64> {
    let mut clock: BTreeMap<String, u64> = BTreeMap::new();
    for (device_id, seq) in events.keys() {
        let entry = clock.entry(device_id.clone()).or_insert(0);
        if *seq == *entry + 1 {
            *entry = *seq;
        }
    }
    clock
}

impl MockRelay {
    async fn start(initial: MockRelayData) -> Self {
        let data = Arc::new(Mutex::new(initial));
        let app = Router::new()
            .route("/v1/health", get(handle_health))
            .route("/v1/groups/{group_id}/status", get(handle_group_status))
            .route("/v1/groups/{group_id}/events", post(handle_push_events))
            .route(
                "/v1/groups/{group_id}/events/pull",
                post(handle_pull_events),
            )
            .route("/v1/groups/{group_id}/objects", get(handle_list_objects))
            .route(
                "/v1/groups/{group_id}/objects/{object_key}/init",
                post(handle_init_object),
            )
            .route(
                "/v1/groups/{group_id}/objects/{object_key}/chunks/{offset}",
                put(handle_put_chunk).get(handle_get_chunk),
            )
            .route(
                "/v1/groups/{group_id}/objects/{object_key}/finish",
                post(handle_finish_object),
            )
            .with_state(data.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let shutdown = CancellationToken::new();
        let token = shutdown.clone();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    token.cancelled().await;
                })
                .await;
        });
        Self {
            url: format!("http://{addr}"),
            data,
            shutdown,
        }
    }
}

async fn maybe_delay(data: &Arc<Mutex<MockRelayData>>) {
    let delay = data.lock().unwrap().delay;
    if !delay.is_zero() {
        tokio::time::sleep(delay).await;
    }
}

async fn handle_health(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    headers: HeaderMap,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let guard = data.lock().unwrap();
    check_headers(&headers, &guard, None)?;
    let protocol = guard.protocol_override.unwrap_or(PROTOCOL_VERSION);
    Ok(Json(json!({ "protocol": protocol, "status": "ok" })))
}

async fn handle_group_status(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    let clock = guard
        .events
        .get(&group_id)
        .map(relay_received_clock)
        .unwrap_or_default();
    let protocol = guard.protocol_override.unwrap_or(PROTOCOL_VERSION);
    Ok(Json(json!({
        "protocol": protocol,
        "groupId": group_id,
        "receivedClock": clock,
    })))
}

#[derive(Deserialize)]
struct PushBody {
    events: Vec<EncryptedEventEnvelope>,
}

async fn handle_push_events(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
    Json(body): Json<PushBody>,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    guard
        .observed_blobs
        .push(serde_json::to_string(&body.events).unwrap());
    let group_events = guard.events.entry(group_id).or_default();
    for env in body.events {
        let key = (env.device_id.clone(), env.sequence);
        if let Some(existing) = group_events.get(&key) {
            if existing.nonce != env.nonce || existing.ciphertext != env.ciphertext {
                return Err(StatusCode::CONFLICT);
            }
        } else {
            group_events.insert(key, env);
        }
    }
    let clock = relay_received_clock(group_events);
    Ok(Json(json!({ "receivedClock": clock })))
}

#[derive(Deserialize)]
struct PullBody {
    clock: BTreeMap<String, u64>,
    limit: usize,
}

async fn handle_pull_events(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
    Json(body): Json<PullBody>,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    let mut events = Vec::new();
    if let Some(group_events) = guard.events.get(&group_id) {
        for ((device_id, seq), env) in group_events {
            let have = body.clock.get(device_id).copied().unwrap_or(0);
            if *seq > have {
                events.push(env.clone());
                if events.len() >= body.limit {
                    break;
                }
            }
        }
    }
    Ok(Json(json!({ "events": events })))
}

async fn handle_list_objects(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    let objects: Vec<Value> = guard
        .objects
        .get(&group_id)
        .into_iter()
        .flatten()
        .map(|(key, obj)| {
            json!({
                "objectKey": key,
                "metaNonce": obj.meta_nonce,
                "metaCiphertext": obj.meta_ciphertext,
                "complete": obj.complete,
            })
        })
        .collect();
    Ok(Json(json!({
        "chunkSize": CHUNK_SIZE,
        "objects": objects,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitObjectBody {
    meta_nonce: String,
    meta_ciphertext: String,
    chunk_size: u64,
}

async fn handle_init_object(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath((group_id, object_key)): AxumPath<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<InitObjectBody>,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    if body.chunk_size != CHUNK_SIZE {
        return Err(StatusCode::BAD_REQUEST);
    }
    guard.observed_blobs.push(format!(
        "{}:{}:{}",
        object_key, body.meta_nonce, body.meta_ciphertext
    ));
    let group_objects = guard.objects.entry(group_id).or_default();
    let entry = group_objects
        .entry(object_key)
        .or_insert_with(|| StoredObject {
            meta_nonce: body.meta_nonce,
            meta_ciphertext: body.meta_ciphertext,
            chunks: BTreeMap::new(),
            complete: false,
        });
    let received: Vec<u64> = entry.chunks.keys().map(|off| off / CHUNK_SIZE).collect();
    Ok(Json(json!({
        "complete": entry.complete,
        "received": received,
        "chunkSize": CHUNK_SIZE,
    })))
}

async fn handle_put_chunk(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath((group_id, object_key, offset)): AxumPath<(String, String, u64)>,
    headers: HeaderMap,
    Json(body): Json<EncryptedChunkPayload>,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    if body.offset != offset || offset % CHUNK_SIZE != 0 {
        return Err(StatusCode::BAD_REQUEST);
    }
    guard
        .observed_blobs
        .push(serde_json::to_string(&body).unwrap());
    let obj = guard
        .objects
        .get_mut(&group_id)
        .and_then(|m| m.get_mut(&object_key))
        .ok_or(StatusCode::NOT_FOUND)?;
    obj.chunks.insert(offset, body);
    let received: Vec<u64> = obj.chunks.keys().map(|off| off / CHUNK_SIZE).collect();
    Ok(Json(json!({
        "complete": obj.complete,
        "received": received,
        "chunkSize": CHUNK_SIZE,
    })))
}

async fn handle_get_chunk(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath((group_id, object_key, offset)): AxumPath<(String, String, u64)>,
    headers: HeaderMap,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    let chunk = guard
        .objects
        .get(&group_id)
        .and_then(|m| m.get(&object_key))
        .and_then(|o| o.chunks.get(&offset))
        .cloned()
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(serde_json::to_value(chunk).unwrap()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FinishObjectBody {
    chunk_count: u64,
}

async fn handle_finish_object(
    AxumState(data): AxumState<Arc<Mutex<MockRelayData>>>,
    AxumPath((group_id, object_key)): AxumPath<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<FinishObjectBody>,
) -> std::result::Result<Json<Value>, StatusCode> {
    maybe_delay(&data).await;
    let mut guard = data.lock().unwrap();
    verify_or_bind_group_auth(&headers, &mut guard, &group_id)?;
    let obj = guard
        .objects
        .get_mut(&group_id)
        .and_then(|m| m.get_mut(&object_key))
        .ok_or(StatusCode::NOT_FOUND)?;
    let received: BTreeSet<u64> = obj.chunks.keys().map(|off| off / CHUNK_SIZE).collect();
    let complete = (0..body.chunk_count).all(|idx| received.contains(&idx));
    if !complete {
        return Ok(Json(json!({ "complete": false })));
    }
    obj.complete = true;
    Ok(Json(json!({ "complete": true })))
}

#[test]
fn relay_url_and_token_validation_enforces_https_and_rejects_unsafe_inputs() {
    for valid in [
        "https://relay.example.com",
        "https://relay.example.com/",
        "https://relay.example.com:8443/repeaty/",
        "http://127.0.0.1:8080",
        "http://127.0.0.1:8080/",
        "http://localhost:9000",
        "http://[::1]:8080/",
    ] {
        let normalized = relay::validate_relay_url(valid).unwrap();
        assert!(!normalized.ends_with('/'));
    }

    for invalid in [
        "",
        "   ",
        "http://relay.example.com",
        "http://192.168.1.10:8080",
        "http://10.0.0.1:8080",
        "http://127.0.0.2:8080",
        "ftp://127.0.0.1:8080",
        "ws://localhost:8080",
        "https://user:pass@relay.example.com",
        "https://user@relay.example.com",
        "https://:@relay.example.com",
        "https:relay.example.com",
        "https://relay.example.com?token=1",
        "https://relay.example.com?",
        "https://relay.example.com#section",
        "https://relay.example.com#",
        "https://relay.example.com/with space",
        &format!("https://relay.example.com/{}", "a".repeat(2048)),
    ] {
        assert_eq!(
            relay::validate_relay_url(invalid).unwrap_err(),
            "sync-invalid-relay-url",
            "expected invalid URL: {invalid}"
        );
    }

    assert_eq!(
        relay::validate_access_token("  my-token_1.2  ").unwrap(),
        "my-token_1.2"
    );
    assert_eq!(relay::validate_access_token("").unwrap(), "");
    assert_eq!(
        relay::validate_access_token("bad token").unwrap_err(),
        "sync-invalid-token"
    );
    assert_eq!(
        relay::validate_access_token("bad\ntoken").unwrap_err(),
        "sync-invalid-token"
    );
    assert_eq!(
        relay::validate_access_token(&"x".repeat(513)).unwrap_err(),
        "sync-invalid-token"
    );
    assert_eq!(
        relay::validate_access_token("tok\u{00e9}").unwrap_err(),
        "sync-invalid-token"
    );
    assert_eq!(
        relay::validate_access_token("tok中文").unwrap_err(),
        "sync-invalid-token"
    );

    // ObjectMeta validation parity with workspace-store & browser sync-journal
    let hash = "a".repeat(64);
    assert!(
        parse_object_meta(&json!({
            "kind": "document",
            "id": hash,
            "mime": "text/markdown",
            "hash": hash,
            "size": 2 * 1024 * 1024
        }))
        .is_ok()
    );
    assert_eq!(
        parse_object_meta(&json!({
            "kind": "document",
            "id": hash,
            "mime": "text/markdown",
            "hash": hash,
            "size": 2 * 1024 * 1024 + 1
        }))
        .unwrap_err(),
        "sync-invalid-object"
    );
    assert_eq!(
        parse_object_meta(&json!({
            "kind": "media",
            "id": "a".repeat(151),
            "mime": "image/png",
            "hash": hash,
            "size": 16
        }))
        .unwrap_err(),
        "sync-invalid-object"
    );
    assert_eq!(
        parse_object_meta(&json!({
            "kind": "media",
            "id": "txt",
            "mime": "text/plain",
            "hash": hash,
            "size": 1024 * 1024 + 1
        }))
        .unwrap_err(),
        "sync-invalid-object"
    );
    assert_eq!(
        parse_object_meta(&json!({
            "kind": "media",
            "id": "img",
            "mime": "image/png",
            "hash": hash,
            "size": 10 * 1024 * 1024 + 1
        }))
        .unwrap_err(),
        "sync-invalid-object"
    );
    assert_eq!(
        parse_object_meta(&json!({
            "kind": "media",
            "id": "bad-mime",
            "mime": "application/x-executable",
            "hash": hash,
            "size": 16
        }))
        .unwrap_err(),
        "sync-invalid-object"
    );
    assert!(
        parse_object_meta(&json!({
            "kind": "media",
            "id": "pdf",
            "mime": "application/pdf",
            "hash": hash,
            "size": 64 * 1024 * 1024
        }))
        .is_ok()
    );
}

#[test]
fn crypto_e2ee_roundtrip_domain_separation_and_tamper_rejection() {
    let key_a = crypto::generate_group_key().unwrap();
    let key_b = crypto::generate_group_key().unwrap();
    assert_ne!(key_a, key_b);

    let auth_a = crypto::derive_auth_token(&key_a, "group-1");
    let enc_a = crypto::derive_enc_key(&key_a, "group-1");
    let auth_other_group = crypto::derive_auth_token(&key_a, "group-2");
    let enc_other_group = crypto::derive_enc_key(&key_a, "group-2");
    assert_ne!(auth_a, auth_other_group);
    assert_ne!(enc_a, enc_other_group);
    assert_ne!(auth_a, crypto::sha256_hex(&enc_a));

    let aad = crypto::event_aad("group-1", "dev-1", 1);
    let plaintext = b"super-secret-study-card";
    let (nonce1, ct1) = crypto::encrypt(&enc_a, &aad, plaintext).unwrap();
    let (nonce2, ct2) = crypto::encrypt(&enc_a, &aad, plaintext).unwrap();
    assert_ne!(nonce1, nonce2);
    assert_ne!(ct1, ct2);
    assert_eq!(
        crypto::decrypt(&enc_a, &aad, &nonce1, &ct1).unwrap(),
        plaintext
    );

    // Wrong key fails
    assert_eq!(
        crypto::decrypt(&enc_other_group, &aad, &nonce1, &ct1).unwrap_err(),
        "sync-decryption-failed"
    );
    // Wrong AAD fails
    let wrong_aad = crypto::event_aad("group-1", "dev-1", 2);
    assert_eq!(
        crypto::decrypt(&enc_a, &wrong_aad, &nonce1, &ct1).unwrap_err(),
        "sync-decryption-failed"
    );
    // Tampered ciphertext fails
    let mut raw_ct = STANDARD.decode(&ct1).unwrap();
    raw_ct[0] ^= 0xff;
    let tampered = STANDARD.encode(raw_ct);
    assert_eq!(
        crypto::decrypt(&enc_a, &aad, &nonce1, &tampered).unwrap_err(),
        "sync-decryption-failed"
    );

    // Deterministic SIV-style encryption matches the Browser WebCrypto golden vector byte-for-byte
    let mut vec_key = [0u8; 32];
    for (i, slot) in vec_key.iter_mut().enumerate() {
        *slot = i as u8;
    }
    let vec_group = "11111111-2222-4333-8444-555555555555";
    let vec_enc = crypto::derive_enc_key(&vec_key, vec_group);
    let vec_aad = crypto::event_aad(vec_group, "devA", 7);
    let canonical = crypto::canonical_json(&json!({
        "z": 1,
        "nested": { "b": true, "a": null },
        "a": "你好"
    }))
    .unwrap();
    assert_eq!(
        canonical,
        "{\"a\":\"你好\",\"nested\":{\"a\":null,\"b\":true},\"z\":1}"
    );
    let (det_nonce_1, det_ct_1) =
        crypto::encrypt_deterministic(&vec_enc, &vec_aad, canonical.as_bytes()).unwrap();
    let (det_nonce_2, det_ct_2) =
        crypto::encrypt_deterministic(&vec_enc, &vec_aad, canonical.as_bytes()).unwrap();
    assert_eq!(det_nonce_1, det_nonce_2);
    assert_eq!(det_ct_1, det_ct_2);
    assert_eq!(det_nonce_1, "2wrPWdGxwYYfzfjX");
    assert_eq!(
        det_ct_1,
        "ItRcMbfYbAEk8JssmphYiq7rhZ0ddludD9TkKH8JkePUPAx7Q+rkqf99T/I8W2gETPqQZdq84I+/QrccRRs6FvI="
    );
    assert_eq!(
        crypto::decrypt(&vec_enc, &vec_aad, &det_nonce_1, &det_ct_1).unwrap(),
        canonical.as_bytes()
    );
    let diff_canonical = crypto::canonical_json(&json!({
        "z": 2,
        "nested": { "b": true, "a": null },
        "a": "你好"
    }))
    .unwrap();
    let (diff_nonce, diff_ct) =
        crypto::encrypt_deterministic(&vec_enc, &vec_aad, diff_canonical.as_bytes()).unwrap();
    assert_ne!(diff_nonce, det_nonce_1);
    assert_ne!(diff_ct, det_ct_1);
}

#[test]
fn canonical_json_rfc8785_floats_and_non_bmp_keys_match_browser_golden_vectors() {
    // Reject non-finite values
    assert_eq!(
        crypto::format_jcs_f64(f64::NAN).unwrap_err(),
        "sync-invalid-data"
    );
    assert_eq!(
        crypto::format_jcs_f64(f64::INFINITY).unwrap_err(),
        "sync-invalid-data"
    );
    assert_eq!(
        crypto::format_jcs_f64(f64::NEG_INFINITY).unwrap_err(),
        "sync-invalid-data"
    );

    // Exhaustive RFC 8785 / ECMAScript Number::toString boundary cases
    let cases: &[(f64, &str)] = &[
        (0.0, "0"),
        (-0.0, "0"),
        (1.0, "1"),
        (-1.0, "-1"),
        (0.000005, "0.000005"),
        (-0.000005, "-0.000005"),
        (1e-7, "1e-7"),
        (-1e-7, "-1e-7"),
        (1e-6, "0.000001"),
        (1e16, "10000000000000000"),
        (1e20, "100000000000000000000"),
        (1e21, "1e+21"),
        (-1e21, "-1e+21"),
        (1e22, "1e+22"),
        (1e23, "1e+23"),
        (0.1 + 0.2, "0.30000000000000004"),
        (5e-324, "5e-324"),
        (2.225073858507201e-308, "2.225073858507201e-308"),
        (2.2250738585072014e-308, "2.2250738585072014e-308"),
        (1.7976931348623157e+308, "1.7976931348623157e+308"),
        (-1.7976931348623157e+308, "-1.7976931348623157e+308"),
        #[allow(clippy::excessive_precision)]
        (333333333.33333329, "333333333.3333333"),
        (1e30, "1e+30"),
        (4.50, "4.5"),
        (2e-3, "0.002"),
        (1e-27, "1e-27"),
        (9007199254740991.0, "9007199254740991"),
        (9007199254740992.0, "9007199254740992"),
        (999999999999999900000.0, "999999999999999900000"),
        (123.456, "123.456"),
    ];
    for &(num, expected) in cases {
        assert_eq!(
            crypto::format_jcs_f64(num).unwrap(),
            expected,
            "mismatch for {num:?}"
        );
    }

    // Shared golden cross-language vector with src/browser/device-sync.test.ts
    let mut vec_key = [0u8; 32];
    for (i, slot) in vec_key.iter_mut().enumerate() {
        *slot = i as u8;
    }
    let vec_group = "11111111-2222-4333-8444-555555555555";
    let vec_enc = crypto::derive_enc_key(&vec_key, vec_group);
    let vec_aad = crypto::event_aad(vec_group, "devJCS", 42);

    let payload = json!({
        "\u{E000}": "bmp-private-use",
        "\u{10000}": "non-bmp-linear-b",
        "\u{1F600}": "non-bmp-emoji",
        "f_small": 0.000005,
        "f_e_minus_7": 1e-7,
        "f_e_minus_6": 1e-6,
        "f_1e16": 1e16,
        "f_1e20": 1e20,
        "f_1e21": 1e21,
        "f_one": 1.0,
        "f_neg_zero": -0.0,
        "f_sum": 0.1 + 0.2,
    });
    let canonical = crypto::canonical_json(&payload).unwrap();
    let expected_canonical = "{\"f_1e16\":10000000000000000,\"f_1e20\":100000000000000000000,\"f_1e21\":1e+21,\"f_e_minus_6\":0.000001,\"f_e_minus_7\":1e-7,\"f_neg_zero\":0,\"f_one\":1,\"f_small\":0.000005,\"f_sum\":0.30000000000000004,\"\u{10000}\":\"non-bmp-linear-b\",\"\u{1F600}\":\"non-bmp-emoji\",\"\u{E000}\":\"bmp-private-use\"}";
    assert_eq!(canonical, expected_canonical);

    let (nonce, ciphertext) =
        crypto::encrypt_deterministic(&vec_enc, &vec_aad, canonical.as_bytes()).unwrap();
    assert_eq!(nonce, "cZiDP3O3JzQBuznZ");
    assert_eq!(
        ciphertext,
        "1waJ4abaxSwIeNdOP0ZdFA9MCrOPSO5KfeMlogXXembSmVR+iq8/BxnaVAlzxj56e4BK4VI/F+U68ZkkeR+7CXaLR4a3bxxvdF5g1TIrB7D6G+15ciFCN0XWTDONWrRQ/V36070OjhcBPwEmt8LTuFty/UyDXmU9DDHRBCcaj/z0sRRuvUL2UOq11yug86LMMdaio88IgdGH0SnG8hkGHtJYmH7Ew+3r43U9KYwYg8i9oHgTXGxex81+p33yZjKMQvCuwIf0egHEkpmYFB6JLYZDwpWDhYVY4yiApocrAyC+awtBz0jQ9nnbef9xzpD7EUpQ6YUmfYRvmhffcT/pu5ot4kg9rH2IU/VN5EezfSYP9caRWA=="
    );
    assert_eq!(
        crypto::decrypt(&vec_enc, &vec_aad, &nonce, &ciphertext).unwrap(),
        canonical.as_bytes()
    );
}

#[tokio::test]
async fn lifecycle_configure_check_invite_persistence_diagnostics_and_leave() {
    let relay = MockRelay::start(MockRelayData {
        required_bearer: Some("secret-bearer-token".into()),
        ..Default::default()
    })
    .await;
    let other_relay = MockRelay::start(MockRelayData {
        required_bearer: Some("different-token".into()),
        ..Default::default()
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let svc = SyncService::new(dir.path()).unwrap();
    let device_id = svc.device_id().to_owned();
    let group_id = uuid::Uuid::new_v4().to_string();
    let scope = Scope {
        token: id(),
        workspace_id: "ws-main".into(),
        group_id: group_id.clone(),
    };

    // Before start
    let st = svc.status().unwrap();
    assert_eq!(st["protocol"], 2);
    assert_eq!(st["mode"], "public-relay");
    assert_eq!(st["enabled"], false);
    assert_eq!(st["relayUrl"], Value::Null);
    assert_eq!(st["hasAccessToken"], false);
    assert_eq!(svc.invite().unwrap_err(), "sync-not-enabled");

    // Start without relay URL
    let st = svc.start_group(scope.clone(), None, None).unwrap();
    assert_eq!(st["enabled"], true);
    assert_eq!(st["relayUrl"], Value::Null);
    assert_eq!(st["hasAccessToken"], false);
    assert_eq!(svc.invite().unwrap_err(), "sync-relay-required");
    assert_eq!(
        svc.relay_request(scope.clone(), "relay/status", json!({}))
            .await
            .unwrap_err(),
        "sync-relay-required"
    );

    // Configure relay URL + access token
    let st = svc
        .configure_group(
            scope.clone(),
            &relay.url,
            Some("secret-bearer-token"),
            false,
        )
        .unwrap();
    assert_eq!(st["relayUrl"], relay.url);
    assert_eq!(st["hasAccessToken"], true);

    // Check health with stored config
    let health = svc.check_relay(None, None, false).await.unwrap();
    assert_eq!(health, json!({ "protocol": 2, "status": "ok" }));

    // Check health with different URL does NOT leak stored access token
    assert_eq!(
        svc.check_relay(Some(&other_relay.url), None, false)
            .await
            .unwrap_err(),
        "sync-authentication-failed"
    );
    // Explicit token for other relay succeeds
    assert_eq!(
        svc.check_relay(Some(&other_relay.url), Some("different-token"), false)
            .await
            .unwrap(),
        json!({ "protocol": 2, "status": "ok" })
    );

    // Updating relayUrl on same origin without accessToken preserves existing accessToken
    let st = svc
        .configure_group(scope.clone(), &format!("{}/", relay.url), None, false)
        .unwrap();
    assert_eq!(st["relayUrl"], relay.url);
    assert_eq!(st["hasAccessToken"], true);

    // Changing relayUrl to a DIFFERENT origin without explicit accessToken clears stored accessToken
    let st = svc
        .configure_group(scope.clone(), &other_relay.url, None, false)
        .unwrap();
    assert_eq!(st["relayUrl"], other_relay.url);
    assert_eq!(st["hasAccessToken"], false);
    assert_eq!(
        svc.check_relay(None, None, false).await.unwrap_err(),
        "sync-authentication-failed"
    );
    // Re-configure original relay + token for subsequent invite/diagnostics assertions
    let st = svc
        .configure_group(
            scope.clone(),
            &relay.url,
            Some("secret-bearer-token"),
            false,
        )
        .unwrap();
    assert_eq!(st["relayUrl"], relay.url);
    assert_eq!(st["hasAccessToken"], true);

    // Invite includes accessToken when present
    let inv = svc.invite().unwrap();
    assert_eq!(inv.version, 2);
    assert_eq!(inv.group_id, group_id);
    assert_eq!(inv.relay_url, relay.url);
    assert_eq!(inv.access_token.as_deref(), Some("secret-bearer-token"));
    assert_eq!(URL_SAFE_NO_PAD.decode(&inv.group_key).unwrap().len(), 32);

    // Diagnostics never leak sensitive values
    let diag = svc.diagnostics().unwrap();
    assert_eq!(diag["protocol"], 2);
    assert_eq!(diag["mode"], "public-relay");
    assert_eq!(diag["enabled"], true);
    assert_eq!(diag["relayConfigured"], true);
    assert_eq!(diag["hasAccessToken"], true);
    let diag_str = diag.to_string();
    for secret in [
        &device_id,
        &group_id,
        &relay.url,
        &inv.group_key,
        "secret-bearer-token",
    ] {
        assert!(!diag_str.contains(secret), "diagnostics leaked {secret}");
    }

    // Clear access token omits accessToken from invite JSON
    let st = svc
        .configure_group(scope.clone(), &relay.url, None, true)
        .unwrap();
    assert_eq!(st["hasAccessToken"], false);
    let inv_no_tok = svc.invite().unwrap();
    assert!(inv_no_tok.access_token.is_none());
    let inv_json = serde_json::to_value(&inv_no_tok).unwrap();
    assert!(inv_json.get("accessToken").is_none());
    // Group key was preserved across configure
    assert_eq!(inv_no_tok.group_key, inv.group_key);

    // Persistence across reopen
    drop(svc);
    let reopened = SyncService::new(dir.path()).unwrap();
    assert_eq!(reopened.device_id(), device_id);
    reopened.activate(scope.clone()).unwrap();
    assert_eq!(reopened.status().unwrap()["enabled"], true);
    assert_eq!(reopened.invite().unwrap().group_key, inv.group_key);

    // Activating a different group without local key shows enabled=false
    let other_scope = Scope {
        token: id(),
        workspace_id: "ws-main".into(),
        group_id: uuid::Uuid::new_v4().to_string(),
    };
    reopened.activate(other_scope).unwrap();
    assert_eq!(reopened.status().unwrap()["enabled"], false);
    assert_eq!(reopened.status().unwrap()["relayUrl"], Value::Null);

    // Leave removes group persistently
    reopened.activate(scope.clone()).unwrap();
    reopened
        .leave_group(&scope.workspace_id, &group_id)
        .unwrap();
    assert_eq!(reopened.status().unwrap()["enabled"], false);
    assert_eq!(reopened.status().unwrap()["group"], Value::Null);
    reopened.activate(scope).unwrap();
    assert_eq!(reopened.status().unwrap()["enabled"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offline_async_e2ee_sync_between_two_real_libraries_and_zero_knowledge() {
    let relay = MockRelay::start(MockRelayData::default()).await;
    let app_a = tempfile::tempdir().unwrap();
    let app_b = tempfile::tempdir().unwrap();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();

    let mut lib_a = Library::create(dir_a.path()).unwrap();
    let mut lib_b = Library::create(dir_b.path()).unwrap();

    let svc_a = SyncService::new(app_a.path()).unwrap();
    let svc_b = SyncService::new(app_b.path()).unwrap();
    lib_a.sync_bind_device(svc_a.device_id()).unwrap();
    lib_b.sync_bind_device(svc_b.device_id()).unwrap();

    let group_id = uuid::Uuid::new_v4().to_string();
    let scope_a = Scope {
        token: lib_a.token.clone(),
        workspace_id: lib_a.id.clone(),
        group_id: group_id.clone(),
    };
    let scope_b = Scope {
        token: lib_b.token.clone(),
        workspace_id: lib_b.id.clone(),
        group_id: group_id.clone(),
    };

    // Device A writes private study data, starts sync, and pushes to relay
    let secret_phrase = "QUANTUM_ENTANGLEMENT_SECRET_NOTE_42";
    lib_a
        .write(json!({
            "type": "value",
            "namespace": "plugin:study-test",
            "id": "entry-a",
            "value": { "note": secret_phrase }
        }))
        .unwrap();
    lib_a
        .sync_request("start", json!({ "groupId": group_id }))
        .unwrap();
    svc_a
        .start_group(scope_a.clone(), Some(relay.url.clone()), None)
        .unwrap();
    let invitation = svc_a.invite().unwrap();

    let relay_st = svc_a
        .relay_request(scope_a.clone(), "relay/status", json!({}))
        .await
        .unwrap();
    assert_eq!(relay_st["groupId"], group_id);
    assert_eq!(relay_st["receivedClock"], json!({}));

    let local_events = lib_a
        .sync_request(
            "journal/list",
            json!({ "clock": relay_st["receivedClock"], "limit": 128 }),
        )
        .unwrap();
    assert_eq!(local_events.as_array().unwrap().len(), 1);
    let push_res = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/events/push",
            json!({ "events": local_events }),
        )
        .await
        .unwrap();
    assert_eq!(push_res["receivedClock"].as_object().unwrap().len(), 1);

    // Device A goes offline completely before Device B even joins!
    svc_a.deactivate();

    // Zero-knowledge check: relay never saw plaintext study content or groupKey
    {
        let blobs = relay.data.lock().unwrap().observed_blobs.join("\n");
        assert!(!blobs.is_empty());
        assert!(!blobs.contains(secret_phrase));
        assert!(!blobs.contains("entry-a"));
        assert!(!blobs.contains("plugin:study-test"));
        assert!(!blobs.contains(&invitation.group_key));
    }

    // Device B joins using invitation while A is offline
    let parsed_group = SyncService::validate_invitation(invitation).unwrap();
    lib_b
        .sync_request("start", json!({ "groupId": parsed_group.group_id }))
        .unwrap();
    svc_b.join_group(scope_b.clone(), parsed_group).unwrap();

    let status_b = lib_b.sync_request("journal/status", Value::Null).unwrap();
    let pulled = svc_b
        .relay_request(
            scope_b.clone(),
            "relay/events/pull",
            json!({ "clock": status_b["receivedClock"], "limit": 128 }),
        )
        .await
        .unwrap();
    assert_eq!(pulled.as_array().unwrap().len(), 1);
    assert_eq!(
        pulled[0]["changes"][0]["after"]["note"],
        json!(secret_phrase)
    );
    lib_b
        .sync_request("journal/receive", json!({ "events": pulled }))
        .unwrap();
    assert_eq!(
        lib_b.sync_request("journal/status", Value::Null).unwrap()["pending"],
        1
    );

    // Device B writes its own offline edit and pushes to relay
    let secret_b = "DEVICE_B_OFFLINE_REPLY_99";
    lib_b
        .write(json!({
            "type": "value",
            "namespace": "plugin:study-test",
            "id": "entry-b",
            "value": { "note": secret_b }
        }))
        .unwrap();
    let relay_st_b = svc_b
        .relay_request(scope_b.clone(), "relay/status", json!({}))
        .await
        .unwrap();
    let events_b = lib_b
        .sync_request(
            "journal/list",
            json!({ "clock": relay_st_b["receivedClock"], "limit": 128 }),
        )
        .unwrap();
    assert_eq!(events_b.as_array().unwrap().len(), 1);
    svc_b
        .relay_request(
            scope_b.clone(),
            "relay/events/push",
            json!({ "events": events_b }),
        )
        .await
        .unwrap();
    svc_b.deactivate();

    // Device A comes back online and pulls B's event
    svc_a.activate(scope_a.clone()).unwrap();
    let status_a = lib_a.sync_request("journal/status", Value::Null).unwrap();
    let pulled_a = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/events/pull",
            json!({ "clock": status_a["receivedClock"], "limit": 128 }),
        )
        .await
        .unwrap();
    assert_eq!(pulled_a.as_array().unwrap().len(), 1);
    assert_eq!(pulled_a[0]["changes"][0]["after"]["note"], json!(secret_b));
    lib_a
        .sync_request("journal/receive", json!({ "events": pulled_a }))
        .unwrap();
    assert_eq!(
        lib_a.sync_request("journal/status", Value::Null).unwrap()["pending"],
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resumable_encrypted_chunked_objects_between_two_real_libraries() {
    let relay = MockRelay::start(MockRelayData::default()).await;
    let app_a = tempfile::tempdir().unwrap();
    let app_b = tempfile::tempdir().unwrap();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();

    let mut lib_a = Library::create(dir_a.path()).unwrap();
    let mut lib_b = Library::create(dir_b.path()).unwrap();
    let svc_a = SyncService::new(app_a.path()).unwrap();
    let svc_b = SyncService::new(app_b.path()).unwrap();
    lib_a.sync_bind_device(svc_a.device_id()).unwrap();
    lib_b.sync_bind_device(svc_b.device_id()).unwrap();

    // Write a 2-chunk media blob with recognizable plaintext marker
    let mut content = vec![b'X'; CHUNK_SIZE as usize + 53];
    content[..28].copy_from_slice(b"SECRET_MEDIA_PLAINTEXT_BYTES");
    lib_a
        .write(json!({
            "type": "media",
            "id": "shared-secret-media",
            "mime": "application/octet-stream",
            "body": STANDARD.encode(&content),
        }))
        .unwrap();
    let media_meta = json!({
        "id": "shared-secret-media",
        "name": "secret.bin",
        "type": "application/octet-stream",
        "size": content.len(),
        "createdAt": "2026-10-30T00:00:00.000Z"
    });
    lib_a
        .save(
            serde_json::from_value(json!({
                "operationId": uuid::Uuid::new_v4().to_string(),
                "expectedRevision": 0,
                "patches": [{
                    "store": "media",
                    "id": "shared-secret-media",
                    "value": media_meta,
                    "position": 0
                }],
                "documents": [],
                "reason": null,
                "sync": null,
                "consumeCardDraft": null
            }))
            .unwrap(),
        )
        .unwrap();

    let group_id = uuid::Uuid::new_v4().to_string();
    let scope_a = Scope {
        token: lib_a.token.clone(),
        workspace_id: lib_a.id.clone(),
        group_id: group_id.clone(),
    };
    let scope_b = Scope {
        token: lib_b.token.clone(),
        workspace_id: lib_b.id.clone(),
        group_id: group_id.clone(),
    };
    svc_a
        .start_group(scope_a.clone(), Some(relay.url.clone()), None)
        .unwrap();
    let inv = svc_a.invite().unwrap();
    svc_b
        .join_group(
            scope_b.clone(),
            SyncService::validate_invitation(inv).unwrap(),
        )
        .unwrap();

    let inventory = lib_a
        .sync_object_request("objects/info", json!({}))
        .unwrap();
    let object = inventory["objects"][0].clone();

    // Init object on relay
    let init = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/objects/init",
            json!({ "object": object }),
        )
        .await
        .unwrap();
    assert_eq!(
        init,
        json!({ "complete": false, "received": [], "chunkSize": CHUNK_SIZE })
    );

    // Upload chunk 1 (offset 262144) first, verify hash mismatch check works too
    let chunk1 = lib_a
        .sync_object_request(
            "objects/read",
            json!({ "object": object, "offset": CHUNK_SIZE }),
        )
        .unwrap();
    assert_eq!(
        svc_a
            .relay_request(
                scope_a.clone(),
                "relay/objects/write",
                json!({
                    "object": object,
                    "offset": CHUNK_SIZE,
                    "data": chunk1["data"],
                    "chunkHash": "0".repeat(64),
                }),
            )
            .await
            .unwrap_err(),
        "sync-hash-mismatch"
    );
    let w1 = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/objects/write",
            json!({
                "object": object,
                "offset": chunk1["offset"],
                "data": chunk1["data"],
                "chunkHash": chunk1["chunkHash"],
            }),
        )
        .await
        .unwrap();
    assert_eq!(w1["received"], json!([1]));

    // Simulate interruption & resume: re-init returns received=[1], finish fails while incomplete
    svc_a.cancel().unwrap();
    assert_eq!(
        svc_a
            .relay_request(
                scope_a.clone(),
                "relay/objects/finish",
                json!({ "object": object }),
            )
            .await
            .unwrap_err(),
        "sync-object-incomplete"
    );
    let resumed = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/objects/init",
            json!({ "object": object }),
        )
        .await
        .unwrap();
    assert_eq!(resumed["received"], json!([1]));
    assert_eq!(resumed["complete"], false);

    // Upload chunk 0 and finish
    let chunk0 = lib_a
        .sync_object_request("objects/read", json!({ "object": object, "offset": 0 }))
        .unwrap();
    svc_a
        .relay_request(
            scope_a.clone(),
            "relay/objects/write",
            json!({
                "object": object,
                "offset": 0,
                "data": chunk0["data"],
                "chunkHash": chunk0["chunkHash"],
            }),
        )
        .await
        .unwrap();
    let fin = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/objects/finish",
            json!({ "object": object }),
        )
        .await
        .unwrap();
    assert_eq!(fin, json!({ "complete": true }));

    // Zero-knowledge check on relay storage
    {
        let blobs = relay.data.lock().unwrap().observed_blobs.join("\n");
        assert!(!blobs.contains("shared-secret-media"));
        assert!(!blobs.contains("SECRET_MEDIA_PLAINTEXT_BYTES"));
        assert!(!blobs.contains(object["hash"].as_str().unwrap()));
    }

    // Device B lists encrypted objects, decrypts metadata, downloads both chunks, commits to Library B
    let listed = svc_b
        .relay_request(scope_b.clone(), "relay/objects/list", json!({}))
        .await
        .unwrap();
    assert_eq!(listed["chunkSize"], CHUNK_SIZE);
    assert_eq!(listed["objects"].as_array().unwrap().len(), 1);
    let remote_obj = listed["objects"][0].clone();
    assert_eq!(remote_obj["id"], "shared-secret-media");
    assert_eq!(remote_obj["complete"], true);

    let clean_obj = json!({
        "kind": remote_obj["kind"],
        "id": remote_obj["id"],
        "mime": remote_obj["mime"],
        "hash": remote_obj["hash"],
        "size": remote_obj["size"],
    });
    for offset in [0u64, CHUNK_SIZE] {
        let fetched = svc_b
            .relay_request(
                scope_b.clone(),
                "relay/objects/read",
                json!({ "object": remote_obj, "offset": offset }),
            )
            .await
            .unwrap();
        lib_b
            .sync_object_request(
                "objects/write",
                json!({
                    "object": clean_obj,
                    "offset": fetched["offset"],
                    "data": fetched["data"],
                    "chunkHash": fetched["chunkHash"],
                }),
            )
            .unwrap();
    }
    lib_b
        .sync_object_request("objects/finish", json!({ "object": clean_obj }))
        .unwrap();

    let saved = std::fs::read(
        dir_b
            .path()
            .join(".repeaty/media")
            .join(format!("{}.bin", object["hash"].as_str().unwrap())),
    )
    .unwrap();
    assert_eq!(saved, content);

    // Tampered chunk ciphertext and swapped metadata object_key fail decryption
    let enc_key = {
        let state = svc_a.lock().unwrap();
        let group = state.store.group(&lib_a.id, &group_id).unwrap().unwrap();
        crypto::derive_enc_key(&group.group_key, &group.group_id)
    };
    let object_key = crypto::derive_object_key(
        &enc_key,
        object["kind"].as_str().unwrap(),
        object["id"].as_str().unwrap(),
        object["hash"].as_str().unwrap(),
    );
    {
        let mut guard = relay.data.lock().unwrap();
        let stored = guard
            .objects
            .get_mut(&group_id)
            .unwrap()
            .get_mut(&object_key)
            .unwrap();
        let chunk = stored.chunks.get_mut(&0).unwrap();
        let mut ct = STANDARD.decode(&chunk.ciphertext).unwrap();
        ct[0] ^= 0xaa;
        chunk.ciphertext = STANDARD.encode(ct);
    }
    assert_eq!(
        svc_b
            .relay_request(
                scope_b.clone(),
                "relay/objects/read",
                json!({ "object": clean_obj, "offset": 0 }),
            )
            .await
            .unwrap_err(),
        "sync-decryption-failed"
    );
    {
        let mut guard = relay.data.lock().unwrap();
        let map = guard.objects.get_mut(&group_id).unwrap();
        let entry = map.remove(&object_key).unwrap();
        map.insert("f".repeat(64), entry);
    }
    assert_eq!(
        svc_b
            .relay_request(scope_b.clone(), "relay/objects/list", json!({}))
            .await
            .unwrap_err(),
        "sync-decryption-failed"
    );

    // Zero-byte markdown document object init + finish succeeds cleanly
    let empty_hash = crypto::sha256_hex(b"");
    let empty_doc = json!({
        "kind": "document",
        "id": empty_hash,
        "mime": "text/markdown",
        "hash": empty_hash,
        "size": 0,
    });
    let init_empty = svc_a
        .relay_request(
            scope_a.clone(),
            "relay/objects/init",
            json!({ "object": empty_doc }),
        )
        .await
        .unwrap();
    assert_eq!(init_empty["complete"], false);
    let fin_empty = svc_a
        .relay_request(
            scope_a,
            "relay/objects/finish",
            json!({ "object": empty_doc }),
        )
        .await
        .unwrap();
    assert_eq!(fin_empty, json!({ "complete": true }));
}

#[tokio::test]
async fn adversarial_relay_tampering_replay_wrong_key_equivocation_and_auth() {
    let relay = MockRelay::start(MockRelayData {
        required_bearer: Some("relay-tok".into()),
        ..Default::default()
    })
    .await;
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let dc = tempfile::tempdir().unwrap();
    let a = SyncService::new(da.path()).unwrap();
    let b = SyncService::new(db.path()).unwrap();
    let c = SyncService::new(dc.path()).unwrap();

    let group_id = uuid::Uuid::new_v4().to_string();
    let scope_a = Scope {
        token: id(),
        workspace_id: "ws-a".into(),
        group_id: group_id.clone(),
    };
    let scope_b = Scope {
        token: id(),
        workspace_id: "ws-b".into(),
        group_id: group_id.clone(),
    };
    let scope_c = Scope {
        token: id(),
        workspace_id: "ws-c".into(),
        group_id: group_id.clone(),
    };
    a.start_group(
        scope_a.clone(),
        Some(relay.url.clone()),
        Some("relay-tok".into()),
    )
    .unwrap();
    let inv = a.invite().unwrap();
    b.join_group(
        scope_b.clone(),
        SyncService::validate_invitation(inv.clone()).unwrap(),
    )
    .unwrap();

    // Push a valid event from A
    let event1 = json!({
        "protocol": 1,
        "groupId": group_id,
        "id": format!("{}:1", a.device_id()),
        "deviceId": a.device_id(),
        "sequence": 1,
        "clock": { a.device_id(): 0 },
        "changes": []
    });
    a.relay_request(
        scope_a.clone(),
        "relay/events/push",
        json!({ "events": [event1] }),
    )
    .await
    .unwrap();

    // Equivocation: pushing different ciphertext for same (deviceId, sequence) triggers 409 -> sync-equivocation
    let event1_fork = json!({
        "protocol": 1,
        "groupId": group_id,
        "id": format!("{}:1", a.device_id()),
        "deviceId": a.device_id(),
        "sequence": 1,
        "clock": { a.device_id(): 0 },
        "changes": [{ "store": "decks", "id": "d1", "before": null, "after": { "name": "fork" } }]
    });
    assert_eq!(
        a.relay_request(
            scope_a.clone(),
            "relay/events/push",
            json!({ "events": [event1_fork] }),
        )
        .await
        .unwrap_err(),
        "sync-equivocation"
    );

    // Wrong group key fails relay group authentication
    let mut wrong_key_inv = inv.clone();
    wrong_key_inv.group_key = URL_SAFE_NO_PAD.encode(crypto::generate_group_key().unwrap());
    c.join_group(
        scope_c.clone(),
        SyncService::validate_invitation(wrong_key_inv).unwrap(),
    )
    .unwrap();
    assert_eq!(
        c.relay_request(scope_c.clone(), "relay/status", json!({}))
            .await
            .unwrap_err(),
        "sync-authentication-failed"
    );

    // Wrong bearer token fails authentication
    let mut wrong_tok_inv = inv.clone();
    wrong_tok_inv.access_token = Some("wrong-tok".into());
    c.join_group(
        scope_c.clone(),
        SyncService::validate_invitation(wrong_tok_inv).unwrap(),
    )
    .unwrap();
    assert_eq!(
        c.relay_request(scope_c.clone(), "relay/status", json!({}))
            .await
            .unwrap_err(),
        "sync-authentication-failed"
    );

    // Tampered ciphertext rejected on pull
    let original_env = {
        let mut guard = relay.data.lock().unwrap();
        let map = guard.events.get_mut(&group_id).unwrap();
        let env = map.get_mut(&(a.device_id().to_owned(), 1)).unwrap();
        let saved = env.clone();
        let mut bytes = STANDARD.decode(&env.ciphertext).unwrap();
        bytes[0] ^= 0x55;
        env.ciphertext = STANDARD.encode(bytes);
        saved
    };
    assert_eq!(
        b.relay_request(
            scope_b.clone(),
            "relay/events/pull",
            json!({ "clock": {}, "limit": 10 }),
        )
        .await
        .unwrap_err(),
        "sync-decryption-failed"
    );

    // AAD replay attack: restore ciphertext but alter envelope sequence to 2
    {
        let mut guard = relay.data.lock().unwrap();
        let map = guard.events.get_mut(&group_id).unwrap();
        map.clear();
        let mut replayed = original_env.clone();
        replayed.sequence = 2;
        map.insert((a.device_id().to_owned(), 2), replayed);
    }
    assert_eq!(
        b.relay_request(
            scope_b.clone(),
            "relay/events/pull",
            json!({ "clock": {}, "limit": 10 }),
        )
        .await
        .unwrap_err(),
        "sync-decryption-failed"
    );

    // Rate limited 429 and protocol mismatch
    {
        let mut guard = relay.data.lock().unwrap();
        guard.force_status = Some(StatusCode::TOO_MANY_REQUESTS);
    }
    assert_eq!(
        b.relay_request(scope_b.clone(), "relay/status", json!({}))
            .await
            .unwrap_err(),
        "sync-rate-limited"
    );
    {
        let mut guard = relay.data.lock().unwrap();
        guard.force_status = None;
        guard.protocol_override = Some(99);
    }
    assert_eq!(
        b.check_relay(None, None, false).await.unwrap_err(),
        "sync-protocol-incompatible"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pause_cancel_and_workspace_switch_stop_inflight_and_reject_stale_scopes() {
    let relay = MockRelay::start(MockRelayData {
        delay: Duration::from_millis(250),
        ..Default::default()
    })
    .await;
    let dir = tempfile::tempdir().unwrap();
    let svc = SyncService::new(dir.path()).unwrap();
    let group_id = uuid::Uuid::new_v4().to_string();
    let scope = Scope {
        token: id(),
        workspace_id: "ws-cancel".into(),
        group_id: group_id.clone(),
    };
    svc.start_group(scope.clone(), Some(relay.url.clone()), None)
        .unwrap();

    // Pause blocks invite and relay requests
    svc.pause(true).unwrap();
    assert_eq!(svc.invite().unwrap_err(), "sync-paused");
    assert_eq!(
        svc.relay_request(scope.clone(), "relay/status", json!({}))
            .await
            .unwrap_err(),
        "sync-paused"
    );
    svc.pause(false).unwrap();

    // In-flight request is cancelled by cancel()
    let inflight = {
        let s = svc.clone();
        let sc = scope.clone();
        tokio::spawn(async move { s.relay_request(sc, "relay/status", json!({})).await })
    };
    tokio::time::sleep(Duration::from_millis(30)).await;
    svc.cancel().unwrap();
    assert_eq!(inflight.await.unwrap().unwrap_err(), "sync-cancelled");

    // Workspace switch cancels in-flight request and rejects stale scope without polluting new errors
    let inflight2 = {
        let s = svc.clone();
        let sc = scope.clone();
        tokio::spawn(async move { s.relay_request(sc, "relay/status", json!({})).await })
    };
    tokio::time::sleep(Duration::from_millis(30)).await;
    let next_scope = Scope {
        token: id(),
        workspace_id: "ws-next".into(),
        group_id: uuid::Uuid::new_v4().to_string(),
    };
    svc.activate(next_scope.clone()).unwrap();
    assert!(inflight2.await.unwrap().is_err());
    assert_eq!(
        svc.relay_request(scope, "relay/status", json!({}))
            .await
            .unwrap_err(),
        "sync-workspace-changed"
    );
    assert!(
        svc.status().unwrap()["errors"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn invitation_validation_rejects_bad_version_group_url_key_and_token() {
    let valid_key = URL_SAFE_NO_PAD.encode([7u8; 32]);
    let base = Invitation {
        version: 2,
        group_id: uuid::Uuid::new_v4().to_string(),
        relay_url: "https://relay.example.com".into(),
        group_key: valid_key,
        access_token: None,
    };
    assert!(SyncService::validate_invitation(base.clone()).is_ok());

    let mut bad_ver = base.clone();
    bad_ver.version = 1;
    assert_eq!(
        SyncService::validate_invitation(bad_ver).unwrap_err(),
        "sync-protocol-incompatible"
    );

    let mut bad_group = base.clone();
    bad_group.group_id = "../escape".into();
    assert_eq!(
        SyncService::validate_invitation(bad_group).unwrap_err(),
        "sync-invalid-invitation"
    );

    let mut bad_url = base.clone();
    bad_url.relay_url = "http://relay.example.com".into();
    assert_eq!(
        SyncService::validate_invitation(bad_url).unwrap_err(),
        "sync-invalid-relay-url"
    );

    let mut bad_key = base.clone();
    bad_key.group_key = URL_SAFE_NO_PAD.encode([7u8; 16]);
    assert_eq!(
        SyncService::validate_invitation(bad_key).unwrap_err(),
        "sync-invalid-invitation"
    );

    let mut bad_tok = base;
    bad_tok.access_token = Some("bad\r\ntoken".into());
    assert_eq!(
        SyncService::validate_invitation(bad_tok).unwrap_err(),
        "sync-invalid-token"
    );
}

#[test]
fn per_workspace_relay_groups_isolate_restored_backup_leave_and_migrate_legacy_rows() {
    let dir = tempfile::tempdir().unwrap();
    let svc = SyncService::new(dir.path()).unwrap();
    let group_id = uuid::Uuid::new_v4().to_string();
    let original_scope = Scope {
        token: id(),
        workspace_id: "ws-original".into(),
        group_id: group_id.clone(),
    };
    let backup_scope = Scope {
        token: id(),
        workspace_id: "ws-restored-backup".into(),
        group_id: group_id.clone(),
    };

    svc.start_group(
        original_scope.clone(),
        Some("https://relay.example.com".into()),
        Some("orig-token".into()),
    )
    .unwrap();
    let orig_invite = svc.invite().unwrap();

    // Restored backup copy has a distinct workspace_id; leaving sync in the backup copy
    // must NEVER delete the original workspace's group key or relay credentials.
    svc.leave_group(&backup_scope.workspace_id, &group_id)
        .unwrap();
    svc.activate(original_scope.clone()).unwrap();
    assert_eq!(svc.status().unwrap()["enabled"], true);
    assert_eq!(svc.invite().unwrap().group_key, orig_invite.group_key);

    // Even if backup joined the same group with its own row and then leaves, original stays intact.
    let backup_group = SyncService::validate_invitation(orig_invite.clone()).unwrap();
    svc.join_group(backup_scope.clone(), backup_group).unwrap();
    svc.leave_group(&backup_scope.workspace_id, &group_id)
        .unwrap();
    svc.activate(original_scope).unwrap();
    assert_eq!(svc.status().unwrap()["enabled"], true);
    assert_eq!(svc.invite().unwrap().group_key, orig_invite.group_key);
    assert_eq!(
        svc.invite().unwrap().access_token.as_deref(),
        Some("orig-token")
    );
    drop(svc);

    // Verify legacy single-column `relay_groups(group_id PRIMARY KEY, ...)` schema migrates cleanly.
    let legacy_dir = tempfile::tempdir().unwrap();
    let db_dir = legacy_dir.path().join("device-sync");
    std::fs::create_dir_all(&db_dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&db_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let db_path = db_dir.join("device-sync.sqlite3");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE relay_identity(slot INTEGER PRIMARY KEY CHECK(slot=1), device_id TEXT NOT NULL, name TEXT NOT NULL);
             INSERT INTO relay_identity VALUES(1, 'legacy-device-id-1234', 'Legacy');
             CREATE TABLE relay_groups(group_id TEXT PRIMARY KEY, relay_url TEXT NOT NULL, group_key BLOB NOT NULL, access_token TEXT NOT NULL DEFAULT '');",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO relay_groups VALUES(?1, 'https://legacy.example.com', ?2, 'legacy-tok')",
            rusqlite::params![&group_id, [9u8; 32].as_slice()],
        )
        .unwrap();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&db_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let migrated = SyncService::new(legacy_dir.path()).unwrap();
    let migrated_scope = Scope {
        token: id(),
        workspace_id: "ws-migrated".into(),
        group_id: group_id.clone(),
    };
    migrated.activate(migrated_scope).unwrap();
    assert_eq!(migrated.status().unwrap()["enabled"], true);
    assert_eq!(
        migrated.invite().unwrap().group_key,
        URL_SAFE_NO_PAD.encode([9u8; 32])
    );
}

#[cfg(windows)]
#[test]
fn windows_identity_directory_and_database_have_protected_current_user_acl() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::{
            Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
            DACL_SECURITY_INFORMATION, GetSecurityDescriptorControl, SE_DACL_PROTECTED,
        },
    };
    let temp = tempfile::tempdir().unwrap();
    let service = SyncService::new(temp.path()).unwrap();
    let mut options = std::fs::OpenOptions::new();
    use std::os::windows::fs::OpenOptionsExt;
    options.read(true).custom_flags(0x02000000);
    for path in [
        temp.path().join("device-sync"),
        temp.path().join("device-sync/device-sync.sqlite3"),
    ] {
        let file = options.open(path).unwrap();
        let mut descriptor = std::ptr::null_mut();
        // SAFETY: file is live and descriptor points to a valid output pointer.
        assert_eq!(
            unsafe {
                GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut descriptor,
                )
            },
            0
        );
        let mut control = 0;
        let mut revision = 0;
        // SAFETY: GetSecurityInfo returned a security descriptor which remains allocated.
        assert_ne!(
            unsafe { GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) },
            0
        );
        assert_ne!(control & SE_DACL_PROTECTED, 0);
        // SAFETY: ownership of this LocalAlloc allocation was returned by GetSecurityInfo.
        unsafe {
            LocalFree(descriptor);
        }
    }
    drop(service);
}
