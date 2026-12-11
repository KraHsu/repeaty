use crate::{
    CHUNK_SIZE, MAX_PULL_LIMIT, PROTOCOL_VERSION,
    config::{Config, hash_secret},
    store::{
        EncryptedChunkPayload, EncryptedEventEnvelope, ObjectProgress, RelayObjectEntry, Store,
        StoreError, is_valid_device_id, is_valid_group_id, is_valid_hex_64,
    },
};
use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, FromRequest, Path as AxumPath, Request, State, rejection::JsonRejection,
    },
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

const HEADER_PROTOCOL: &str = "X-Repeaty-Protocol";
const HEADER_GROUP_AUTH: &str = "X-Repeaty-Group-Auth";
const HEADER_DEVICE_ID: &str = "X-Repeaty-Device-Id";
const RATE_WINDOW: Duration = Duration::from_secs(60);

pub struct AppState {
    store: Arc<Store>,
    config: Config,
    rate_limiter: RateLimiter,
}

impl AppState {
    pub fn new(store: Store, config: Config) -> Arc<Self> {
        let max_buckets = config.max_groups.saturating_mul(2).saturating_add(64);
        Arc::new(Self {
            store: Arc::new(store),
            rate_limiter: RateLimiter::new(config.rate_limit_per_min, max_buckets),
            config,
        })
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    let max_body = state.config.max_body_bytes;
    Router::new()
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
        .layer(DefaultBodyLimit::max(max_body))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            cors_middleware,
        ))
        .with_state(state)
}

async fn cors_middleware(State(state): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    if state.config.cors_origins.is_empty() {
        return next.run(req).await;
    }

    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .map(str::to_owned);
    let allowed = origin.as_deref().filter(|candidate| {
        state
            .config
            .cors_origins
            .iter()
            .any(|item| item == candidate)
    });

    if req.method() == Method::OPTIONS {
        let mut resp = if allowed.is_some() {
            StatusCode::NO_CONTENT.into_response()
        } else {
            StatusCode::FORBIDDEN.into_response()
        };
        let headers = resp.headers_mut();
        headers.insert(
            header::VARY,
            HeaderValue::from_static(
                "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
            ),
        );
        if let Some(allowed_origin) = allowed
            && let Ok(val) = HeaderValue::from_str(allowed_origin)
        {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, val);
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, PUT, OPTIONS"),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static(
                    "Authorization, Content-Type, X-Repeaty-Protocol, X-Repeaty-Group-Auth, X-Repeaty-Device-Id",
                ),
            );
            headers.insert(
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static("600"),
            );
        }
        return resp;
    }

    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.append(header::VARY, HeaderValue::from_static("Origin"));
    if let Some(allowed_origin) = allowed
        && let Ok(val) = HeaderValue::from_str(allowed_origin)
    {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, val);
    }
    resp
}

#[derive(Serialize)]
struct ErrorBody {
    error: &'static str,
}

struct ApiError {
    status: StatusCode,
    code: &'static str,
    retry_after: Option<u64>,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str) -> Self {
        Self {
            status,
            code,
            retry_after: None,
        }
    }

    fn rate_limited(retry_after_secs: u64) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            code: "rate_limited",
            retry_after: Some(retry_after_secs.max(1)),
        }
    }
}

impl From<StoreError> for ApiError {
    fn from(err: StoreError) -> Self {
        match err {
            StoreError::Unauthorized => Self::new(StatusCode::UNAUTHORIZED, "unauthorized"),
            StoreError::InvalidInput(code) => Self::new(StatusCode::BAD_REQUEST, code),
            StoreError::NotFound => Self::new(StatusCode::NOT_FOUND, "not_found"),
            StoreError::Equivocation => Self::new(StatusCode::CONFLICT, "equivocation"),
            StoreError::QuotaExceeded(code) => Self::new(StatusCode::PAYLOAD_TOO_LARGE, code),
            StoreError::Internal(code) => Self::new(StatusCode::INTERNAL_SERVER_ERROR, code),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut resp = (self.status, Json(ErrorBody { error: self.code })).into_response();
        if let Some(secs) = self.retry_after
            && let Ok(val) = HeaderValue::from_str(&secs.to_string())
        {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
        resp
    }
}

/// JSON extractor that preserves `413 Payload Too Large` from `DefaultBodyLimit`
/// and maps malformed JSON cleanly without echoing sensitive request bodies.
struct RelayJson<T>(T);

impl<S, T> FromRequest<S> for RelayJson<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(val)) => Ok(Self(val)),
            Err(rejection) => Err(match rejection {
                JsonRejection::BytesRejection(ref inner)
                    if inner.status() == StatusCode::PAYLOAD_TOO_LARGE =>
                {
                    ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "body_too_large")
                }
                JsonRejection::JsonDataError(_) => {
                    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_json_data")
                }
                _ => ApiError::new(StatusCode::BAD_REQUEST, "invalid_json"),
            }),
        }
    }
}

