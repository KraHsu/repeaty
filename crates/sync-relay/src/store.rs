use crate::{CHUNK_SIZE, MAX_PULL_LIMIT};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fmt,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;

const NONCE_BYTES: usize = 12;
const GCM_TAG_BYTES: usize = 16;
const MAX_META_CIPHERTEXT_BYTES: usize = 64 * 1024;
const MAX_CHUNK_CIPHERTEXT_BYTES: usize = CHUNK_SIZE as usize + GCM_TAG_BYTES;
const MAX_EVENT_BATCH: usize = 256;
const MAX_EVENT_CIPHERTEXT_BYTES: usize = 16 * 1024 * 1024;
const MAX_PULL_RESPONSE_BYTES: usize = 12 * 1024 * 1024;
pub const DEFAULT_LIST_OBJECTS_LIMIT: usize = 1000;
pub const MAX_LIST_OBJECTS_LIMIT: usize = 5000;

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EncryptedEventEnvelope {
    pub device_id: String,
    pub sequence: u64,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayObjectEntry {
    pub object_key: String,
    pub meta_nonce: String,
    pub meta_ciphertext: String,
    pub complete: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectProgress {
    pub complete: bool,
    pub received: Vec<u64>,
    pub chunk_size: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EncryptedChunkPayload {
    pub offset: u64,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Debug)]
pub enum StoreError {
    Unauthorized,
    InvalidInput(&'static str),
    NotFound,
    Equivocation,
    QuotaExceeded(&'static str),
    Internal(&'static str),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unauthorized => write!(f, "unauthorized"),
            Self::InvalidInput(msg) => write!(f, "{msg}"),
            Self::NotFound => write!(f, "not_found"),
            Self::Equivocation => write!(f, "equivocation"),
            Self::QuotaExceeded(msg) => write!(f, "{msg}"),
            Self::Internal(msg) => write!(f, "{msg}"),
        }
    }
}

/// Logs strictly redacted SQLite errors to `stderr` (never bound params, tokens, keys, or ciphertexts).
fn sqlite_err(code: &'static str, err: rusqlite::Error) -> StoreError {
    match err {
        rusqlite::Error::SqliteFailure(ffi, _) => {
            eprintln!(
                "repeaty-sync-relay store sqlite_error code={code} sqlite_code={:?} extended={}",
                ffi.code, ffi.extended_code
            );
        }
        other => {
            eprintln!(
                "repeaty-sync-relay store sqlite_error code={code} variant={}",
                std::any::type_name_of_val(&other)
            );
        }
    }
    StoreError::Internal(code)
}

/// Logs strictly redacted filesystem errors to `stderr` (never paths with secrets or file contents).
fn io_err(code: &'static str, err: std::io::Error) -> StoreError {
    eprintln!(
        "repeaty-sync-relay store io_error code={code} kind={:?} raw_os={:?}",
        err.kind(),
        err.raw_os_error()
    );
    StoreError::Internal(code)
}

pub fn is_valid_group_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

pub fn is_valid_device_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

pub fn is_valid_hex_64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn decode_nonce(nonce_b64: &str) -> Result<[u8; NONCE_BYTES], StoreError> {
    let decoded = STANDARD
        .decode(nonce_b64)
        .map_err(|_| StoreError::InvalidInput("invalid_nonce"))?;
    decoded
        .try_into()
        .map_err(|_| StoreError::InvalidInput("invalid_nonce"))
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn decode_ciphertext(ct_b64: &str, max_decoded: usize) -> Result<Vec<u8>, StoreError> {
    if ct_b64.len() > max_decoded.div_ceil(3) * 4 + 4 {
        return Err(StoreError::InvalidInput("invalid_ciphertext"));
    }
    let decoded = STANDARD
        .decode(ct_b64)
        .map_err(|_| StoreError::InvalidInput("invalid_ciphertext"))?;
    if decoded.len() < GCM_TAG_BYTES || decoded.len() > max_decoded {
        return Err(StoreError::InvalidInput("invalid_ciphertext"));
    }
    Ok(decoded)
}

fn group_dir_hash(group_id: &str) -> String {
    format!("{:x}", Sha256::digest(group_id.as_bytes()))
}

fn unix_timestamp_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().min(i64::MAX as u64) as i64)
        .unwrap_or(0)
}

fn unix_timestamp_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn effective_chunk_file_name(chunk_index: u64, stored_file_name: &str) -> String {
    if stored_file_name.is_empty() {
        format!("{chunk_index}.bin")
    } else {
        stored_file_name.to_owned()
    }
}

fn new_chunk_file_name(chunk_index: u64, nonce_bytes: &[u8; NONCE_BYTES]) -> String {
    let counter = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let ts = (unix_timestamp_nanos() as u64) ^ (std::process::id() as u64);
    format!(
        "{chunk_index}-{}-{ts:016x}-{counter:x}.bin",
        hex_encode(nonce_bytes)
    )
}

fn sync_dir(dir: &Path) -> Result<(), StoreError> {
    #[cfg(unix)]
    {
        let handle = fs::File::open(dir).map_err(|e| io_err("chunk_dir_open_failed", e))?;
        handle
            .sync_all()
            .map_err(|e| io_err("chunk_dir_sync_failed", e))?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn write_immutable_chunk(
    parent: &Path,
    file_name: &str,
    bytes: &[u8],
) -> Result<PathBuf, StoreError> {
    fs::create_dir_all(parent).map_err(|e| io_err("create_chunk_dir_failed", e))?;
    let counter = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let tmp_path = parent.join(format!(".tmp-{pid}-{counter}.bin"));
    let final_path = parent.join(file_name);

    let write_res = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(io_err("chunk_write_failed", err));
    }
    if let Err(err) = fs::rename(&tmp_path, &final_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(io_err("chunk_rename_failed", err));
    }
    sync_dir(parent)?;
    Ok(final_path)
}

pub struct Store {
    write_conn: Mutex<Connection>,
    read_conn: Mutex<Connection>,
    objects_dir: PathBuf,
    max_groups: usize,
    max_group_bytes: u64,
}

impl Store {
    pub fn open(
        data_dir: &Path,
        max_groups: usize,
        max_group_bytes: u64,
    ) -> Result<Self, StoreError> {
        fs::create_dir_all(data_dir).map_err(|e| io_err("create_data_dir_failed", e))?;
        let objects_dir = data_dir.join("objects");
        fs::create_dir_all(&objects_dir).map_err(|e| io_err("create_objects_dir_failed", e))?;

        let db_path = data_dir.join("relay.sqlite3");
        let mut write_conn =
            Connection::open(&db_path).map_err(|e| sqlite_err("open_db_failed", e))?;
        write_conn
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = FULL;
                 PRAGMA foreign_keys = ON;
                 PRAGMA busy_timeout = 5000;

                 CREATE TABLE IF NOT EXISTS groups (
                     group_id TEXT PRIMARY KEY,
                     auth_token_hash BLOB NOT NULL,
                     used_bytes INTEGER NOT NULL DEFAULT 0,
                     created_at INTEGER NOT NULL
                 );

                 CREATE TABLE IF NOT EXISTS events (
                     group_id TEXT NOT NULL,
                     device_id TEXT NOT NULL,
                     sequence INTEGER NOT NULL,
                     nonce TEXT NOT NULL,
                     ciphertext TEXT NOT NULL,
                     size_bytes INTEGER NOT NULL,
                     PRIMARY KEY (group_id, device_id, sequence),
                     FOREIGN KEY (group_id) REFERENCES groups(group_id) ON DELETE CASCADE
                 );

                 CREATE TABLE IF NOT EXISTS device_clocks (
                     group_id TEXT NOT NULL,
                     device_id TEXT NOT NULL,
                     contiguous_seq INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (group_id, device_id),
                     FOREIGN KEY (group_id) REFERENCES groups(group_id) ON DELETE CASCADE
                 );

                 CREATE TABLE IF NOT EXISTS objects (
                     group_id TEXT NOT NULL,
                     object_key TEXT NOT NULL,
                     meta_nonce TEXT NOT NULL,
                     meta_ciphertext TEXT NOT NULL,
                     complete INTEGER NOT NULL DEFAULT 0,
                     meta_bytes INTEGER NOT NULL,
                     PRIMARY KEY (group_id, object_key),
                     FOREIGN KEY (group_id) REFERENCES groups(group_id) ON DELETE CASCADE
                 );

                 CREATE TABLE IF NOT EXISTS object_chunks (
                     group_id TEXT NOT NULL,
                     object_key TEXT NOT NULL,
                     chunk_index INTEGER NOT NULL,
                     offset INTEGER NOT NULL,
                     nonce TEXT NOT NULL,
                     ciphertext_bytes INTEGER NOT NULL,
                     file_name TEXT NOT NULL DEFAULT '',
                     ciphertext_sha256 BLOB,
                     PRIMARY KEY (group_id, object_key, chunk_index),
                     FOREIGN KEY (group_id, object_key) REFERENCES objects(group_id, object_key) ON DELETE CASCADE
                 );",
            )
            .map_err(|e| sqlite_err("init_schema_failed", e))?;

        migrate_schema(&mut write_conn)?;
        sweep_orphan_chunk_files(&write_conn, &objects_dir)?;

        let read_conn = Connection::open_with_flags(
            &db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| sqlite_err("open_read_db_failed", e))?;
        read_conn
            .execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")
            .map_err(|e| sqlite_err("init_read_db_failed", e))?;

        Ok(Self {
            write_conn: Mutex::new(write_conn),
            read_conn: Mutex::new(read_conn),
            objects_dir,
            max_groups,
            max_group_bytes,
        })
    }

    fn lock_write(&self) -> Result<std::sync::MutexGuard<'_, Connection>, StoreError> {
        self.write_conn
            .lock()
            .map_err(|_| StoreError::Internal("store_lock_poisoned"))
    }

    fn lock_read(&self) -> Result<std::sync::MutexGuard<'_, Connection>, StoreError> {
        self.read_conn
            .lock()
            .map_err(|_| StoreError::Internal("store_lock_poisoned"))
    }

    /// Computes a strictly safe object directory `<data_dir>/objects/<sha256(group_id)>/<object_key>`.
    fn object_dir(&self, group_id: &str, object_key: &str) -> Result<PathBuf, StoreError> {
        if !is_valid_hex_64(object_key) {
            return Err(StoreError::InvalidInput("invalid_object_key"));
        }
        Ok(self
            .objects_dir
            .join(group_dir_hash(group_id))
            .join(object_key))
    }

    /// Verifies `auth_token_hash` if the group already exists (read-only, never TOFU-binds).
    /// Returns `Ok(true)` if group exists and auth matches, `Ok(false)` if group does not exist,
    /// or `Err(StoreError::Unauthorized)` if group exists and auth does not match.
    pub fn verify_group_auth_if_exists(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<bool, StoreError> {
        let conn = self.lock_read()?;
        verify_existing_group_conn(&conn, group_id, auth_token_hash).map(|opt| opt.is_some())
    }

    fn verify_or_bind_group(
        &self,
        tx: &Transaction<'_>,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<u64, StoreError> {
        if let Some(used) = verify_existing_group_conn(tx, group_id, auth_token_hash)? {
            return Ok(used);
        }

        let group_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM groups", [], |row| row.get(0))
            .map_err(|e| sqlite_err("group_count_failed", e))?;
        if usize::try_from(group_count).unwrap_or(usize::MAX) >= self.max_groups {
            return Err(StoreError::QuotaExceeded("max_groups_exceeded"));
        }

        tx.execute(
            "INSERT INTO groups (group_id, auth_token_hash, used_bytes, created_at)
             VALUES (?1, ?2, 0, ?3)",
            params![group_id, auth_token_hash.as_slice(), unix_timestamp_secs()],
        )
        .map_err(|e| sqlite_err("group_insert_failed", e))?;
        Ok(0)
    }

    pub fn group_status(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<BTreeMap<String, u64>, StoreError> {
        {
            let conn = self.lock_read()?;
            if verify_existing_group_conn(&conn, group_id, auth_token_hash)?.is_some() {
                return read_received_clock(&conn, group_id);
            }
        }
        let mut conn = self.lock_write()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| sqlite_err("tx_begin_failed", e))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;
        let clock = read_received_clock(&tx, group_id)?;
        tx.commit()
            .map_err(|e| sqlite_err("tx_commit_failed", e))?;
        Ok(clock)
    }

    pub fn push_events(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        events: &[EncryptedEventEnvelope],
    ) -> Result<BTreeMap<String, u64>, StoreError> {
        if events.len() > MAX_EVENT_BATCH {
            return Err(StoreError::QuotaExceeded("event_batch_too_large"));
        }
        for env in events {
            if !is_valid_device_id(&env.device_id)
                || env.sequence == 0
                || env.sequence > i64::MAX as u64
            {
                return Err(StoreError::InvalidInput("invalid_event"));
            }
            decode_nonce(&env.nonce)?;
            decode_ciphertext(&env.ciphertext, MAX_EVENT_CIPHERTEXT_BYTES)?;
        }

        let mut conn = self.lock_write()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| sqlite_err("tx_begin_failed", e))?;
        let mut used_bytes = self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;
        let mut touched_devices = BTreeSet::new();

        for env in events {
            let seq = env.sequence as i64;
            let existing: Option<(String, String)> = tx
                .query_row(
                    "SELECT nonce, ciphertext FROM events
                     WHERE group_id = ?1 AND device_id = ?2 AND sequence = ?3",
                    params![group_id, &env.device_id, seq],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| sqlite_err("event_lookup_failed", e))?;

            if let Some((existing_nonce, existing_ct)) = existing {
                if existing_nonce == env.nonce && existing_ct == env.ciphertext {
                    continue;
                }
                return Err(StoreError::Equivocation);
            }

            let entry_bytes = (env.device_id.len() + env.nonce.len() + env.ciphertext.len()) as u64;
            let next_used = used_bytes.saturating_add(entry_bytes);
            if next_used > self.max_group_bytes {
                return Err(StoreError::QuotaExceeded("group_quota_exceeded"));
            }

            tx.execute(
                "INSERT INTO events (group_id, device_id, sequence, nonce, ciphertext, size_bytes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    group_id,
                    &env.device_id,
                    seq,
                    &env.nonce,
                    &env.ciphertext,
                    entry_bytes as i64,
                ],
            )
            .map_err(|e| sqlite_err("event_insert_failed", e))?;
            used_bytes = next_used;
            touched_devices.insert(env.device_id.clone());
        }

        tx.execute(
            "UPDATE groups SET used_bytes = ?1 WHERE group_id = ?2",
            params![used_bytes.min(i64::MAX as u64) as i64, group_id],
        )
        .map_err(|e| sqlite_err("group_usage_update_failed", e))?;

        for device_id in &touched_devices {
            advance_device_clock(&tx, group_id, device_id)?;
        }

        let clock = read_received_clock(&tx, group_id)?;
        tx.commit()
            .map_err(|e| sqlite_err("tx_commit_failed", e))?;
        Ok(clock)
    }

    pub fn pull_events(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        clock: &BTreeMap<String, u64>,
        limit: usize,
    ) -> Result<Vec<EncryptedEventEnvelope>, StoreError> {
        if limit == 0 {
            return Err(StoreError::InvalidInput("invalid_limit"));
        }
        let effective_limit = limit.min(MAX_PULL_LIMIT);

        {
            let conn = self.lock_read()?;
            if verify_existing_group_conn(&conn, group_id, auth_token_hash)?.is_some() {
                return query_pull_events(&conn, group_id, clock, effective_limit);
            }
        }

        let mut conn = self.lock_write()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| sqlite_err("tx_begin_failed", e))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;
        let out = query_pull_events(&tx, group_id, clock, effective_limit)?;
        tx.commit()
            .map_err(|e| sqlite_err("tx_commit_failed", e))?;
        Ok(out)
    }

    pub fn list_objects(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<Vec<RelayObjectEntry>, StoreError> {
        let (objects, _) = self.list_objects_page(group_id, auth_token_hash, None, None)?;
        Ok(objects)
    }

    pub fn list_objects_page(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        cursor: Option<&str>,
        limit: Option<usize>,
    ) -> Result<(Vec<RelayObjectEntry>, Option<String>), StoreError> {
        let cursor = match cursor {
            Some(c) if !c.is_empty() => {
                if !is_valid_hex_64(c) {
                    return Err(StoreError::InvalidInput("invalid_cursor"));
                }
                Some(c)
            }
            _ => None,
        };
        if limit == Some(0) {
            return Err(StoreError::InvalidInput("invalid_limit"));
        }
        let effective_limit = limit
            .unwrap_or(DEFAULT_LIST_OBJECTS_LIMIT)
            .min(MAX_LIST_OBJECTS_LIMIT);

        {
            let conn = self.lock_read()?;
            if verify_existing_group_conn(&conn, group_id, auth_token_hash)?.is_some() {
                return query_objects_page(&conn, group_id, cursor, effective_limit);
            }
        }

        let mut conn = self.lock_write()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| sqlite_err("tx_begin_failed", e))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;
        let page = query_objects_page(&tx, group_id, cursor, effective_limit)?;
        tx.commit()
            .map_err(|e| sqlite_err("tx_commit_failed", e))?;
        Ok(page)
    }

    pub fn init_object(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        object_key: &str,
        meta_nonce: &str,
        meta_ciphertext: &str,
        chunk_size: u64,
    ) -> Result<ObjectProgress, StoreError> {
        if !is_valid_hex_64(object_key) {
            return Err(StoreError::InvalidInput("invalid_object_key"));
        }
        if chunk_size != CHUNK_SIZE {
            return Err(StoreError::InvalidInput("invalid_chunk_size"));
        }
        decode_nonce(meta_nonce)?;
        decode_ciphertext(meta_ciphertext, MAX_META_CIPHERTEXT_BYTES)?;

        let mut conn = self.lock_write()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| sqlite_err("tx_begin_failed", e))?;
        let used_bytes = self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

        let existing_complete: Option<i64> = tx
            .query_row(
                "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                params![group_id, object_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| sqlite_err("object_lookup_failed", e))?;

        let complete = match existing_complete {
            Some(flag) => flag != 0,
            None => {
                let meta_bytes = (meta_nonce.len() + meta_ciphertext.len()) as u64;
                let next_used = used_bytes.saturating_add(meta_bytes);
                if next_used > self.max_group_bytes {
                    return Err(StoreError::QuotaExceeded("group_quota_exceeded"));
                }
                tx.execute(
                    "INSERT INTO objects (group_id, object_key, meta_nonce, meta_ciphertext, complete, meta_bytes)
                     VALUES (?1, ?2, ?3, ?4, 0, ?5)",
                    params![group_id, object_key, meta_nonce, meta_ciphertext, meta_bytes as i64],
                )
                .map_err(|e| sqlite_err("object_insert_failed", e))?;
                tx.execute(
                    "UPDATE groups SET used_bytes = ?1 WHERE group_id = ?2",
                    params![next_used.min(i64::MAX as u64) as i64, group_id],
                )
                .map_err(|e| sqlite_err("group_usage_update_failed", e))?;
                false
            }
        };

        let received = list_received_chunks(&tx, group_id, object_key)?;
        tx.commit()
            .map_err(|e| sqlite_err("tx_commit_failed", e))?;
        Ok(ObjectProgress {
            complete,
            received,
            chunk_size: CHUNK_SIZE,
        })
    }

    pub fn put_chunk(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        object_key: &str,
        offset: u64,
        nonce: &str,
        ciphertext_b64: &str,
    ) -> Result<ObjectProgress, StoreError> {
        if !is_valid_hex_64(object_key) {
            return Err(StoreError::InvalidInput("invalid_object_key"));
        }
        if !offset.is_multiple_of(CHUNK_SIZE) {
            return Err(StoreError::InvalidInput("invalid_offset"));
        }
        let chunk_index = offset / CHUNK_SIZE;
        if chunk_index > i64::MAX as u64 || offset > i64::MAX as u64 {
            return Err(StoreError::InvalidInput("invalid_offset"));
        }
        let nonce_bytes = decode_nonce(nonce)?;
        let raw_ciphertext = decode_ciphertext(ciphertext_b64, MAX_CHUNK_CIPHERTEXT_BYTES)?;
        let raw_sha256: [u8; 32] = Sha256::digest(&raw_ciphertext).into();
        let obj_dir = self.object_dir(group_id, object_key)?;

        // Fast read-only pre-check BEFORE touching disk: rejects bad auth, 404, quota exceeded,
        // and finalized object idempotency/equivocation without writing any temp files.
        let legacy_complete_verify: Option<(PathBuf, Vec<u64>)> = {
            let conn = self.lock_read()?;
            let used_bytes = verify_existing_group_conn(&conn, group_id, auth_token_hash)?
                .ok_or(StoreError::NotFound)?;
            let complete_flag: i64 = conn
                .query_row(
                    "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                    params![group_id, object_key],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| sqlite_err("object_lookup_failed", e))?
                .ok_or(StoreError::NotFound)?;
            let existing: Option<(String, i64, String, Option<Vec<u8>>)> = conn
                .query_row(
                    "SELECT nonce, ciphertext_bytes, file_name, ciphertext_sha256 FROM object_chunks
                     WHERE group_id = ?1 AND object_key = ?2 AND chunk_index = ?3",
                    params![group_id, object_key, chunk_index as i64],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()
                .map_err(|e| sqlite_err("chunk_lookup_failed", e))?;
            if complete_flag != 0 {
                if let Some((existing_nonce, _, existing_file, existing_sha)) = existing
                    && existing_nonce == nonce
                {
                    let received = list_received_chunks(&conn, group_id, object_key)?;
                    if let Some(sha) = existing_sha {
                        if sha.as_slice() == raw_sha256.as_slice() {
                            return Ok(ObjectProgress {
                                complete: true,
                                received,
                                chunk_size: CHUNK_SIZE,
                            });
                        }
                        return Err(StoreError::Equivocation);
                    }
                    let path = obj_dir.join(effective_chunk_file_name(chunk_index, &existing_file));
                    Some((path, received))
                } else {
                    return Err(StoreError::Equivocation);
                }
            } else {
                let old_bytes = existing
                    .as_ref()
                    .map(|(old_nonce, old_ct_len, _, _)| {
                        old_nonce.len() as u64 + u64::try_from(*old_ct_len).unwrap_or(0)
                    })
                    .unwrap_or(0);
                let new_bytes = nonce.len() as u64 + raw_ciphertext.len() as u64;
                let next_used = used_bytes
                    .saturating_sub(old_bytes)
                    .saturating_add(new_bytes);
                if next_used > self.max_group_bytes {
                    return Err(StoreError::QuotaExceeded("group_quota_exceeded"));
                }
                None
            }
        };

        if let Some((legacy_path, received)) = legacy_complete_verify {
            let matches = fs::read(&legacy_path)
                .map(|bytes| bytes == raw_ciphertext)
                .unwrap_or(false);
            if matches {
                return Ok(ObjectProgress {
                    complete: true,
                    received,
                    chunk_size: CHUNK_SIZE,
                });
            }
            return Err(StoreError::Equivocation);
        }

        // Write and fsync the new immutable chunk file completely OUTSIDE the SQLite mutex.
        let new_file_name = new_chunk_file_name(chunk_index, &nonce_bytes);
        let new_chunk_path = write_immutable_chunk(&obj_dir, &new_file_name, &raw_ciphertext)?;

        let commit_res: Result<(bool, Vec<u64>, Option<String>), StoreError> = (|| {
            let mut conn = self.lock_write()?;
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| sqlite_err("tx_begin_failed", e))?;
            let used_bytes = verify_existing_group_conn(&tx, group_id, auth_token_hash)?
                .ok_or(StoreError::NotFound)?;

            let complete_flag: i64 = tx
                .query_row(
                    "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                    params![group_id, object_key],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| sqlite_err("object_lookup_failed", e))?
                .ok_or(StoreError::NotFound)?;

            let existing_chunk: Option<(String, i64, String, Option<Vec<u8>>)> = tx
                .query_row(
                    "SELECT nonce, ciphertext_bytes, file_name, ciphertext_sha256 FROM object_chunks
                     WHERE group_id = ?1 AND object_key = ?2 AND chunk_index = ?3",
                    params![group_id, object_key, chunk_index as i64],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()
                .map_err(|e| sqlite_err("chunk_lookup_failed", e))?;

            if complete_flag != 0 {
                if let Some((existing_nonce, _, _, Some(existing_sha))) = existing_chunk
                    && existing_nonce == nonce
                    && existing_sha.as_slice() == raw_sha256.as_slice()
                {
                    let received = list_received_chunks(&tx, group_id, object_key)?;
                    tx.commit()
                        .map_err(|e| sqlite_err("tx_commit_failed", e))?;
                    return Ok((true, received, Some(new_file_name.clone())));
                }
                return Err(StoreError::Equivocation);
            }

            let old_bytes = existing_chunk
                .as_ref()
                .map(|(old_nonce, old_ct_len, _, _)| {
                    old_nonce.len() as u64 + u64::try_from(*old_ct_len).unwrap_or(0)
                })
                .unwrap_or(0);
            let old_file_name = existing_chunk
                .as_ref()
                .map(|(_, _, old_name, _)| effective_chunk_file_name(chunk_index, old_name));

            let new_bytes = nonce.len() as u64 + raw_ciphertext.len() as u64;
            let next_used = used_bytes
                .saturating_sub(old_bytes)
                .saturating_add(new_bytes);
            if next_used > self.max_group_bytes {
                return Err(StoreError::QuotaExceeded("group_quota_exceeded"));
            }

            tx.execute(
                "INSERT INTO object_chunks (group_id, object_key, chunk_index, offset, nonce, ciphertext_bytes, file_name, ciphertext_sha256)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(group_id, object_key, chunk_index) DO UPDATE SET
                     offset = excluded.offset,
                     nonce = excluded.nonce,
                     ciphertext_bytes = excluded.ciphertext_bytes,
                     file_name = excluded.file_name,
                     ciphertext_sha256 = excluded.ciphertext_sha256",
                params![
                    group_id,
                    object_key,
                    chunk_index as i64,
                    offset as i64,
                    nonce,
                    raw_ciphertext.len() as i64,
                    &new_file_name,
                    raw_sha256.as_slice(),
                ],
            )
            .map_err(|e| sqlite_err("chunk_upsert_failed", e))?;

            tx.execute(
                "UPDATE groups SET used_bytes = ?1 WHERE group_id = ?2",
                params![next_used.min(i64::MAX as u64) as i64, group_id],
            )
            .map_err(|e| sqlite_err("group_usage_update_failed", e))?;

            let received = list_received_chunks(&tx, group_id, object_key)?;
            tx.commit()
                .map_err(|e| sqlite_err("tx_commit_failed", e))?;
            Ok((false, received, old_file_name))
        })();

        match commit_res {
            Ok((complete, received, remove_name)) => {
                if let Some(old_name) = remove_name
                    && (complete || old_name != new_file_name)
                {
                    let _ = fs::remove_file(obj_dir.join(old_name));
                }
                Ok(ObjectProgress {
                    complete,
                    received,
                    chunk_size: CHUNK_SIZE,
                })
            }
            Err(err) => {
                let _ = fs::remove_file(&new_chunk_path);
                Err(err)
            }
        }
    }

    pub fn get_chunk(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        object_key: &str,
        offset: u64,
    ) -> Result<EncryptedChunkPayload, StoreError> {
        if !is_valid_hex_64(object_key) {
            return Err(StoreError::InvalidInput("invalid_object_key"));
        }
        if !offset.is_multiple_of(CHUNK_SIZE) {
            return Err(StoreError::InvalidInput("invalid_offset"));
        }
        let chunk_index = offset / CHUNK_SIZE;
        if chunk_index > i64::MAX as u64 {
            return Err(StoreError::InvalidInput("invalid_offset"));
        }
        let obj_dir = self.object_dir(group_id, object_key)?;

        // Never commit TOFU on 404: read-only lookup only. Because chunk files are immutable,
        // disk reads happen completely outside any DB lock and never observe torn (nonce, ciphertext).
        for attempt in 0..3 {
            let (nonce, file_name, complete_flag): (String, String, i64) = {
                let conn = self.lock_read()?;
                verify_existing_group_conn(&conn, group_id, auth_token_hash)?
                    .ok_or(StoreError::NotFound)?;
                let found = conn
                    .query_row(
                        "SELECT c.nonce, c.file_name, o.complete
                         FROM object_chunks c
                         JOIN objects o
                           ON o.group_id = c.group_id AND o.object_key = c.object_key
                         WHERE c.group_id = ?1 AND c.object_key = ?2 AND c.chunk_index = ?3",
                        params![group_id, object_key, chunk_index as i64],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, i64>(2)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|e| sqlite_err("chunk_lookup_failed", e))?;
                found.ok_or(StoreError::NotFound)?
            };

            let chunk_file = obj_dir.join(effective_chunk_file_name(chunk_index, &file_name));
            match fs::read(&chunk_file) {
                Ok(raw) => {
                    return Ok(EncryptedChunkPayload {
                        offset,
                        nonce,
                        ciphertext: STANDARD.encode(raw),
                    });
                }
                Err(err)
                    if err.kind() == std::io::ErrorKind::NotFound
                        && complete_flag == 0
                        && attempt < 2 =>
                {
                    // Concurrent put_chunk replaced this incomplete chunk between DB read and open; retry.
                    continue;
                }
                Err(err) => return Err(io_err("chunk_read_failed", err)),
            }
        }
        Err(StoreError::Internal("chunk_read_failed"))
    }

    pub fn finish_object(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
        object_key: &str,
        chunk_count: u64,
    ) -> Result<bool, StoreError> {
        if !is_valid_hex_64(object_key) {
            return Err(StoreError::InvalidInput("invalid_object_key"));
        }
        let obj_dir = self.object_dir(group_id, object_key)?;

        for attempt in 0..3 {
            let (already_complete, snapshot_chunks) = {
                let conn = self.lock_read()?;
                verify_existing_group_conn(&conn, group_id, auth_token_hash)?
                    .ok_or(StoreError::NotFound)?;
                let complete_flag: i64 = conn
                    .query_row(
                        "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                        params![group_id, object_key],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| sqlite_err("object_lookup_failed", e))?
                    .ok_or(StoreError::NotFound)?;
                let rows = list_chunk_descriptors(&conn, group_id, object_key)?;
                (complete_flag != 0, rows)
            };

            if snapshot_chunks.len() as u64 != chunk_count
                || snapshot_chunks
                    .iter()
                    .enumerate()
                    .any(|(expected, item)| item.chunk_index != expected as u64)
            {
                return Err(StoreError::InvalidInput("missing_chunks"));
            }
            if already_complete {
                return Ok(true);
            }

            // Verify every chunk file size & SHA-256 completely OUTSIDE the SQLite write lock.
            let mut raced = false;
            for item in &snapshot_chunks {
                let chunk_file = obj_dir.join(&item.file_name);
                let bytes = match fs::read(&chunk_file) {
                    Ok(b) => b,
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        if attempt < 2 {
                            raced = true;
                            break;
                        }
                        return Err(StoreError::InvalidInput("missing_chunks"));
                    }
                    Err(err) => return Err(io_err("chunk_verify_read_failed", err)),
                };
                if bytes.len() as u64 != item.ciphertext_bytes {
                    eprintln!(
                        "repeaty-sync-relay store chunk_size_mismatch chunk_index={}",
                        item.chunk_index
                    );
                    return Err(StoreError::Internal("chunk_corrupted"));
                }
                if let Some(expected_sha) = &item.ciphertext_sha256 {
                    let actual_sha = Sha256::digest(&bytes);
                    if actual_sha.as_slice() != expected_sha.as_slice() {
                        eprintln!(
                            "repeaty-sync-relay store chunk_sha256_mismatch chunk_index={}",
                            item.chunk_index
                        );
                        return Err(StoreError::Internal("chunk_corrupted"));
                    }
                }
            }
            if raced {
                continue;
            }

            let mut conn = self.lock_write()?;
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| sqlite_err("tx_begin_failed", e))?;
            verify_existing_group_conn(&tx, group_id, auth_token_hash)?
                .ok_or(StoreError::NotFound)?;
            let current_chunks = list_chunk_descriptors(&tx, group_id, object_key)?;
            if current_chunks.len() != snapshot_chunks.len()
                || current_chunks
                    .iter()
                    .zip(&snapshot_chunks)
                    .any(|(a, b)| a.chunk_index != b.chunk_index || a.file_name != b.file_name)
            {
                drop(tx);
                drop(conn);
                if attempt < 2 {
                    continue;
                }
                return Err(StoreError::InvalidInput("missing_chunks"));
            }

            tx.execute(
                "UPDATE objects SET complete = 1 WHERE group_id = ?1 AND object_key = ?2",
                params![group_id, object_key],
            )
            .map_err(|e| sqlite_err("object_finish_failed", e))?;
            tx.commit()
                .map_err(|e| sqlite_err("tx_commit_failed", e))?;
            return Ok(true);
        }

        Err(StoreError::InvalidInput("missing_chunks"))
    }
}

struct ChunkDescriptor {
    chunk_index: u64,
    file_name: String,
    ciphertext_bytes: u64,
    ciphertext_sha256: Option<Vec<u8>>,
}

fn verify_existing_group_conn(
    conn: &Connection,
    group_id: &str,
    auth_token_hash: &[u8; 32],
) -> Result<Option<u64>, StoreError> {
    let existing: Option<(Vec<u8>, i64)> = conn
        .query_row(
            "SELECT auth_token_hash, used_bytes FROM groups WHERE group_id = ?1",
            params![group_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| sqlite_err("group_lookup_failed", e))?;

    let Some((stored_hash, used_bytes)) = existing else {
        return Ok(None);
    };
    if stored_hash.len() != 32 || !bool::from(stored_hash.as_slice().ct_eq(auth_token_hash)) {
        return Err(StoreError::Unauthorized);
    }
    Ok(Some(u64::try_from(used_bytes).unwrap_or(0)))
}

fn migrate_schema(conn: &mut Connection) -> Result<(), StoreError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| sqlite_err("migrate_tx_begin_failed", e))?;

    let has_file_name: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('object_chunks') WHERE name = 'file_name')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| sqlite_err("migrate_check_failed", e))?;
    if !has_file_name {
        tx.execute_batch("ALTER TABLE object_chunks ADD COLUMN file_name TEXT NOT NULL DEFAULT '';")
            .map_err(|e| sqlite_err("migrate_file_name_failed", e))?;
    }

    let has_sha: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('object_chunks') WHERE name = 'ciphertext_sha256')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| sqlite_err("migrate_check_failed", e))?;
    if !has_sha {
        tx.execute_batch("ALTER TABLE object_chunks ADD COLUMN ciphertext_sha256 BLOB;")
            .map_err(|e| sqlite_err("migrate_sha_failed", e))?;
    }

    // Backfill incremental `device_clocks` for any existing events not yet indexed.
    let missing_devices: Vec<(String, String)> = {
        let mut stmt = tx
            .prepare(
                "SELECT DISTINCT e.group_id, e.device_id
                 FROM events e
                 WHERE NOT EXISTS (
                     SELECT 1 FROM device_clocks dc
                     WHERE dc.group_id = e.group_id AND dc.device_id = e.device_id
                 )",
            )
            .map_err(|e| sqlite_err("migrate_clock_prepare_failed", e))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| sqlite_err("migrate_clock_query_failed", e))?;
        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| sqlite_err("migrate_clock_row_failed", e))?);
        }
        list
    };
    for (group_id, device_id) in missing_devices {
        advance_device_clock(&tx, &group_id, &device_id)?;
    }

    tx.commit()
        .map_err(|e| sqlite_err("migrate_tx_commit_failed", e))?;
    Ok(())
}

