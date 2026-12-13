use base64::{Engine, engine::general_purpose::STANDARD};
use repeaty_sync_relay::{CHUNK_SIZE, PROTOCOL_VERSION, config::Config, serve};
use reqwest::{Client, Response, StatusCode};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::TempDir;
use tokio::{net::TcpListener, sync::oneshot, task::JoinHandle};

struct TestServer {
    addr: SocketAddr,
    base_url: String,
    shutdown: Option<oneshot::Sender<()>>,
    handle: Option<JoinHandle<Result<(), String>>>,
}

impl TestServer {
    async fn start(config: Config) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = oneshot::channel::<()>();
        let handle = tokio::spawn(async move {
            serve(listener, config, async move {
                let _ = rx.await;
            })
            .await
        });
        Self {
            addr,
            base_url: format!("http://{addr}"),
            shutdown: Some(tx),
            handle: Some(handle),
        }
    }

    async fn stop(mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.handle.take() {
            handle.await.unwrap().unwrap();
        }
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

fn hex_sha256(input: &str) -> String {
    format!("{:x}", Sha256::digest(input.as_bytes()))
}

fn b64_nonce(seed: u8) -> String {
    STANDARD.encode([seed; 12])
}

fn b64_ciphertext(bytes: &[u8]) -> String {
    let mut payload = bytes.to_vec();
    if payload.len() < 16 {
        payload.resize(16, 0xaa);
    }
    STANDARD.encode(payload)
}

fn auth_req(
    client: &Client,
    method: reqwest::Method,
    url: String,
    group_auth: &str,
    device_id: &str,
    bearer: Option<&str>,
) -> reqwest::RequestBuilder {
    let mut req = client
        .request(method, url)
        .header("X-Repeaty-Protocol", PROTOCOL_VERSION.to_string())
        .header("X-Repeaty-Group-Auth", group_auth)
        .header("X-Repeaty-Device-Id", device_id);
    if let Some(tok) = bearer {
        req = req.bearer_auth(tok);
    }
    req
}

async fn json_body(resp: Response) -> (StatusCode, Value) {
    let status = resp.status();
    let val = resp.json::<Value>().await.unwrap();
    (status, val)
}

#[tokio::test]
async fn full_nine_endpoints_and_persistence_across_restart() {
    let tmp = TempDir::new().unwrap();
    let group_id = "550e8400-e29b-41d4-a716-446655440000";
    let group_auth = hex_sha256("group-secret-auth-1");
    let wrong_auth = hex_sha256("group-secret-auth-wrong");
    let dev_a = "device_a";
    let dev_b = "device_b";
    let obj_key = hex_sha256("opaque-object-1");
    let empty_obj_key = hex_sha256("opaque-empty-object");

    let client = Client::new();
    let server = TestServer::start(Config::for_data_dir(tmp.path())).await;

    // 1. GET /v1/health
    let (st, body) = json_body(
        client
            .get(format!("{}/v1/health", server.base_url))
            .header("X-Repeaty-Protocol", "2")
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({ "protocol": 2, "status": "ok" }));

    // 2. GET /v1/groups/{groupId}/status (TOFU binds group_auth)
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/status", server.base_url),
            &group_auth,
            dev_a,
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "protocol": 2, "groupId": group_id, "receivedClock": {} })
    );

    // Wrong group auth -> 401
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/{group_id}/status", server.base_url),
        &wrong_auth,
        dev_a,
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // 3. POST /v1/groups/{groupId}/events (out-of-order + idempotent + equivocation)
    let env_a1 = json!({
        "deviceId": dev_a,
        "sequence": 1,
        "nonce": b64_nonce(1),
        "ciphertext": b64_ciphertext(b"opaque-event-a-1"),
    });
    let env_a3 = json!({
        "deviceId": dev_a,
        "sequence": 3,
        "nonce": b64_nonce(3),
        "ciphertext": b64_ciphertext(b"opaque-event-a-3"),
    });
    let env_b2 = json!({
        "deviceId": dev_b,
        "sequence": 2,
        "nonce": b64_nonce(22),
        "ciphertext": b64_ciphertext(b"opaque-event-b-2"),
    });

    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({ "events": [env_a1, env_a3, env_b2] }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    // dev_a has {1, 3} -> contiguous frontier is 1; dev_b has only {2} -> no frontier yet
    assert_eq!(body, json!({ "receivedClock": { "device_a": 1 } }));

    // Re-pushing identical event is idempotent
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({ "events": [env_a1] }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({ "receivedClock": { "device_a": 1 } }));

    // Equivocation (different ciphertext for same (dev_a, 1)) -> 409 and rolls back batch
    let env_a1_fork = json!({
        "deviceId": dev_a,
        "sequence": 1,
        "nonce": b64_nonce(1),
        "ciphertext": b64_ciphertext(b"FORKED-ciphertext"),
    });
    let env_a2_in_bad_batch = json!({
        "deviceId": dev_a,
        "sequence": 2,
        "nonce": b64_nonce(2),
        "ciphertext": b64_ciphertext(b"opaque-event-a-2"),
    });
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{group_id}/events", server.base_url),
        &group_auth,
        dev_a,
        None,
    )
    .json(&json!({ "events": [env_a2_in_bad_batch, env_a1_fork] }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::CONFLICT);

    // Also equivocation when nonce differs with same ciphertext
    let env_a1_nonce_fork = json!({
        "deviceId": dev_a,
        "sequence": 1,
        "nonce": b64_nonce(99),
        "ciphertext": b64_ciphertext(b"opaque-event-a-1"),
    });
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{group_id}/events", server.base_url),
        &group_auth,
        dev_a,
        None,
    )
    .json(&json!({ "events": [env_a1_nonce_fork] }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::CONFLICT);

    // Fill missing gaps (dev_a:2 and dev_b:1) -> contiguous clocks jump to {dev_a: 3, dev_b: 2}
    let env_b1 = json!({
        "deviceId": dev_b,
        "sequence": 1,
        "nonce": b64_nonce(21),
        "ciphertext": b64_ciphertext(b"opaque-event-b-1"),
    });
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            dev_b,
            None,
        )
        .json(&json!({ "events": [env_a2_in_bad_batch, env_b1] }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "receivedClock": { "device_a": 3, "device_b": 2 } })
    );

    // 4. POST /v1/groups/{groupId}/events/pull (ordering + filtering + limit)
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            dev_b,
            None,
        )
        .json(&json!({ "clock": { "device_a": 1 }, "limit": 3 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let pulled = body["events"].as_array().unwrap();
    assert_eq!(pulled.len(), 3);
    assert_eq!(pulled[0]["deviceId"], dev_a);
    assert_eq!(pulled[0]["sequence"], 2);
    assert_eq!(pulled[1]["deviceId"], dev_a);
    assert_eq!(pulled[1]["sequence"], 3);
    assert_eq!(pulled[2]["deviceId"], dev_b);
    assert_eq!(pulled[2]["sequence"], 1);

    // 5. GET /v1/groups/{groupId}/objects (initially empty)
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/objects", server.base_url),
            &group_auth,
            dev_a,
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({ "chunkSize": CHUNK_SIZE, "objects": [] }));

    // 6. POST /init for a 2-chunk object
    let meta_nonce = b64_nonce(50);
    let meta_ct = b64_ciphertext(b"encrypted-object-meta");
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/init",
                server.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({
            "metaNonce": meta_nonce,
            "metaCiphertext": meta_ct,
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "complete": false, "received": [], "chunkSize": CHUNK_SIZE })
    );

    // 7. PUT chunk 1 (offset 262144) first to test out-of-order + resumable upload
    let chunk1_nonce = b64_nonce(61);
    let chunk1_ct = b64_ciphertext(b"encrypted-chunk-one-payload");
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/{CHUNK_SIZE}",
                server.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({
            "offset": CHUNK_SIZE,
            "nonce": chunk1_nonce,
            "ciphertext": chunk1_ct,
        }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "complete": false, "received": [1], "chunkSize": CHUNK_SIZE })
    );

    // Finish while chunk 0 is missing -> 400
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!(
            "{}/v1/groups/{group_id}/objects/{obj_key}/finish",
            server.base_url
        ),
        &group_auth,
        dev_a,
        None,
    )
    .json(&json!({ "chunkCount": 2 }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Verify chunk file is stored under hashed group_id path with immutable nonce/generation name (never raw group_id)
    let expected_obj_dir = tmp
        .path()
        .join("objects")
        .join(hex_sha256(group_id))
        .join(&obj_key);
    let chunk_files: Vec<String> = std::fs::read_dir(&expected_obj_dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(chunk_files.len(), 1);
    assert!(
        chunk_files[0].starts_with("1-") && chunk_files[0].ends_with(".bin"),
        "unexpected immutable chunk filename: {}",
        chunk_files[0]
    );
    assert!(!tmp.path().join("objects").join(group_id).exists());

    // Restart server against the SAME data_dir!
    server.stop().await;
    let restarted = TestServer::start(Config::for_data_dir(tmp.path())).await;

    // Verify auth hash persisted (not plaintext) in SQLite and still rejects wrong auth
    {
        let conn = Connection::open(tmp.path().join("relay.sqlite3")).unwrap();
        let stored_hash: Vec<u8> = conn
            .query_row(
                "SELECT auth_token_hash FROM groups WHERE group_id = ?1",
                [group_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_hash.len(), 32);
        assert_eq!(
            stored_hash,
            Sha256::digest(group_auth.as_bytes()).as_slice()
        );
        assert_ne!(stored_hash, group_auth.as_bytes());
    }
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/{group_id}/status", restarted.base_url),
        &wrong_auth,
        dev_a,
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Events & receivedClock survived restart
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/status", restarted.base_url),
            &group_auth,
            dev_a,
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body["receivedClock"],
        json!({ "device_a": 3, "device_b": 2 })
    );

    // Re-init after restart (with fresh nonce, simulating desktop resume) returns received: [1]
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/init",
                restarted.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce(51),
            "metaCiphertext": b64_ciphertext(b"fresh-nonce-reinit-meta"),
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "complete": false, "received": [1], "chunkSize": CHUNK_SIZE })
    );

    // Upload chunk 0 (full 256 KiB plaintext + 16-byte tag) and finish
    let chunk0_nonce = b64_nonce(60);
    let chunk0_ct = STANDARD.encode(vec![0x5au8; CHUNK_SIZE as usize + 16]);
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                restarted.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({
            "offset": 0,
            "nonce": chunk0_nonce,
            "ciphertext": chunk0_ct,
        }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "complete": false, "received": [0, 1], "chunkSize": CHUNK_SIZE })
    );

    // 9. POST /finish -> { complete: true }
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/finish",
                restarted.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({ "chunkCount": 2 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({ "complete": true }));

    // 8. GET chunks 0 and 1 back byte-for-byte
    let (st, got0) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                restarted.base_url
            ),
            &group_auth,
            dev_b,
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        got0,
        json!({ "offset": 0, "nonce": chunk0_nonce, "ciphertext": chunk0_ct })
    );

    let (st, got1) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/{CHUNK_SIZE}",
                restarted.base_url
            ),
            &group_auth,
            dev_b,
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        got1,
        json!({ "offset": CHUNK_SIZE, "nonce": chunk1_nonce, "ciphertext": chunk1_ct })
    );

    // Missing chunk -> 404
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!(
            "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/{}",
            restarted.base_url,
            CHUNK_SIZE * 2
        ),
        &group_auth,
        dev_b,
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Empty object (chunkCount == 0) init + finish succeeds
    let (st, _) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{empty_obj_key}/init",
                restarted.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce(70),
            "metaCiphertext": b64_ciphertext(b"empty-doc-meta"),
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{empty_obj_key}/finish",
                restarted.base_url
            ),
            &group_auth,
            dev_a,
            None,
        )
        .json(&json!({ "chunkCount": 0 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({ "complete": true }));

    // List objects shows both completed objects with original metadata preserved
    let (st, listed) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/objects", restarted.base_url),
            &group_auth,
            dev_b,
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(listed["chunkSize"], CHUNK_SIZE);
    let objs = listed["objects"].as_array().unwrap();
    assert_eq!(objs.len(), 2);
    let main_obj = objs.iter().find(|o| o["objectKey"] == obj_key).unwrap();
    assert_eq!(main_obj["metaNonce"], meta_nonce);
    assert_eq!(main_obj["metaCiphertext"], meta_ct);
    assert_eq!(main_obj["complete"], true);

    restarted.stop().await;
}

#[tokio::test]
async fn pull_caps_limit_at_128_and_orders_by_device_then_sequence() {
    let tmp = TempDir::new().unwrap();
    let server = TestServer::start(Config::for_data_dir(tmp.path())).await;
    let client = Client::new();
    let group_id = "pull-cap-group";
    let group_auth = hex_sha256("pull-cap-auth");

    let events: Vec<Value> = (1..=140u64)
        .map(|seq| {
            json!({
                "deviceId": "dev-1",
                "sequence": seq,
                "nonce": b64_nonce((seq % 250) as u8),
                "ciphertext": b64_ciphertext(format!("payload-{seq}").as_bytes()),
            })
        })
        .collect();
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({ "events": events }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["receivedClock"]["dev-1"], 140);

    // Request limit 256 -> capped at 128
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            "dev-2",
            None,
        )
        .json(&json!({ "clock": {}, "limit": 256 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let batch1 = body["events"].as_array().unwrap();
    assert_eq!(batch1.len(), 128);
    assert_eq!(batch1.first().unwrap()["sequence"], 1);
    assert_eq!(batch1.last().unwrap()["sequence"], 128);

    // Pull remaining 12 events
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            "dev-2",
            None,
        )
        .json(&json!({ "clock": { "dev-1": 128 }, "limit": 128 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let batch2 = body["events"].as_array().unwrap();
    assert_eq!(batch2.len(), 12);
    assert_eq!(batch2.first().unwrap()["sequence"], 129);
    assert_eq!(batch2.last().unwrap()["sequence"], 140);

    server.stop().await;
}

#[tokio::test]
async fn bearer_token_required_on_all_endpoints_including_health_and_cli_healthcheck() {
    let tmp = TempDir::new().unwrap();
    let token = "super-secret-relay-bearer-token";
    let config = Config::for_data_dir(tmp.path())
        .with_access_token(token)
        .unwrap();
    let server = TestServer::start(config).await;
    let client = Client::new();
    let group_id = "bearer-group";
    let group_auth = hex_sha256("bearer-group-auth");

    // Health without token -> 401
    let st = client
        .get(format!("{}/v1/health", server.base_url))
        .header("X-Repeaty-Protocol", "2")
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Health with wrong token -> 401
    let st = client
        .get(format!("{}/v1/health", server.base_url))
        .header("X-Repeaty-Protocol", "2")
        .bearer_auth("wrong-token")
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Health with right token -> 200
    let (st, body) = json_body(
        client
            .get(format!("{}/v1/health", server.base_url))
            .header("X-Repeaty-Protocol", "2")
            .bearer_auth(token)
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({ "protocol": 2, "status": "ok" }));

    // Group endpoint without bearer -> 401
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/{group_id}/status", server.base_url),
        &group_auth,
        "dev-a",
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Group endpoint with valid bearer -> 200
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/{group_id}/status", server.base_url),
        &group_auth,
        "dev-a",
        Some(token),
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::OK);

    // Built-in --healthcheck binary probe works with token and fails with wrong token
    let bin = PathBuf::from(env!("CARGO_BIN_EXE_repeaty-sync-relay"));
    let bind = server.addr.to_string();
    let ok_bin = bin.clone();
    let ok_bind = bind.clone();
    let ok_status = tokio::task::spawn_blocking(move || {
        Command::new(&ok_bin)
            .arg("--healthcheck")
            .env("REPEATY_RELAY_BIND", ok_bind)
            .env("REPEATY_RELAY_ACCESS_TOKEN", token)
            .status()
            .unwrap()
    })
    .await
    .unwrap();
    assert!(ok_status.success());

    let fail_status = tokio::task::spawn_blocking(move || {
        Command::new(&bin)
            .arg("--healthcheck")
            .env("REPEATY_RELAY_BIND", bind)
            .env("REPEATY_RELAY_ACCESS_TOKEN", "wrong-token")
            .status()
            .unwrap()
    })
    .await
    .unwrap();
    assert!(!fail_status.success());

    server.stop().await;
}

#[tokio::test]
async fn quotas_body_limit_and_max_groups_return_413() {
    let tmp = TempDir::new().unwrap();
    let mut config = Config::for_data_dir(tmp.path());
    config.max_groups = 1;
    config.max_group_bytes = 200;
    config.max_body_bytes = 1024;
    let server = TestServer::start(config).await;
    let client = Client::new();

    let g1 = "group-one";
    let g1_auth = hex_sha256("auth-1");
    let g2 = "group-two";
    let g2_auth = hex_sha256("auth-2");

    // First group succeeds
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/{g1}/status", server.base_url),
        &g1_auth,
        "dev-1",
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::OK);

    // Second group exceeds max_groups=1 -> 413
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/{g2}/status", server.base_url),
        &g2_auth,
        "dev-1",
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);

    // Exceeding max_group_bytes (200 bytes) on event push -> 413
    let big_ct = b64_ciphertext(&vec![0x42u8; 220]);
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{g1}/events", server.base_url),
        &g1_auth,
        "dev-1",
        None,
    )
    .json(&json!({
        "events": [{
            "deviceId": "dev-1",
            "sequence": 1,
            "nonce": b64_nonce(1),
            "ciphertext": big_ct,
        }]
    }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);

    // Exceeding max_body_bytes (1024 bytes) via DefaultBodyLimit -> 413
    let huge_body = format!(r#"{{"events":[],"padding":"{}"}}"#, "x".repeat(2048));
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{g1}/events", server.base_url),
        &g1_auth,
        "dev-1",
        None,
    )
    .header("Content-Type", "application/json")
    .body(huge_body)
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);

    // Exceeding max_group_bytes on object chunk -> 413
    let obj_key = hex_sha256("quota-obj");
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{g1}/objects/{obj_key}/init", server.base_url),
        &g1_auth,
        "dev-1",
        None,
    )
    .json(&json!({
        "metaNonce": b64_nonce(2),
        "metaCiphertext": b64_ciphertext(b"tiny-meta-payload"),
        "chunkSize": CHUNK_SIZE,
    }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::OK);

    let st = auth_req(
        &client,
        reqwest::Method::PUT,
        format!(
            "{}/v1/groups/{g1}/objects/{obj_key}/chunks/0",
            server.base_url
        ),
        &g1_auth,
        "dev-1",
        None,
    )
    .json(&json!({
        "offset": 0,
        "nonce": b64_nonce(3),
        "ciphertext": b64_ciphertext(&vec![0x11u8; 250]),
    }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);

    // Ensure no orphan chunk file was written on quota rejection
    let obj_dir = Path::new(tmp.path())
        .join("objects")
        .join(hex_sha256(g1))
        .join(&obj_key);
    assert!(
        !obj_dir.exists() || std::fs::read_dir(&obj_dir).unwrap().next().is_none(),
        "expected no orphan chunk files on quota rejection"
    );

    server.stop().await;
}

#[tokio::test]
async fn rate_limit_returns_429_with_retry_after_per_group_and_health() {
    let tmp = TempDir::new().unwrap();
    let mut config = Config::for_data_dir(tmp.path());
    config.rate_limit_per_min = 3;
    let server = TestServer::start(config).await;
    let client = Client::new();

    // 3 health checks succeed, 4th returns 429
    for _ in 0..3 {
        let st = client
            .get(format!("{}/v1/health", server.base_url))
            .header("X-Repeaty-Protocol", "2")
            .send()
            .await
            .unwrap()
            .status();
        assert_eq!(st, StatusCode::OK);
    }
    let resp = client
        .get(format!("{}/v1/health", server.base_url))
        .header("X-Repeaty-Protocol", "2")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(resp.headers().contains_key("retry-after"));

    // Per-group rate limit: group-a gets 3 requests then 429; group-b still gets 200
    let auth_a = hex_sha256("rl-auth-a");
    let auth_b = hex_sha256("rl-auth-b");
    for _ in 0..3 {
        let st = auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/group-a/status", server.base_url),
            &auth_a,
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap()
        .status();
        assert_eq!(st, StatusCode::OK);
    }
    let resp = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/group-a/status", server.base_url),
        &auth_a,
        "dev-1",
        None,
    )
    .send()
    .await
    .unwrap();
    assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(resp.headers().contains_key("retry-after"));

    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!("{}/v1/groups/group-b/status", server.base_url),
        &auth_b,
        "dev-1",
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::OK);

    server.stop().await;
}