struct WindowBucket {
    started: Instant,
    count: u32,
}

struct RateLimiter {
    limit_per_min: u32,
    max_buckets: usize,
    buckets: Mutex<HashMap<String, WindowBucket>>,
}

impl RateLimiter {
    fn new(limit_per_min: u32, max_buckets: usize) -> Self {
        Self {
            limit_per_min,
            max_buckets,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    fn check(&self, key: &str) -> Result<(), ApiError> {
        if self.limit_per_min == 0 {
            return Ok(());
        }
        let now = Instant::now();
        let mut guard = self
            .buckets
            .lock()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "rate_limit_error"))?;

        if guard.len() >= self.max_buckets && !guard.contains_key(key) {
            guard.retain(|_, bucket| now.duration_since(bucket.started) < RATE_WINDOW);
            if guard.len() >= self.max_buckets {
                return Err(ApiError::rate_limited(60));
            }
        }

        let bucket = guard.entry(key.to_owned()).or_insert_with(|| WindowBucket {
            started: now,
            count: 0,
        });
        let elapsed = now.duration_since(bucket.started);
        if elapsed >= RATE_WINDOW {
            bucket.started = now;
            bucket.count = 1;
            return Ok(());
        }
        if bucket.count >= self.limit_per_min {
            let remaining = RATE_WINDOW
                .saturating_sub(elapsed)
                .as_secs()
                .saturating_add(1);
            return Err(ApiError::rate_limited(remaining));
        }
        bucket.count += 1;
        Ok(())
    }
}

fn check_common_headers(headers: &HeaderMap, config: &Config) -> Result<(), ApiError> {
    let protocol = headers
        .get(HEADER_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .map(str::trim);
    if protocol != Some("2") {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_protocol"));
    }

    if let Some(expected_hash) = &config.access_token_hash {
        let auth_header = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "missing_bearer_token"))?;
        let token = auth_header
            .strip_prefix("Bearer ")
            .filter(|t| !t.is_empty())
            .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "invalid_bearer_token"))?;
        let provided_hash = hash_secret(token);
        if !bool::from(provided_hash.ct_eq(expected_hash)) {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "invalid_bearer_token",
            ));
        }
    }
    Ok(())
}

fn validate_group_request(
    state: &AppState,
    headers: &HeaderMap,
    group_id: &str,
) -> Result<[u8; 32], ApiError> {
    check_common_headers(headers, &state.config)?;
    if !is_valid_group_id(group_id) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_group_id"));
    }
    let device_id = headers
        .get(HEADER_DEVICE_ID)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "missing_device_id"))?;
    if !is_valid_device_id(device_id) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_device_id"));
    }
    let group_auth = headers
        .get(HEADER_GROUP_AUTH)
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "missing_group_auth"))?;
    if !is_valid_hex_64(group_auth) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_group_auth"));
    }

    state.rate_limiter.check(&format!("group:{group_id}"))?;
    Ok(hash_secret(group_auth))
}

fn parse_offset(raw: &str) -> Result<u64, ApiError> {
    let offset = raw
        .parse::<u64>()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_offset"))?;
    if !offset.is_multiple_of(CHUNK_SIZE) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_offset"));
    }
    Ok(offset)
}

async fn run_store<T, F>(store: &Arc<Store>, f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&Store) -> Result<T, StoreError> + Send + 'static,
{
    let store = Arc::clone(store);
    tokio::task::spawn_blocking(move || f(&store))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "worker_failed"))?
        .map_err(ApiError::from)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    protocol: u32,
    status: &'static str,
}