fn sweep_orphan_chunk_files(conn: &Connection, objects_dir: &Path) -> Result<(), StoreError> {
    let mut live: HashSet<(String, String, String)> = HashSet::new();
    {
        let mut stmt = conn
            .prepare("SELECT group_id, object_key, chunk_index, file_name FROM object_chunks")
            .map_err(|e| sqlite_err("sweep_prepare_failed", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| sqlite_err("sweep_query_failed", e))?;
        for row in rows {
            let (group_id, object_key, chunk_index, file_name) =
                row.map_err(|e| sqlite_err("sweep_row_failed", e))?;
            if let Ok(idx) = u64::try_from(chunk_index) {
                live.insert((
                    group_dir_hash(&group_id),
                    object_key,
                    effective_chunk_file_name(idx, &file_name),
                ));
            }
        }
    }

    let Ok(group_entries) = fs::read_dir(objects_dir) else {
        return Ok(());
    };
    for group_entry in group_entries.flatten() {
        let group_path = group_entry.path();
        let group_name = group_entry.file_name().to_string_lossy().into_owned();
        if !group_path.is_dir() {
            if group_name.starts_with(".tmp-") || group_name.starts_with(".bak-") {
                let _ = fs::remove_file(&group_path);
            }
            continue;
        }
        let Ok(obj_entries) = fs::read_dir(&group_path) else {
            continue;
        };
        for obj_entry in obj_entries.flatten() {
            let obj_path = obj_entry.path();
            let obj_name = obj_entry.file_name().to_string_lossy().into_owned();
            if !obj_path.is_dir() {
                if obj_name.starts_with(".tmp-") || obj_name.starts_with(".bak-") {
                    let _ = fs::remove_file(&obj_path);
                }
                continue;
            }
            let Ok(chunk_entries) = fs::read_dir(&obj_path) else {
                continue;
            };
            for chunk_entry in chunk_entries.flatten() {
                let chunk_path = chunk_entry.path();
                if !chunk_path.is_file() {
                    continue;
                }
                let file_name = chunk_entry.file_name().to_string_lossy().into_owned();
                let is_temp = file_name.starts_with(".tmp-") || file_name.starts_with(".bak-");
                if is_temp || !live.contains(&(group_name.clone(), obj_name.clone(), file_name)) {
                    let _ = fs::remove_file(&chunk_path);
                }
            }
        }
    }
    Ok(())
}

fn advance_device_clock(
    tx: &Transaction<'_>,
    group_id: &str,
    device_id: &str,
) -> Result<(), StoreError> {
    let current_i64: i64 = tx
        .query_row(
            "SELECT contiguous_seq FROM device_clocks WHERE group_id = ?1 AND device_id = ?2",
            params![group_id, device_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| sqlite_err("device_clock_lookup_failed", e))?
        .unwrap_or(0);
    let mut contiguous = u64::try_from(current_i64).unwrap_or(0);

    {
        let mut stmt = tx
            .prepare(
                "SELECT sequence FROM events
                 WHERE group_id = ?1 AND device_id = ?2 AND sequence > ?3
                 ORDER BY sequence ASC",
            )
            .map_err(|e| sqlite_err("device_clock_prepare_failed", e))?;
        let rows = stmt
            .query_map(params![group_id, device_id, contiguous as i64], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|e| sqlite_err("device_clock_query_failed", e))?;
        for row in rows {
            let seq_i64 = row.map_err(|e| sqlite_err("device_clock_row_failed", e))?;
            let Ok(seq) = u64::try_from(seq_i64) else {
                break;
            };
            if seq == contiguous + 1 {
                contiguous = seq;
            } else {
                break;
            }
        }
    }

    tx.execute(
        "INSERT INTO device_clocks (group_id, device_id, contiguous_seq)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(group_id, device_id) DO UPDATE SET contiguous_seq = excluded.contiguous_seq",
        params![group_id, device_id, contiguous as i64],
    )
    .map_err(|e| sqlite_err("device_clock_upsert_failed", e))?;
    Ok(())
}

fn read_received_clock(
    conn: &Connection,
    group_id: &str,
) -> Result<BTreeMap<String, u64>, StoreError> {
    let mut stmt = conn
        .prepare(
            "SELECT device_id, contiguous_seq FROM device_clocks
             WHERE group_id = ?1 AND contiguous_seq > 0
             ORDER BY device_id COLLATE BINARY ASC",
        )
        .map_err(|e| sqlite_err("clock_prepare_failed", e))?;
    let rows = stmt
        .query_map(params![group_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|e| sqlite_err("clock_query_failed", e))?;

    let mut frontiers = BTreeMap::new();
    for row in rows {
        let (device_id, seq_i64) = row.map_err(|e| sqlite_err("clock_row_failed", e))?;
        if let Ok(seq) = u64::try_from(seq_i64)
            && seq > 0
        {
            frontiers.insert(device_id, seq);
        }
    }
    Ok(frontiers)
}

fn query_pull_events(
    conn: &Connection,
    group_id: &str,
    clock: &BTreeMap<String, u64>,
    effective_limit: usize,
) -> Result<Vec<EncryptedEventEnvelope>, StoreError> {
    let device_ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT device_id FROM events
                 WHERE group_id = ?1
                 ORDER BY device_id COLLATE BINARY ASC",
            )
            .map_err(|e| sqlite_err("pull_devices_prepare_failed", e))?;
        let rows = stmt
            .query_map(params![group_id], |row| row.get::<_, String>(0))
            .map_err(|e| sqlite_err("pull_devices_query_failed", e))?;
        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| sqlite_err("pull_devices_row_failed", e))?);
        }
        list
    };

    let mut out = Vec::new();
    let mut total_bytes: usize = 0;
    let mut budget_reached = false;
    let mut stmt = conn
        .prepare(
            "SELECT sequence, nonce, ciphertext FROM events
             WHERE group_id = ?1 AND device_id = ?2 AND sequence > ?3
             ORDER BY sequence ASC
             LIMIT ?4",
        )
        .map_err(|e| sqlite_err("pull_events_prepare_failed", e))?;

    for device_id in device_ids {
        if out.len() >= effective_limit || budget_reached {
            break;
        }
        let have = clock.get(&device_id).copied().unwrap_or(0);
        if have >= i64::MAX as u64 {
            continue;
        }
        let remaining = (effective_limit - out.len()) as i64;
        let rows = stmt
            .query_map(
                params![group_id, &device_id, have as i64, remaining],
                |row| {
                    let seq: i64 = row.get(0)?;
                    let nonce: String = row.get(1)?;
                    let ciphertext: String = row.get(2)?;
                    Ok((seq, nonce, ciphertext))
                },
            )
            .map_err(|e| sqlite_err("pull_events_query_failed", e))?;
        for row in rows {
            let (seq, nonce, ciphertext) =
                row.map_err(|e| sqlite_err("pull_events_row_failed", e))?;
            let env_bytes = device_id
                .len()
                .saturating_add(nonce.len())
                .saturating_add(ciphertext.len())
                .saturating_add(96);
            if !out.is_empty() && total_bytes.saturating_add(env_bytes) > MAX_PULL_RESPONSE_BYTES {
                budget_reached = true;
                break;
            }
            total_bytes = total_bytes.saturating_add(env_bytes);
            out.push(EncryptedEventEnvelope {
                device_id: device_id.clone(),
                sequence: u64::try_from(seq).unwrap_or(0),
                nonce,
                ciphertext,
            });
        }
    }
    Ok(out)
}