#[tokio::test]
async fn invalid_headers_ids_offsets_and_payloads_return_400() {
    let tmp = TempDir::new().unwrap();
    let server = TestServer::start(Config::for_data_dir(tmp.path())).await;
    let client = Client::new();
    let group_id = "valid-group-1";
    let group_auth = hex_sha256("valid-auth-1");
    let obj_key = hex_sha256("valid-obj-1");

    // Missing or wrong X-Repeaty-Protocol -> 400
    assert_eq!(
        client
            .get(format!("{}/v1/health", server.base_url))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        client
            .get(format!("{}/v1/health", server.base_url))
            .header("X-Repeaty-Protocol", "1")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // Invalid group_id -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/bad.group$id/status", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Missing device id -> 400
    assert_eq!(
        client
            .get(format!("{}/v1/groups/{group_id}/status", server.base_url))
            .header("X-Repeaty-Protocol", "2")
            .header("X-Repeaty-Group-Auth", &group_auth)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // Missing group auth -> 401; malformed group auth -> 400
    assert_eq!(
        client
            .get(format!("{}/v1/groups/{group_id}/status", server.base_url))
            .header("X-Repeaty-Protocol", "2")
            .header("X-Repeaty-Device-Id", "dev-1")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/status", server.base_url),
            "not-64-lowercase-hex",
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Invalid objectKey -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/NotHex/init",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce(1),
            "metaCiphertext": b64_ciphertext(b"meta"),
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Invalid chunkSize in init -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/init",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce(1),
            "metaCiphertext": b64_ciphertext(b"meta"),
            "chunkSize": 1024,
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Initialize valid object to test offset rejections
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/init",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce(1),
            "metaCiphertext": b64_ciphertext(b"meta"),
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    // Non-multiple-of-262144 offset -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/100",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "offset": 100,
            "nonce": b64_nonce(2),
            "ciphertext": b64_ciphertext(b"chunk"),
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Non-numeric offset -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/not-a-num",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Path offset != body offset -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "offset": CHUNK_SIZE,
            "nonce": b64_nonce(2),
            "ciphertext": b64_ciphertext(b"chunk"),
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Invalid event sequence 0 and bad nonce length -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "events": [{
                "deviceId": "dev-1",
                "sequence": 0,
                "nonce": b64_nonce(1),
                "ciphertext": b64_ciphertext(b"bad-seq"),
            }]
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "events": [{
                "deviceId": "dev-1",
                "sequence": 1,
                "nonce": STANDARD.encode([0u8; 8]),
                "ciphertext": b64_ciphertext(b"bad-nonce"),
            }]
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Pull limit == 0 -> 400
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({ "clock": {}, "limit": 0 }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Finish on non-existent object -> 404
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{}/finish",
                server.base_url,
                hex_sha256("missing-obj")
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({ "chunkCount": 0 }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::NOT_FOUND
    );

    server.stop().await;
}

#[tokio::test]
async fn chunk_retry_before_finish_and_immutability_after_finish() {
    let tmp = TempDir::new().unwrap();
    let server = TestServer::start(Config::for_data_dir(tmp.path())).await;
    let client = Client::new();
    let group_id = "chunk-immutability-group";
    let group_auth = hex_sha256("chunk-immutability-auth");
    let obj_key = hex_sha256("chunk-immutability-obj");

    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/init",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce(1),
            "metaCiphertext": b64_ciphertext(b"obj-meta"),
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    // Upload chunk 0, then overwrite chunk 0 with fresh nonce before finish (simulating retry)
    let first_payload = json!({
        "offset": 0,
        "nonce": b64_nonce(10),
        "ciphertext": b64_ciphertext(b"first-attempt-chunk"),
    });
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&first_payload)
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    let retry_payload = json!({
        "offset": 0,
        "nonce": b64_nonce(11),
        "ciphertext": b64_ciphertext(b"retry-attempt-chunk"),
    });
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&retry_payload)
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    // Finish object
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/finish",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({ "chunkCount": 1 }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    // Identical retry after finish -> idempotent 200
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&retry_payload)
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    // Mutating finalized chunk with different ciphertext -> 409 Conflict
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::PUT,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "offset": 0,
            "nonce": b64_nonce(12),
            "ciphertext": b64_ciphertext(b"tampered-after-finish"),
        }))
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::CONFLICT
    );

    // Verify stored chunk still equals retry_payload
    let (st, got) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!(
                "{}/v1/groups/{group_id}/objects/{obj_key}/chunks/0",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(got, retry_payload);

    server.stop().await;
}