async fn handle_health(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<HealthResponse>, ApiError> {
    check_common_headers(&headers, &state.config)?;
    state.rate_limiter.check("__health__")?;
    Ok(Json(HealthResponse {
        protocol: PROTOCOL_VERSION,
        status: "ok",
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GroupStatusResponse {
    protocol: u32,
    group_id: String,
    received_clock: BTreeMap<String, u64>,
}

async fn handle_group_status(
    State(state): State<Arc<AppState>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<GroupStatusResponse>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    let gid = group_id.clone();
    let clock = run_store(&state.store, move |store| {
        store.group_status(&gid, &auth_hash)
    })
    .await?;
    Ok(Json(GroupStatusResponse {
        protocol: PROTOCOL_VERSION,
        group_id,
        received_clock: clock,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PushEventsRequest {
    events: Vec<EncryptedEventEnvelope>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PushEventsResponse {
    received_clock: BTreeMap<String, u64>,
}

async fn handle_push_events(
    State(state): State<Arc<AppState>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
    RelayJson(body): RelayJson<PushEventsRequest>,
) -> Result<Json<PushEventsResponse>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    let clock = run_store(&state.store, move |store| {
        store.push_events(&group_id, &auth_hash, &body.events)
    })
    .await?;
    Ok(Json(PushEventsResponse {
        received_clock: clock,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PullEventsRequest {
    clock: BTreeMap<String, u64>,
    #[serde(default = "default_pull_limit")]
    limit: usize,
}

fn default_pull_limit() -> usize {
    MAX_PULL_LIMIT
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PullEventsResponse {
    events: Vec<EncryptedEventEnvelope>,
}

async fn handle_pull_events(
    State(state): State<Arc<AppState>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
    RelayJson(body): RelayJson<PullEventsRequest>,
) -> Result<Json<PullEventsResponse>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    let events = run_store(&state.store, move |store| {
        store.pull_events(&group_id, &auth_hash, &body.clock, body.limit)
    })
    .await?;
    Ok(Json(PullEventsResponse { events }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ObjectListResponse {
    chunk_size: u64,
    objects: Vec<RelayObjectEntry>,
}

async fn handle_list_objects(
    State(state): State<Arc<AppState>>,
    AxumPath(group_id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Json<ObjectListResponse>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    let objects = run_store(&state.store, move |store| {
        store.list_objects(&group_id, &auth_hash)
    })
    .await?;
    Ok(Json(ObjectListResponse {
        chunk_size: CHUNK_SIZE,
        objects,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InitObjectRequest {
    meta_nonce: String,
    meta_ciphertext: String,
    chunk_size: u64,
}

async fn handle_init_object(
    State(state): State<Arc<AppState>>,
    AxumPath((group_id, object_key)): AxumPath<(String, String)>,
    headers: HeaderMap,
    RelayJson(body): RelayJson<InitObjectRequest>,
) -> Result<Json<ObjectProgress>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    if !is_valid_hex_64(&object_key) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_object_key"));
    }
    let progress = run_store(&state.store, move |store| {
        store.init_object(
            &group_id,
            &auth_hash,
            &object_key,
            &body.meta_nonce,
            &body.meta_ciphertext,
            body.chunk_size,
        )
    })
    .await?;
    Ok(Json(progress))
}

async fn handle_put_chunk(
    State(state): State<Arc<AppState>>,
    AxumPath((group_id, object_key, offset_raw)): AxumPath<(String, String, String)>,
    headers: HeaderMap,
    RelayJson(body): RelayJson<EncryptedChunkPayload>,
) -> Result<Json<ObjectProgress>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    if !is_valid_hex_64(&object_key) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_object_key"));
    }
    let offset = parse_offset(&offset_raw)?;
    if body.offset != offset {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "offset_mismatch"));
    }
    let progress = run_store(&state.store, move |store| {
        store.put_chunk(
            &group_id,
            &auth_hash,
            &object_key,
            offset,
            &body.nonce,
            &body.ciphertext,
        )
    })
    .await?;
    Ok(Json(progress))
}

async fn handle_get_chunk(
    State(state): State<Arc<AppState>>,
    AxumPath((group_id, object_key, offset_raw)): AxumPath<(String, String, String)>,
    headers: HeaderMap,
) -> Result<Json<EncryptedChunkPayload>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    if !is_valid_hex_64(&object_key) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_object_key"));
    }
    let offset = parse_offset(&offset_raw)?;
    let chunk = run_store(&state.store, move |store| {
        store.get_chunk(&group_id, &auth_hash, &object_key, offset)
    })
    .await?;
    Ok(Json(chunk))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FinishObjectRequest {
    chunk_count: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FinishObjectResponse {
    complete: bool,
}

async fn handle_finish_object(
    State(state): State<Arc<AppState>>,
    AxumPath((group_id, object_key)): AxumPath<(String, String)>,
    headers: HeaderMap,
    RelayJson(body): RelayJson<FinishObjectRequest>,
) -> Result<Json<FinishObjectResponse>, ApiError> {
    let auth_hash = validate_group_request(&state, &headers, &group_id)?;
    if !is_valid_hex_64(&object_key) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_object_key"));
    }
    let complete = run_store(&state.store, move |store| {
        store.finish_object(&group_id, &auth_hash, &object_key, body.chunk_count)
    })
    .await?;
    Ok(Json(FinishObjectResponse { complete }))
}