fn query_objects_page(
    conn: &Connection,
    group_id: &str,
    cursor: Option<&str>,
    effective_limit: usize,
) -> Result<(Vec<RelayObjectEntry>, Option<String>), StoreError> {
    let mut stmt = conn
        .prepare(
            "SELECT object_key, meta_nonce, meta_ciphertext, complete
             FROM objects
             WHERE group_id = ?1 AND (?2 IS NULL OR object_key > ?2)
             ORDER BY object_key COLLATE BINARY ASC
             LIMIT ?3",
        )
        .map_err(|e| sqlite_err("list_objects_prepare_failed", e))?;
    let fetch_limit = effective_limit.saturating_add(1) as i64;
    let rows = stmt
        .query_map(params![group_id, cursor, fetch_limit], |row| {
            let complete_int: i64 = row.get(3)?;
            Ok(RelayObjectEntry {
                object_key: row.get(0)?,
                meta_nonce: row.get(1)?,
                meta_ciphertext: row.get(2)?,
                complete: complete_int != 0,
            })
        })
        .map_err(|e| sqlite_err("list_objects_query_failed", e))?;
    let mut list = Vec::new();
    for row in rows {
        list.push(row.map_err(|e| sqlite_err("list_objects_row_failed", e))?);
    }
    let next_cursor = if list.len() > effective_limit {
        list.truncate(effective_limit);
        list.last().map(|entry| entry.object_key.clone())
    } else {
        None
    };
    Ok((list, next_cursor))
}

