use crate::{CHUNK_SIZE, MAX_PULL_LIMIT};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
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

fn validate_nonce(nonce_b64: &str) -> Result<(), StoreError> {
    let decoded = STANDARD
        .decode(nonce_b64)
        .map_err(|_| StoreError::InvalidInput("invalid_nonce"))?;
    if decoded.len() != NONCE_BYTES {
        return Err(StoreError::InvalidInput("invalid_nonce"));
    }
    Ok(())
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

pub struct Store {
    conn: Mutex<Connection>,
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
        fs::create_dir_all(data_dir).map_err(|_| StoreError::Internal("create_data_dir_failed"))?;
        let objects_dir = data_dir.join("objects");
        fs::create_dir_all(&objects_dir)
            .map_err(|_| StoreError::Internal("create_objects_dir_failed"))?;

        let db_path = data_dir.join("relay.sqlite3");
        let conn =
            Connection::open(&db_path).map_err(|_| StoreError::Internal("open_db_failed"))?;
        conn.execute_batch(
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
                 PRIMARY KEY (group_id, object_key, chunk_index),
                 FOREIGN KEY (group_id, object_key) REFERENCES objects(group_id, object_key) ON DELETE CASCADE
             );",
        )
        .map_err(|_| StoreError::Internal("init_schema_failed"))?;

        Ok(Self {
            conn: Mutex::new(conn),
            objects_dir,
            max_groups,
            max_group_bytes,
        })
    }

    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, StoreError> {
        self.conn
            .lock()
            .map_err(|_| StoreError::Internal("store_lock_poisoned"))
    }

    /// Computes a strictly safe disk path `<data_dir>/objects/<sha256(group_id)>/<object_key>/<chunk_index>.bin`.
    /// Callers must pass an already-validated 64-lowercase-hex `object_key`.
    fn chunk_path(
        &self,
        group_id: &str,
        object_key: &str,
        chunk_index: u64,
    ) -> Result<PathBuf, StoreError> {
        if !is_valid_hex_64(object_key) {
            return Err(StoreError::InvalidInput("invalid_object_key"));
        }
        Ok(self
            .objects_dir
            .join(group_dir_hash(group_id))
            .join(object_key)
            .join(format!("{chunk_index}.bin")))
    }

    fn verify_or_bind_group(
        &self,
        tx: &Transaction<'_>,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<u64, StoreError> {
        let existing: Option<(Vec<u8>, i64)> = tx
            .query_row(
                "SELECT auth_token_hash, used_bytes FROM groups WHERE group_id = ?1",
                params![group_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| StoreError::Internal("group_lookup_failed"))?;

        if let Some((stored_hash, used_bytes)) = existing {
            if stored_hash.len() != 32 || !bool::from(stored_hash.as_slice().ct_eq(auth_token_hash))
            {
                return Err(StoreError::Unauthorized);
            }
            let used = u64::try_from(used_bytes).unwrap_or(0);
            return Ok(used);
        }

        let group_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM groups", [], |row| row.get(0))
            .map_err(|_| StoreError::Internal("group_count_failed"))?;
        if usize::try_from(group_count).unwrap_or(usize::MAX) >= self.max_groups {
            return Err(StoreError::QuotaExceeded("max_groups_exceeded"));
        }

        tx.execute(
            "INSERT INTO groups (group_id, auth_token_hash, used_bytes, created_at)
             VALUES (?1, ?2, 0, ?3)",
            params![group_id, auth_token_hash.as_slice(), unix_timestamp_secs()],
        )
        .map_err(|_| StoreError::Internal("group_insert_failed"))?;
        Ok(0)
    }

    pub fn group_status(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<BTreeMap<String, u64>, StoreError> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;
        let clock = compute_received_clock(&tx, group_id)?;
        tx.commit()
            .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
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
            validate_nonce(&env.nonce)?;
            decode_ciphertext(&env.ciphertext, MAX_EVENT_CIPHERTEXT_BYTES)?;
        }

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        let mut used_bytes = self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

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
                .map_err(|_| StoreError::Internal("event_lookup_failed"))?;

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
            .map_err(|_| StoreError::Internal("event_insert_failed"))?;
            used_bytes = next_used;
        }

        tx.execute(
            "UPDATE groups SET used_bytes = ?1 WHERE group_id = ?2",
            params![used_bytes.min(i64::MAX as u64) as i64, group_id],
        )
        .map_err(|_| StoreError::Internal("group_usage_update_failed"))?;

        let clock = compute_received_clock(&tx, group_id)?;
        tx.commit()
            .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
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

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

        let device_ids: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT DISTINCT device_id FROM events
                     WHERE group_id = ?1
                     ORDER BY device_id COLLATE BINARY ASC",
                )
                .map_err(|_| StoreError::Internal("pull_devices_prepare_failed"))?;
            let rows = stmt
                .query_map(params![group_id], |row| row.get::<_, String>(0))
                .map_err(|_| StoreError::Internal("pull_devices_query_failed"))?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row.map_err(|_| StoreError::Internal("pull_devices_row_failed"))?);
            }
            list
        };

        let mut out = Vec::new();
        let mut total_bytes: usize = 0;
        let mut budget_reached = false;
        {
            let mut stmt = tx
                .prepare(
                    "SELECT sequence, nonce, ciphertext FROM events
                     WHERE group_id = ?1 AND device_id = ?2 AND sequence > ?3
                     ORDER BY sequence ASC
                     LIMIT ?4",
                )
                .map_err(|_| StoreError::Internal("pull_events_prepare_failed"))?;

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
                    .map_err(|_| StoreError::Internal("pull_events_query_failed"))?;
                for row in rows {
                    let (seq, nonce, ciphertext) =
                        row.map_err(|_| StoreError::Internal("pull_events_row_failed"))?;
                    let env_bytes = device_id
                        .len()
                        .saturating_add(nonce.len())
                        .saturating_add(ciphertext.len())
                        .saturating_add(96);
                    if !out.is_empty()
                        && total_bytes.saturating_add(env_bytes) > MAX_PULL_RESPONSE_BYTES
                    {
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
        }

        tx.commit()
            .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
        Ok(out)
    }

    pub fn list_objects(
        &self,
        group_id: &str,
        auth_token_hash: &[u8; 32],
    ) -> Result<Vec<RelayObjectEntry>, StoreError> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

        let objects = {
            let mut stmt = tx
                .prepare(
                    "SELECT object_key, meta_nonce, meta_ciphertext, complete
                     FROM objects
                     WHERE group_id = ?1
                     ORDER BY object_key COLLATE BINARY ASC",
                )
                .map_err(|_| StoreError::Internal("list_objects_prepare_failed"))?;
            let rows = stmt
                .query_map(params![group_id], |row| {
                    let complete_int: i64 = row.get(3)?;
                    Ok(RelayObjectEntry {
                        object_key: row.get(0)?,
                        meta_nonce: row.get(1)?,
                        meta_ciphertext: row.get(2)?,
                        complete: complete_int != 0,
                    })
                })
                .map_err(|_| StoreError::Internal("list_objects_query_failed"))?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row.map_err(|_| StoreError::Internal("list_objects_row_failed"))?);
            }
            list
        };

        tx.commit()
            .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
        Ok(objects)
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
        validate_nonce(meta_nonce)?;
        decode_ciphertext(meta_ciphertext, MAX_META_CIPHERTEXT_BYTES)?;

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        let used_bytes = self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

        let existing_complete: Option<i64> = tx
            .query_row(
                "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                params![group_id, object_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| StoreError::Internal("object_lookup_failed"))?;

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
                .map_err(|_| StoreError::Internal("object_insert_failed"))?;
                tx.execute(
                    "UPDATE groups SET used_bytes = ?1 WHERE group_id = ?2",
                    params![next_used.min(i64::MAX as u64) as i64, group_id],
                )
                .map_err(|_| StoreError::Internal("group_usage_update_failed"))?;
                false
            }
        };

        let received = list_received_chunks(&tx, group_id, object_key)?;
        tx.commit()
            .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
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
        validate_nonce(nonce)?;
        let raw_ciphertext = decode_ciphertext(ciphertext_b64, MAX_CHUNK_CIPHERTEXT_BYTES)?;
        let chunk_file = self.chunk_path(group_id, object_key, chunk_index)?;

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        let used_bytes = self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

        let complete_flag: i64 = tx
            .query_row(
                "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                params![group_id, object_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| StoreError::Internal("object_lookup_failed"))?
            .ok_or(StoreError::NotFound)?;

        let existing_chunk: Option<(String, i64)> = tx
            .query_row(
                "SELECT nonce, ciphertext_bytes FROM object_chunks
                 WHERE group_id = ?1 AND object_key = ?2 AND chunk_index = ?3",
                params![group_id, object_key, chunk_index as i64],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| StoreError::Internal("chunk_lookup_failed"))?;

        if complete_flag != 0 {
            if let Some((existing_nonce, _)) = existing_chunk
                && existing_nonce == nonce
                && fs::read(&chunk_file)
                    .map(|bytes| bytes == raw_ciphertext)
                    .unwrap_or(false)
            {
                let received = list_received_chunks(&tx, group_id, object_key)?;
                tx.commit()
                    .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
                return Ok(ObjectProgress {
                    complete: true,
                    received,
                    chunk_size: CHUNK_SIZE,
                });
            }
            return Err(StoreError::Equivocation);
        }

        let old_bytes = existing_chunk
            .as_ref()
            .map(|(old_nonce, old_ct_len)| {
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

        let backup_file =
            write_atomic_with_backup(&chunk_file, &raw_ciphertext, existing_chunk.is_some())?;

        let db_result = (|| -> Result<Vec<u64>, StoreError> {
            tx.execute(
                "INSERT INTO object_chunks (group_id, object_key, chunk_index, offset, nonce, ciphertext_bytes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(group_id, object_key, chunk_index) DO UPDATE SET
                     offset = excluded.offset,
                     nonce = excluded.nonce,
                     ciphertext_bytes = excluded.ciphertext_bytes",
                params![
                    group_id,
                    object_key,
                    chunk_index as i64,
                    offset as i64,
                    nonce,
                    raw_ciphertext.len() as i64,
                ],
            )
            .map_err(|_| StoreError::Internal("chunk_upsert_failed"))?;

            tx.execute(
                "UPDATE groups SET used_bytes = ?1 WHERE group_id = ?2",
                params![next_used.min(i64::MAX as u64) as i64, group_id],
            )
            .map_err(|_| StoreError::Internal("group_usage_update_failed"))?;

            let received = list_received_chunks(&tx, group_id, object_key)?;
            tx.commit()
                .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
            Ok(received)
        })();

        match db_result {
            Ok(received) => {
                if let Some(bak) = backup_file {
                    let _ = fs::remove_file(bak);
                }
                Ok(ObjectProgress {
                    complete: false,
                    received,
                    chunk_size: CHUNK_SIZE,
                })
            }
            Err(err) => {
                if let Some(bak) = backup_file {
                    let _ = fs::rename(&bak, &chunk_file);
                } else if existing_chunk.is_none() {
                    let _ = fs::remove_file(&chunk_file);
                }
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
        let chunk_file = self.chunk_path(group_id, object_key, chunk_index)?;

        let (nonce, raw_locked): (String, Option<Vec<u8>>) = {
            let mut conn = self.lock_conn()?;
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
            self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;
            let found = tx
                .query_row(
                    "SELECT c.nonce, o.complete
                     FROM object_chunks c
                     JOIN objects o
                       ON o.group_id = c.group_id AND o.object_key = c.object_key
                     WHERE c.group_id = ?1 AND c.object_key = ?2 AND c.chunk_index = ?3",
                    params![group_id, object_key, chunk_index as i64],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                )
                .optional()
                .map_err(|_| StoreError::Internal("chunk_lookup_failed"))?;
            tx.commit()
                .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
            let (nonce, complete_flag) = found.ok_or(StoreError::NotFound)?;
            // Incomplete objects can have chunks overwritten by a concurrent put_chunk;
            // read their bytes while still holding the store mutex so nonce and ciphertext match.
            let raw_locked = if complete_flag == 0 {
                Some(fs::read(&chunk_file).map_err(|_| StoreError::Internal("chunk_read_failed"))?)
            } else {
                None
            };
            (nonce, raw_locked)
        };

        let raw = match raw_locked {
            Some(bytes) => bytes,
            None => fs::read(&chunk_file).map_err(|_| StoreError::Internal("chunk_read_failed"))?,
        };
        Ok(EncryptedChunkPayload {
            offset,
            nonce,
            ciphertext: STANDARD.encode(raw),
        })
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

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| StoreError::Internal("tx_begin_failed"))?;
        self.verify_or_bind_group(&tx, group_id, auth_token_hash)?;

        let exists: Option<i64> = tx
            .query_row(
                "SELECT complete FROM objects WHERE group_id = ?1 AND object_key = ?2",
                params![group_id, object_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| StoreError::Internal("object_lookup_failed"))?;
        if exists.is_none() {
            return Err(StoreError::NotFound);
        }

        let received = list_received_chunks(&tx, group_id, object_key)?;
        if received.len() as u64 != chunk_count
            || received
                .iter()
                .enumerate()
                .any(|(expected, &actual)| actual != expected as u64)
        {
            return Err(StoreError::InvalidInput("missing_chunks"));
        }

        for chunk_index in 0..chunk_count {
            let chunk_file = self.chunk_path(group_id, object_key, chunk_index)?;
            if !chunk_file.is_file() {
                return Err(StoreError::InvalidInput("missing_chunks"));
            }
        }

        tx.execute(
            "UPDATE objects SET complete = 1 WHERE group_id = ?1 AND object_key = ?2",
            params![group_id, object_key],
        )
        .map_err(|_| StoreError::Internal("object_finish_failed"))?;
        tx.commit()
            .map_err(|_| StoreError::Internal("tx_commit_failed"))?;
        Ok(true)
    }
}

fn compute_received_clock(
    tx: &Transaction<'_>,
    group_id: &str,
) -> Result<BTreeMap<String, u64>, StoreError> {
    let mut stmt = tx
        .prepare(
            "SELECT device_id, sequence FROM events
             WHERE group_id = ?1
             ORDER BY device_id COLLATE BINARY ASC, sequence ASC",
        )
        .map_err(|_| StoreError::Internal("clock_prepare_failed"))?;
    let rows = stmt
        .query_map(params![group_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|_| StoreError::Internal("clock_query_failed"))?;

    let mut frontiers: BTreeMap<String, u64> = BTreeMap::new();
    for row in rows {
        let (device_id, seq_i64) = row.map_err(|_| StoreError::Internal("clock_row_failed"))?;
        let Ok(seq) = u64::try_from(seq_i64) else {
            continue;
        };
        let current = frontiers.get(&device_id).copied().unwrap_or(0);
        if seq == current + 1 {
            frontiers.insert(device_id, seq);
        }
    }
    Ok(frontiers)
}

fn list_received_chunks(
    tx: &Transaction<'_>,
    group_id: &str,
    object_key: &str,
) -> Result<Vec<u64>, StoreError> {
    let mut stmt = tx
        .prepare(
            "SELECT chunk_index FROM object_chunks
             WHERE group_id = ?1 AND object_key = ?2
             ORDER BY chunk_index ASC",
        )
        .map_err(|_| StoreError::Internal("chunks_prepare_failed"))?;
    let rows = stmt
        .query_map(params![group_id, object_key], |row| row.get::<_, i64>(0))
        .map_err(|_| StoreError::Internal("chunks_query_failed"))?;
    let mut indices = Vec::new();
    for row in rows {
        let idx = row.map_err(|_| StoreError::Internal("chunks_row_failed"))?;
        if let Ok(u) = u64::try_from(idx) {
            indices.push(u);
        }
    }
    Ok(indices)
}

fn write_atomic_with_backup(
    target: &Path,
    bytes: &[u8],
    preserve_existing: bool,
) -> Result<Option<PathBuf>, StoreError> {
    let parent = target
        .parent()
        .ok_or(StoreError::Internal("invalid_chunk_path"))?;
    fs::create_dir_all(parent).map_err(|_| StoreError::Internal("create_chunk_dir_failed"))?;

    let counter = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let tmp_path = parent.join(format!(".tmp-{pid}-{counter}.bin"));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
        return Err(StoreError::Internal("chunk_write_failed"));
    }

    let backup_path = if preserve_existing && target.exists() {
        let bak = parent.join(format!(".bak-{pid}-{counter}.bin"));
        if fs::rename(target, &bak).is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err(StoreError::Internal("chunk_backup_failed"));
        }
        Some(bak)
    } else {
        None
    };

    if fs::rename(&tmp_path, target).is_err() {
        let _ = fs::remove_file(&tmp_path);
        if let Some(bak) = backup_path {
            let _ = fs::rename(&bak, target);
        }
        return Err(StoreError::Internal("chunk_rename_failed"));
    }
    Ok(backup_path)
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
    fn write_atomic_with_backup_preserves_and_restores_previous_chunk_on_rollback() {
        let dir = TempDir::new().unwrap();
        let chunk_file = dir.path().join("0.bin");
        let bak_initial = write_atomic_with_backup(&chunk_file, b"first-version", false).unwrap();
        assert!(bak_initial.is_none());
        assert_eq!(fs::read(&chunk_file).unwrap(), b"first-version");

        let bak_overwrite = write_atomic_with_backup(&chunk_file, b"second-version", true).unwrap();
        let bak_path = bak_overwrite.expect("overwrite must preserve backup");
        assert_eq!(fs::read(&chunk_file).unwrap(), b"second-version");
        assert_eq!(fs::read(&bak_path).unwrap(), b"first-version");

        // Simulating DB commit failure restores the exact original bytes.
        fs::rename(&bak_path, &chunk_file).unwrap();
        assert_eq!(fs::read(&chunk_file).unwrap(), b"first-version");
    }
}
