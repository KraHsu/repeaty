mod checkpoint;
mod commit;
mod schema;
mod validate;

#[cfg(test)]
#[path = "../records_snapshot_tests.rs"]
mod snapshot_tests;

use crate::{
    error::{Error, Result},
    files,
};
use cap_std::fs::Dir;
use chrono::{SecondsFormat, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};

pub use crate::files::{MAX_DOCUMENT, MAX_MEDIA, media_limit};
pub use checkpoint::{
    CheckpointCreate, CheckpointPolicy, CheckpointPruneRules, CheckpointUpdate,
};

pub const STORES: [&str; 19] = [
    "decks",
    "notes",
    "cards",
    "reviews",
    "media",
    "savedSearches",
    "practices",
    "attempts",
    "sources",
    "materialReceipts",
    "automationReceipts",
    "materialFolders",
    "materialCollections",
    "sourceConnections",
    "sourceCandidates",
    "studySettings",
    "studyEvents",
    "studyActivity",
    "fsrsModels",
];

pub(crate) fn store_limit(store: &str) -> i64 {
    match store {
        "decks" => 1_000,
        "notes" => 100_000,
        "cards" => 200_000,
        "reviews" => 500_000,
        "practices" => 100_000,
        "attempts" => 500_000,
        "savedSearches" => 100,
        "sources" => 10_000,
        "materialReceipts" => 100_000,
        "automationReceipts" => 100_000,
        "materialFolders" | "materialCollections" => 10_000,
        "sourceConnections" => 100,
        "sourceCandidates" => 10_000,
        "studySettings" => 1,
        "studyEvents" | "studyActivity" => 500_000,
        "fsrsModels" => 200,
        "media" => 1_600_000,
        _ => 500_000,
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Commit {
    pub expected_revision: i64,
    pub patches: Vec<Patch>,
    pub reason: Option<String>,
    #[serde(default)]
    pub operation_history: Option<Value>,
    #[serde(default)]
    pub retired: Option<Vec<Value>>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    pub store: String,
    pub id: String,
    pub position: Option<i64>,
    pub value: Option<Value>,
    #[serde(default, rename = "positionOnly")]
    pub position_only: bool,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum ReadAttempts {
    One { id: String, revision: i64 },
    Batch { offset: i64, revision: i64 },
}

pub struct Database {
    pub(crate) connection: Connection,
    pub(crate) sync_device: Option<String>,
    assets: Arc<Dir>,
    assets_dir: PathBuf,
    staging_dir: PathBuf,
    validators: HashMap<String, jsonschema::Validator>,
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.encode_utf16().count() <= 150
}

pub(super) fn revision(db: &Connection) -> Result<i64> {
    Ok(
        db.query_row("SELECT revision FROM workspace WHERE id=1", [], |row| {
            row.get(0)
        })?,
    )
}

pub(super) fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(super) fn read_asset(dir: &Dir, path: &str) -> std::io::Result<Vec<u8>> {
    let (hash, extension) = path
        .split_once('.')
        .ok_or(std::io::ErrorKind::InvalidInput)?;
    if !files::is_sha256_hex(hash)
        || extension.is_empty()
        || !extension.bytes().all(|c| c.is_ascii_alphanumeric())
    {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let bytes = files::read_stable_file(
        files::open_cap_file(dir, Path::new(path))?,
        files::media_size_limit_for_path(path),
    )?;
    if files::digest(&bytes) != hash {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

impl Database {
    pub fn open(path: &Path, assets: Arc<Dir>) -> Result<Self> {
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        let media = parent.join("media");
        let staging = parent.join("staging");
        let (assets_dir, staging_dir) = if media.is_dir() && staging.is_dir() {
            (media, staging)
        } else {
            (parent.to_path_buf(), parent.to_path_buf())
        };
        Self::open_with_dirs(path, assets, assets_dir, staging_dir)
    }

    pub(crate) fn open_with_dirs(
        path: &Path,
        assets: Arc<Dir>,
        assets_dir: PathBuf,
        staging_dir: PathBuf,
    ) -> Result<Self> {
        let mut connection = Connection::open(path)?;
        schema::initialize(&mut connection)?;
        let asset_reader = assets.clone();
        connection.create_scalar_function(
            "asset_bytes",
            1,
            rusqlite::functions::FunctionFlags::SQLITE_UTF8
                | rusqlite::functions::FunctionFlags::SQLITE_DIRECTONLY,
            move |ctx| {
                let path: String = ctx.get(0)?;
                read_asset(&asset_reader, &path)
                    .map_err(|error| rusqlite::Error::UserFunctionError(Box::new(error)))
            },
        )?;
        let validators = validate::load_validators()?;
        crate::attachments::schema(&connection)?;
        crate::retirement::history_schema(&connection)?;
        crate::sync::schema(&connection)?;
        Ok(Self {
            connection,
            sync_device: None,
            validators,
            assets,
            assets_dir,
            staging_dir,
        })
    }

    pub fn load(&mut self) -> Result<Value> {
        self.load_history(false)
    }

    pub fn load_summary(&mut self) -> Result<Value> {
        self.load_history(true)
    }

    fn load_history(&mut self, summary: bool) -> Result<Value> {
        let tx = self.connection.transaction()?;
        let current = revision(&tx)?;
        Self::checkpoint(&tx, "定时快照", false)?;
        let library = Self::library_history(&tx, summary)?;
        let history = tx
            .query_row("SELECT data FROM operation_history WHERE id=1", [], |r| {
                r.get::<_, String>(0)
            })
            .optional()?;
        let operation_history: Option<Value> =
            history.map(|raw| serde_json::from_str(&raw)).transpose()?;
        tx.commit()?;
        let mut snapshot = json!({"revision":current,"library":library});
        if let Some(history) = operation_history {
            snapshot["operationHistory"] = history;
        }
        Ok(snapshot)
    }

    fn library_history(db: &Connection, summary: bool) -> Result<Value> {
        let mut library = json!({"version":19});
        for store in STORES {
            let data = if store == "attempts" && summary {
                "json_remove(data,'$.code','$.result.detail')"
            } else {
                "data"
            };
            let mut stmt = db.prepare(&format!("SELECT {data} FROM {store} ORDER BY position"))?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            library[store] = Value::Array(
                rows.iter()
                    .map(|s| serde_json::from_str(s))
                    .collect::<std::result::Result<_, _>>()?,
            );
        }
        Ok(library)
    }

    pub fn read_attempts(&mut self, input: ReadAttempts) -> Result<Value> {
        let tx = self.connection.transaction()?;
        let current = revision(&tx)?;
        let mut values = Vec::new();
        match input {
            ReadAttempts::One { id, revision } => {
                if !valid_id(&id) || revision < 0 {
                    return Err(Error::invalid());
                }
                if current != revision {
                    return Err(Error::conflict());
                }
                let data: String = tx
                    .query_row("SELECT data FROM attempts WHERE id=?1", [&id], |row| {
                        row.get(0)
                    })
                    .optional()?
                    .ok_or_else(Error::missing)?;
                values.push(serde_json::from_str::<Value>(&data)?);
            }
            ReadAttempts::Batch { offset, revision } => {
                if !(0..=500_000).contains(&offset) || revision < 0 {
                    return Err(Error::invalid());
                }
                if current != revision {
                    return Err(Error::conflict());
                }
                let mut stmt = tx.prepare("SELECT position,data FROM attempts WHERE position>=?1 ORDER BY position LIMIT 128")?;
                let mut rows = stmt.query([offset])?;
                let mut bytes = 0;
                while let Some(row) = rows.next()? {
                    let position: i64 = row.get(0)?;
                    if position != offset + values.len() as i64 {
                        return Err(Error::invalid());
                    }
                    let data: String = row.get(1)?;
                    if !values.is_empty() && bytes + data.len() > 4 * 1024 * 1024 {
                        break;
                    }
                    bytes += data.len();
                    values.push(serde_json::from_str::<Value>(&data)?);
                }
            }
        }
        tx.commit()?;
        Ok(json!({"revision":current,"attempts":values}))
    }
}