fn list_received_chunks(
    conn: &Connection,
    group_id: &str,
    object_key: &str,
) -> Result<Vec<u64>, StoreError> {
    let mut stmt = conn
        .prepare(
            "SELECT chunk_index FROM object_chunks
             WHERE group_id = ?1 AND object_key = ?2
             ORDER BY chunk_index ASC",
        )
        .map_err(|e| sqlite_err("chunks_prepare_failed", e))?;
    let rows = stmt
        .query_map(params![group_id, object_key], |row| row.get::<_, i64>(0))
        .map_err(|e| sqlite_err("chunks_query_failed", e))?;
    let mut indices = Vec::new();
    for row in rows {
        let idx = row.map_err(|e| sqlite_err("chunks_row_failed", e))?;
        if let Ok(u) = u64::try_from(idx) {
            indices.push(u);
        }
    }
    Ok(indices)
}

fn list_chunk_descriptors(
    conn: &Connection,
    group_id: &str,
    object_key: &str,
) -> Result<Vec<ChunkDescriptor>, StoreError> {
    let mut stmt = conn
        .prepare(
            "SELECT chunk_index, file_name, ciphertext_bytes, ciphertext_sha256
             FROM object_chunks
             WHERE group_id = ?1 AND object_key = ?2
             ORDER BY chunk_index ASC",
        )
        .map_err(|e| sqlite_err("chunks_prepare_failed", e))?;
    let rows = stmt
        .query_map(params![group_id, object_key], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<Vec<u8>>>(3)?,
            ))
        })
        .map_err(|e| sqlite_err("chunks_query_failed", e))?;
    let mut out = Vec::new();
    for row in rows {
        let (idx_i64, file_name, bytes_i64, sha) =
            row.map_err(|e| sqlite_err("chunks_row_failed", e))?;
        let chunk_index = u64::try_from(idx_i64).map_err(|_| StoreError::Internal("bad_chunk"))?;
        let ciphertext_bytes =
            u64::try_from(bytes_i64).map_err(|_| StoreError::Internal("bad_chunk"))?;
        out.push(ChunkDescriptor {
            chunk_index,
            file_name: effective_chunk_file_name(chunk_index, &file_name),
            ciphertext_bytes,
            ciphertext_sha256: sha,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tempfile::TempDir;

    #[test]
    fn incomplete_chunk_reads_never_observe_torn_nonce_and_ciphertext() {
        let dir = TempDir::new().unwrap();
        let store = Arc::new(Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap());
        let group = "11111111-2222-4333-8444-555555555555";
        let auth = [0x42u8; 32];
        let obj_key = "a".repeat(64);
        let meta_nonce = STANDARD.encode([1u8; 12]);
        let meta_ct = STANDARD.encode([2u8; 32]);
        store
            .init_object(group, &auth, &obj_key, &meta_nonce, &meta_ct, CHUNK_SIZE)
            .unwrap();

        let nonce_a = STANDARD.encode([0xAAu8; 12]);
        let ct_a = STANDARD.encode([0xAAu8; 64]);
        let nonce_b = STANDARD.encode([0xBBu8; 12]);
        let ct_b = STANDARD.encode([0xBBu8; 64]);

        store
            .put_chunk(group, &auth, &obj_key, 0, &nonce_a, &ct_a)
            .unwrap();

        let writer_store = Arc::clone(&store);
        let writer_obj = obj_key.clone();
        let writer_na = nonce_a.clone();
        let writer_ca = ct_a.clone();
        let writer_nb = nonce_b.clone();
        let writer_cb = ct_b.clone();
        let writer = std::thread::spawn(move || {
            for i in 0..80 {
                let (n, c) = if i % 2 == 0 {
                    (&writer_nb, &writer_cb)
                } else {
                    (&writer_na, &writer_ca)
                };
                writer_store
                    .put_chunk(group, &auth, &writer_obj, 0, n, c)
                    .unwrap();
            }
        });

        for _ in 0..120 {
            let chunk = store.get_chunk(group, &auth, &obj_key, 0).unwrap();
            assert!(
                (chunk.nonce == nonce_a && chunk.ciphertext == ct_a)
                    || (chunk.nonce == nonce_b && chunk.ciphertext == ct_b),
                "torn incomplete chunk read: nonce={} ct={}",
                chunk.nonce,
                chunk.ciphertext
            );
        }
        writer.join().unwrap();

        // After finishing the object, lock-free reads continue to work cleanly.
        assert!(store.finish_object(group, &auth, &obj_key, 1).unwrap());
        let final_chunk = store.get_chunk(group, &auth, &obj_key, 0).unwrap();
        assert!(
            (final_chunk.nonce == nonce_a && final_chunk.ciphertext == ct_a)
                || (final_chunk.nonce == nonce_b && final_chunk.ciphertext == ct_b)
        );
    }

    #[test]
    fn startup_sweep_removes_tmp_bak_and_unreferenced_chunk_files_while_keeping_live_chunks() {
        let dir = TempDir::new().unwrap();
        let group = "22222222-3333-4444-8555-666666666666";
        let auth = [0x33u8; 32];
        let obj_key = "b".repeat(64);
        let meta_nonce = STANDARD.encode([1u8; 12]);
        let meta_ct = STANDARD.encode([2u8; 32]);
        let chunk_nonce = STANDARD.encode([3u8; 12]);
        let chunk_ct = STANDARD.encode([0x77u8; 64]);

        {
            let store = Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap();
            store
                .init_object(group, &auth, &obj_key, &meta_nonce, &meta_ct, CHUNK_SIZE)
                .unwrap();
            store
                .put_chunk(group, &auth, &obj_key, 0, &chunk_nonce, &chunk_ct)
                .unwrap();
        }

        let obj_dir = dir
            .path()
            .join("objects")
            .join(group_dir_hash(group))
            .join(&obj_key);
        let tmp_file = obj_dir.join(".tmp-999-1.bin");
        let bak_file = obj_dir.join(".bak-999-2.bin");
        let orphan_file = obj_dir.join("0-deadbeef.bin");
        fs::write(&tmp_file, b"partial").unwrap();
        fs::write(&bak_file, b"backup").unwrap();
        fs::write(&orphan_file, b"orphan").unwrap();

        let reopened = Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap();
        assert!(!tmp_file.exists());
        assert!(!bak_file.exists());
        assert!(!orphan_file.exists());

        let got = reopened.get_chunk(group, &auth, &obj_key, 0).unwrap();
        assert_eq!(got.nonce, chunk_nonce);
        assert_eq!(got.ciphertext, chunk_ct);
    }

    #[test]
    fn get_chunk_404_never_commits_tofu_group_binding() {
        let dir = TempDir::new().unwrap();
        let store = Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap();
        let group = "33333333-4444-4555-8666-777777777777";
        let attacker_auth = [0x11u8; 32];
        let real_auth = [0x22u8; 32];
        let obj_key = "c".repeat(64);

        let err = store
            .get_chunk(group, &attacker_auth, &obj_key, 0)
            .unwrap_err();
        assert!(matches!(err, StoreError::NotFound));

        // Legitimate client must still be able to TOFU-bind the group.
        let clock = store.group_status(group, &real_auth).unwrap();
        assert!(clock.is_empty());
    }

    #[test]
    fn finish_object_rejects_on_disk_chunk_corruption() {
        let dir = TempDir::new().unwrap();
        let store = Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap();
        let group = "44444444-5555-4666-8777-888888888888";
        let auth = [0x55u8; 32];
        let obj_key = "d".repeat(64);
        let meta_nonce = STANDARD.encode([1u8; 12]);
        let meta_ct = STANDARD.encode([2u8; 32]);
        let chunk_nonce = STANDARD.encode([4u8; 12]);
        let chunk_ct = STANDARD.encode([0x44u8; 64]);

        store
            .init_object(group, &auth, &obj_key, &meta_nonce, &meta_ct, CHUNK_SIZE)
            .unwrap();
        store
            .put_chunk(group, &auth, &obj_key, 0, &chunk_nonce, &chunk_ct)
            .unwrap();

        // Tamper with the chunk file on disk without changing its length
        let obj_dir = dir
            .path()
            .join("objects")
            .join(group_dir_hash(group))
            .join(&obj_key);
        let chunk_file = fs::read_dir(&obj_dir)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        fs::write(&chunk_file, [0x99u8; 64]).unwrap();

        let err = store.finish_object(group, &auth, &obj_key, 1).unwrap_err();
        assert!(matches!(err, StoreError::Internal("chunk_corrupted")));
    }

    #[test]
    fn incremental_device_clocks_tracks_contiguous_frontiers_and_backfills_on_reopen() {
        let dir = TempDir::new().unwrap();
        let group = "55555555-6666-4777-8888-999999999999";
        let auth = [0x66u8; 32];
        let env = |dev: &str, seq: u64| EncryptedEventEnvelope {
            device_id: dev.into(),
            sequence: seq,
            nonce: STANDARD.encode([seq as u8; 12]),
            ciphertext: STANDARD.encode([0x42u8; 32]),
        };

        {
            let store = Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap();
            let clock = store
                .push_events(group, &auth, &[env("dev-a", 1), env("dev-a", 3), env("dev-b", 2)])
                .unwrap();
            assert_eq!(clock, BTreeMap::from([("dev-a".to_owned(), 1)]));

            // Simulate upgrading a legacy DB where device_clocks was empty
            let conn = store.lock_write().unwrap();
            conn.execute("DELETE FROM device_clocks", []).unwrap();
        }

        let reopened = Store::open(dir.path(), 8, 64 * 1024 * 1024).unwrap();
        assert_eq!(
            reopened.group_status(group, &auth).unwrap(),
            BTreeMap::from([("dev-a".to_owned(), 1)])
        );
        // Backfill gaps -> frontiers jump to { dev-a: 3, dev-b: 2 }
        let after = reopened
            .push_events(group, &auth, &[env("dev-a", 2), env("dev-b", 1)])
            .unwrap();
        assert_eq!(
            after,
            BTreeMap::from([("dev-a".to_owned(), 3), ("dev-b".to_owned(), 2)])
        );
    }
}