#[tokio::test]
async fn cors_headers_are_disabled_by_default_and_restricted_to_allowlist_when_configured() {
    let client = Client::new();

    // 1. Default config: no CORS headers emitted
    let dir_default = TempDir::new().unwrap();
    let server_default = TestServer::start(Config::for_data_dir(dir_default.path())).await;
    let resp = client
        .get(format!("{}/v1/health", server_default.base_url))
        .header("X-Repeaty-Protocol", PROTOCOL_VERSION.to_string())
        .header("Origin", "https://repeaty.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.headers().get("access-control-allow-origin").is_none());
    server_default.stop().await;

    // 2. Explicit allowlist: allowed origin gets preflight + ACAO; disallowed origin is rejected
    let dir_cors = TempDir::new().unwrap();
    let cfg = Config::for_data_dir(dir_cors.path())
        .with_access_token("cors-test-token")
        .unwrap()
        .with_cors_origins(["https://repeaty.example.com", "http://localhost:5173"])
        .unwrap();
    let server_cors = TestServer::start(cfg).await;

    let preflight_ok = client
        .request(
            reqwest::Method::OPTIONS,
            format!("{}/v1/health", server_cors.base_url),
        )
        .header("Origin", "https://repeaty.example.com")
        .header("Access-Control-Request-Method", "GET")
        .header(
            "Access-Control-Request-Headers",
            "Authorization, X-Repeaty-Protocol",
        )
        .send()
        .await
        .unwrap();
    assert_eq!(preflight_ok.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        preflight_ok
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("https://repeaty.example.com")
    );
    assert!(
        preflight_ok
            .headers()
            .get("access-control-allow-headers")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("X-Repeaty-Group-Auth")
    );
    assert!(
        preflight_ok
            .headers()
            .get("access-control-allow-credentials")
            .is_none()
    );

    let preflight_denied = client
        .request(
            reqwest::Method::OPTIONS,
            format!("{}/v1/health", server_cors.base_url),
        )
        .header("Origin", "https://evil.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(preflight_denied.status(), StatusCode::FORBIDDEN);
    assert!(
        preflight_denied
            .headers()
            .get("access-control-allow-origin")
            .is_none()
    );

    let health_ok = client
        .get(format!("{}/v1/health", server_cors.base_url))
        .header("X-Repeaty-Protocol", PROTOCOL_VERSION.to_string())
        .bearer_auth("cors-test-token")
        .header("Origin", "https://repeaty.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(health_ok.status(), StatusCode::OK);
    assert_eq!(
        health_ok
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("https://repeaty.example.com")
    );
    assert_eq!(
        health_ok
            .headers()
            .get("access-control-expose-headers")
            .and_then(|v| v.to_str().ok()),
        Some("Retry-After")
    );

    let health_denied_origin = client
        .get(format!("{}/v1/health", server_cors.base_url))
        .header("X-Repeaty-Protocol", PROTOCOL_VERSION.to_string())
        .bearer_auth("cors-test-token")
        .header("Origin", "https://evil.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(health_denied_origin.status(), StatusCode::OK);
    assert!(
        health_denied_origin
            .headers()
            .get("access-control-allow-origin")
            .is_none()
    );

    server_cors.stop().await;
}

#[tokio::test]
async fn out_of_order_event_gap_backfills_idempotently_while_rejecting_equivocation() {
    let dir = TempDir::new().unwrap();
    let cfg = Config::for_data_dir(dir.path())
        .with_access_token("gap-token")
        .unwrap();
    let server = TestServer::start(cfg).await;
    let client = Client::new();

    let group_id = "11111111-2222-4333-8444-555555555555";
    let auth = hex_sha256("gap-auth-secret");
    let nonce_1 = STANDARD.encode([1u8; 12]);
    let nonce_2 = STANDARD.encode([2u8; 12]);
    let nonce_2_alt = STANDARD.encode([9u8; 12]);
    let ct_1 = STANDARD.encode([0x11u8; 32]);
    let ct_2 = STANDARD.encode([0x22u8; 32]);
    let ct_2_alt = STANDARD.encode([0x99u8; 32]);

    // Sequence 2 arrives first (gap at 1): relay stores it, receivedClock stays empty.
    let push_gap = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{group_id}/events", server.base_url),
        &auth,
        "devA",
        Some("gap-token"),
    )
    .json(&json!({
        "events": [{
            "deviceId": "devA",
            "sequence": 2,
            "nonce": nonce_2,
            "ciphertext": ct_2,
        }]
    }))
    .send()
    .await
    .unwrap();
    assert_eq!(push_gap.status(), StatusCode::OK);
    let body_gap: Value = push_gap.json().await.unwrap();
    assert_eq!(body_gap["receivedClock"], json!({}));

    // Re-pushing [1, 2] with identical deterministic ciphertext for #2 backfills the gap cleanly.
    let push_backfill = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{group_id}/events", server.base_url),
        &auth,
        "devA",
        Some("gap-token"),
    )
    .json(&json!({
        "events": [
            {
                "deviceId": "devA",
                "sequence": 1,
                "nonce": nonce_1,
                "ciphertext": ct_1,
            },
            {
                "deviceId": "devA",
                "sequence": 2,
                "nonce": nonce_2,
                "ciphertext": ct_2,
            }
        ]
    }))
    .send()
    .await
    .unwrap();
    assert_eq!(push_backfill.status(), StatusCode::OK);
    let body_backfill: Value = push_backfill.json().await.unwrap();
    assert_eq!(body_backfill["receivedClock"], json!({ "devA": 2 }));

    // Pushing a different ciphertext/nonce for #2 is still rejected as true equivocation.
    let push_equiv = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{group_id}/events", server.base_url),
        &auth,
        "devA",
        Some("gap-token"),
    )
    .json(&json!({
        "events": [{
            "deviceId": "devA",
            "sequence": 2,
            "nonce": nonce_2_alt,
            "ciphertext": ct_2_alt,
        }]
    }))
    .send()
    .await
    .unwrap();
    assert_eq!(push_equiv.status(), StatusCode::CONFLICT);

    server.stop().await;
}

#[tokio::test]
async fn pull_events_respects_12_mib_byte_budget_and_always_returns_at_least_one_event() {
    let tmp = TempDir::new().unwrap();
    let mut cfg = Config::for_data_dir(tmp.path());
    cfg.max_body_bytes = 24 * 1024 * 1024;
    let server = TestServer::start(cfg).await;
    let client = Client::new();
    let group_id = "pull-budget-group";
    let group_auth = hex_sha256("pull-budget-auth");

    // Push 3 events, each ~5.33 MiB base64 (~4 MiB raw ciphertext) -> 3 events = ~16 MiB > 12 MiB budget
    let four_mib_ct = STANDARD.encode(vec![0x55u8; 4 * 1024 * 1024]);
    for seq in 1..=3u64 {
        let st = auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "events": [{
                "deviceId": "dev-1",
                "sequence": seq,
                "nonce": b64_nonce(seq as u8),
                "ciphertext": four_mib_ct,
            }]
        }))
        .send()
        .await
        .unwrap()
        .status();
        assert_eq!(st, StatusCode::OK);
    }

    // Pull with limit 128 should stop after 2 events (~10.67 MiB <= 12 MiB) instead of returning all 3 (~16 MiB)
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            "dev-2",
            None,
        )
        .json(&json!({ "clock": {}, "limit": 128 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let page1 = body["events"].as_array().unwrap();
    assert_eq!(page1.len(), 2);
    assert_eq!(page1[0]["sequence"], 1);
    assert_eq!(page1[1]["sequence"], 2);

    // Next pull returns the 3rd event cleanly
    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            "dev-2",
            None,
        )
        .json(&json!({ "clock": { "dev-1": 2 }, "limit": 128 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let page2 = body["events"].as_array().unwrap();
    assert_eq!(page2.len(), 1);
    assert_eq!(page2[0]["sequence"], 3);

    // Push a single large event > 12 MiB base64 (~13.3 MiB base64 = 10 MiB raw ciphertext) -> pull MUST still return 1 event
    let ten_mib_ct = STANDARD.encode(vec![0x77u8; 10 * 1024 * 1024]);
    let st = auth_req(
        &client,
        reqwest::Method::POST,
        format!("{}/v1/groups/{group_id}/events", server.base_url),
        &group_auth,
        "dev-1",
        None,
    )
    .json(&json!({
        "events": [{
            "deviceId": "dev-1",
            "sequence": 4,
            "nonce": b64_nonce(4),
            "ciphertext": ten_mib_ct,
        }]
    }))
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::OK);

    let (st, body) = json_body(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events/pull", server.base_url),
            &group_auth,
            "dev-2",
            None,
        )
        .json(&json!({ "clock": { "dev-1": 3 }, "limit": 128 }))
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let page3 = body["events"].as_array().unwrap();
    assert_eq!(page3.len(), 1);
    assert_eq!(page3[0]["sequence"], 4);

    server.stop().await;
}

#[tokio::test]
async fn middleware_validates_protocol_bearer_and_group_auth_before_body_and_rate_limit() {
    let tmp = TempDir::new().unwrap();
    let mut cfg = Config::for_data_dir(tmp.path())
        .with_access_token("middleware-secret")
        .unwrap();
    cfg.max_body_bytes = 1024;
    cfg.rate_limit_per_min = 3;
    let server = TestServer::start(cfg).await;
    let client = Client::new();

    let group_id = "mw-group";
    let valid_auth = hex_sha256("mw-valid-auth");
    let wrong_auth = hex_sha256("mw-wrong-auth");
    let huge_body = format!(r#"{{"events":[],"pad":"{}"}}"#, "x".repeat(4096));

    // Bind the group with valid auth first (1 of 3 requests)
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/status", server.base_url),
            &valid_auth,
            "dev-1",
            Some("middleware-secret"),
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    // Wrong protocol with oversized body -> 400 (NOT 413)
    assert_eq!(
        client
            .post(format!("{}/v1/groups/{group_id}/events", server.base_url))
            .header("X-Repeaty-Protocol", "999")
            .header("X-Repeaty-Group-Auth", &valid_auth)
            .header("X-Repeaty-Device-Id", "dev-1")
            .bearer_auth("middleware-secret")
            .header("Content-Type", "application/json")
            .body(huge_body.clone())
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );

    // Missing/wrong Bearer token with oversized body -> 401 (NOT 413)
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::POST,
            format!("{}/v1/groups/{group_id}/events", server.base_url),
            &valid_auth,
            "dev-1",
            Some("wrong-token"),
        )
        .header("Content-Type", "application/json")
        .body(huge_body.clone())
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::UNAUTHORIZED
    );

    // Wrong group auth with oversized body (repeated 5 times!) -> 401 (NOT 413)
    // AND must NOT consume the legitimate group's per-group rate limit!
    for _ in 0..5 {
        assert_eq!(
            auth_req(
                &client,
                reqwest::Method::POST,
                format!("{}/v1/groups/{group_id}/events", server.base_url),
                &wrong_auth,
                "dev-1",
                Some("middleware-secret"),
            )
            .header("Content-Type", "application/json")
            .body(huge_body.clone())
            .send()
            .await
            .unwrap()
            .status(),
            StatusCode::UNAUTHORIZED
        );
    }

    // Legitimate group still has remaining rate-limit budget (2nd of 3 succeeds!)
    assert_eq!(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/status", server.base_url),
            &valid_auth,
            "dev-1",
            Some("middleware-secret"),
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );

    server.stop().await;
}

#[tokio::test]
async fn list_objects_supports_cursor_pagination_and_backward_compatibility() {
    let tmp = TempDir::new().unwrap();
    let server = TestServer::start(Config::for_data_dir(tmp.path())).await;
    let client = Client::new();
    let group_id = "paged-objects-group";
    let group_auth = hex_sha256("paged-objects-auth");

    let mut keys: Vec<String> = (0..5)
        .map(|i| hex_sha256(&format!("paged-obj-{i}")))
        .collect();
    keys.sort();

    for (idx, key) in keys.iter().enumerate() {
        let st = auth_req(
            &client,
            reqwest::Method::POST,
            format!(
                "{}/v1/groups/{group_id}/objects/{key}/init",
                server.base_url
            ),
            &group_auth,
            "dev-1",
            None,
        )
        .json(&json!({
            "metaNonce": b64_nonce((idx + 1) as u8),
            "metaCiphertext": b64_ciphertext(format!("meta-{idx}").as_bytes()),
            "chunkSize": CHUNK_SIZE,
        }))
        .send()
        .await
        .unwrap()
        .status();
        assert_eq!(st, StatusCode::OK);
    }

    // Without cursor/limit: returns all 5 and omits nextCursor
    let (st, all) = json_body(
        auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/{group_id}/objects", server.base_url),
            &group_auth,
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap(),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(all["objects"].as_array().unwrap().len(), 5);
    assert!(all.get("nextCursor").is_none());

    // With limit=2: walk all pages via cursor
    let mut collected = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        pages += 1;
        let mut url = format!("{}/v1/groups/{group_id}/objects?limit=2", server.base_url);
        if let Some(ref c) = cursor {
            url.push_str(&format!("&cursor={c}"));
        }
        let (st, page) = json_body(
            auth_req(
                &client,
                reqwest::Method::GET,
                url,
                &group_auth,
                "dev-1",
                None,
            )
            .send()
            .await
            .unwrap(),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        for item in page["objects"].as_array().unwrap() {
            collected.push(item["objectKey"].as_str().unwrap().to_owned());
        }
        cursor = page
            .get("nextCursor")
            .and_then(Value::as_str)
            .map(str::to_owned);
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(pages, 3);
    assert_eq!(collected, keys);

    // Invalid cursor -> 400
    let st = auth_req(
        &client,
        reqwest::Method::GET,
        format!(
            "{}/v1/groups/{group_id}/objects?cursor=not-hex",
            server.base_url
        ),
        &group_auth,
        "dev-1",
        None,
    )
    .send()
    .await
    .unwrap()
    .status();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    server.stop().await;
}

#[tokio::test]
async fn health_bucket_is_isolated_from_group_floods_and_cors_exposes_retry_after_on_429() {
    let tmp = TempDir::new().unwrap();
    let mut cfg = Config::for_data_dir(tmp.path())
        .with_cors_origins(["https://repeaty.example.com"])
        .unwrap();
    cfg.max_groups = 4;
    cfg.rate_limit_per_min = 200;
    let server = TestServer::start(cfg).await;
    let client = Client::new();

    // Flood many random group_ids (exceeding max_group_buckets = 4*2 + 64 = 72)
    let auth = hex_sha256("flood-auth");
    for i in 0..90 {
        let _ = auth_req(
            &client,
            reqwest::Method::GET,
            format!("{}/v1/groups/flood-group-{i}/status", server.base_url),
            &auth,
            "dev-1",
            None,
        )
        .send()
        .await
        .unwrap();
    }

    // /v1/health uses its own dedicated bucket and still returns 200
    let health = client
        .get(format!("{}/v1/health", server.base_url))
        .header("X-Repeaty-Protocol", "2")
        .header("Origin", "https://repeaty.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(health.status(), StatusCode::OK);
    assert_eq!(
        health
            .headers()
            .get("access-control-expose-headers")
            .and_then(|v| v.to_str().ok()),
        Some("Retry-After")
    );
    server.stop().await;

    // Also verify 429 response with CORS exposes Retry-After
    let tmp2 = TempDir::new().unwrap();
    let mut cfg2 = Config::for_data_dir(tmp2.path())
        .with_cors_origins(["https://repeaty.example.com"])
        .unwrap();
    cfg2.rate_limit_per_min = 1;
    let server2 = TestServer::start(cfg2).await;
    let _ = client
        .get(format!("{}/v1/health", server2.base_url))
        .header("X-Repeaty-Protocol", "2")
        .header("Origin", "https://repeaty.example.com")
        .send()
        .await
        .unwrap();
    let limited = client
        .get(format!("{}/v1/health", server2.base_url))
        .header("X-Repeaty-Protocol", "2")
        .header("Origin", "https://repeaty.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.headers().contains_key("retry-after"));
    assert_eq!(
        limited
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("https://repeaty.example.com")
    );
    assert_eq!(
        limited
            .headers()
            .get("access-control-expose-headers")
            .and_then(|v| v.to_str().ok()),
        Some("Retry-After")
    );
    server2.stop().await;
}
