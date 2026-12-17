//! The desktop's active learning store. SQLite commits accepted records and durable
//! publication intents together; working Markdown is never overwritten after an external edit.
mod operations;
mod recovery;
mod scan;
#[cfg(test)]
mod tests;

use crate::{
    error::{Error, Result},
    files,
    records::Database,
    retirement, working_media,
};
use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File},
    io,
    path::{Component, Path, PathBuf},
    sync::Arc,
};
use uuid::Uuid;

const FORMAT: &str = "repeaty-workspace";
const APP_ID: i32 = 0x52505459;
const MANAGED_DIRS: [&str; 8] = [
    ".repeaty",
    ".repeaty/objects",
    ".repeaty/staging",
    ".repeaty/retained",
    ".repeaty/media",
    "notes",
    "sources",
    "assets",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Marker {
    pub format: String,
    pub version: u32,
    pub id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Document {
    pub kind: String,
    pub id: String,
    pub path: String,
    pub raw: Option<String>,
    pub expected_hash: Option<String>,
    /// An explicit external acceptance checks the observed disk bytes independently.
    #[serde(default)]
    pub working_hash: Option<String>,
    #[serde(default)]
    pub missing: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Save {
    pub operation_id: String,
    pub expected_revision: i64,
    pub patches: Vec<crate::records::Patch>,
    pub documents: Vec<Document>,
    pub reason: Option<String>,
    #[serde(default)]
    pub operation_history: Option<Value>,
    #[serde(default)]
    pub retired: Option<Vec<Value>>,
    #[serde(default)]
    pub sync: Option<crate::sync::Apply>,
    pub consume_card_draft: Option<String>,
    #[serde(default)]
    pub consume_source_draft: Option<String>,
    #[serde(default)]
    pub scan_hash: Option<String>,
    #[serde(default)]
    pub asset_observations: Vec<working_media::Observation>,
    #[serde(default)]
    pub skip_checkpoint: bool,
}

struct Lock(File);
impl Drop for Lock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

pub struct Library {
    pub(crate) root: PathBuf,
    pub(crate) anchor: Arc<Dir>,
    identity: same_file::Handle,
    members: Vec<(String, same_file::Handle)>,
    pub id: String,
    pub token: String,
    pub(crate) db: Database,
    _lock: Lock,
}

pub(super) fn fail(code: &'static str) -> Error {
    Error(code)
}

pub(super) fn io_error(error: io::Error) -> Error {
    match error.kind() {
        io::ErrorKind::NotFound => fail("workspace-missing"),
        io::ErrorKind::PermissionDenied => fail("permission-denied"),
        io::ErrorKind::StorageFull => Error::disk_full(),
        _ if cfg!(windows) && matches!(error.raw_os_error(), Some(39 | 112)) => Error::disk_full(),
        _ => fail("storage-error"),
    }
}

pub(super) fn plain(path: &Path, directory: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(io_error)?;
    if files::is_reparse_or_symlink(&meta)
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return Err(fail("unsafe-file"));
    }
    Ok(())
}

impl Library {
    pub fn create(root: &Path) -> Result<Self> {
        plain(root, true)?;
        if fs::read_dir(root)?.next().is_some() {
            return Err(fail("workspace-not-empty"));
        }
        for name in [".repeaty", "notes", "sources", "assets"] {
            files::create_private_dir(&root.join(name))?;
        }
        for name in ["objects", "staging", "retained", "media"] {
            files::create_private_dir(&root.join(".repeaty").join(name))?;
        }
        let marker = Marker {
            format: FORMAT.into(),
            version: 3,
            id: Uuid::new_v4().to_string(),
        };
        // Publish the marker only after the database has been initialized.
        let root = fs::canonicalize(root)?;
        let anchor = Arc::new(Dir::open_ambient_dir(&root, cap_std::ambient_authority())?);
        let db = Database::open_with_dirs(
            &root.join(".repeaty/state.sqlite3"),
            Arc::new(anchor.open_dir(".repeaty/media")?),
            root.join(".repeaty/media"),
            root.join(".repeaty/staging"),
        )?;
        Self::schema(&db, &marker.id)?;
        drop(db);
        files::write_atomic_new(
            &root.join(".repeaty/staging"),
            &root.join("workspace.json"),
            "marker",
            &serde_json::to_vec_pretty(&marker)?,
            None,
        )?;
        Self::open(&root)
    }

    fn schema(db: &Database, id: &str) -> Result<()> {
        db.connection.execute_batch(
            "PRAGMA synchronous=FULL;
          CREATE TABLE workspace_identity(id TEXT NOT NULL);
          CREATE TABLE documents(kind TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL UNIQUE,hash TEXT NOT NULL,PRIMARY KEY(kind,id));
          CREATE TABLE publications(operation TEXT NOT NULL,path TEXT NOT NULL,hash TEXT,expected TEXT,status TEXT NOT NULL DEFAULT 'pending',PRIMARY KEY(operation,path));
          CREATE INDEX publications_status ON publications(status);
          CREATE TABLE receipts(id TEXT PRIMARY KEY,digest TEXT NOT NULL,revision INTEGER NOT NULL);
          CREATE TABLE card_drafts(id TEXT PRIMARY KEY,data TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS source_drafts(id TEXT PRIMARY KEY,data TEXT NOT NULL);
          CREATE TABLE values_store(namespace TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(namespace,id));",
        )?;
        retirement::schema(&db.connection)?;
        db.connection
            .execute("INSERT INTO workspace_identity VALUES(?1)", [id])?;
        db.connection
            .pragma_update(None, "application_id", APP_ID)?;
        Ok(())
    }

    pub fn open(root: &Path) -> Result<Self> {
        let root = fs::canonicalize(root).map_err(io_error)?;
        plain(&root, true)?;
        let marker_path = root.join("workspace.json");
        plain(&marker_path, false).map_err(|error| match error {
            Error("workspace-missing") => fail("workspace-not-initialized"),
            other => other,
        })?;
        let marker: Marker =
            serde_json::from_slice(&files::read_stable(&marker_path).map_err(io_error)?)
                .map_err(|_| fail("workspace-incompatible"))?;
        if marker.format != FORMAT || marker.version != 3 || Uuid::parse_str(&marker.id).is_err() {
            return Err(fail("workspace-incompatible"));
        }
        for path in MANAGED_DIRS {
            plain(&root.join(path), true)?;
        }
        let lock_path = root.join(".repeaty/workspace.lock");
        let lock = files::open_lock_file(&lock_path).map_err(|error| {
            if files::is_unsafe_open_error(&error) {
                fail("unsafe-file")
            } else {
                io_error(error)
            }
        })?;
        lock.try_lock()
            .map_err(|_| fail("workspace-already-open"))?;
        let lock = Lock(lock);
        let db_path = root.join(".repeaty/state.sqlite3");
        let _ = files::regular_file(&db_path).map_err(io_error)?;
        // Reject unknown databases before Database::open can create any tables.
        let check = rusqlite::Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let app: i32 = check.pragma_query_value(None, "application_id", |r| r.get(0))?;
        let version: i32 = check.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let identity: String = check
            .query_row("SELECT id FROM workspace_identity", [], |r| r.get(0))
            .map_err(|_| fail("workspace-incompatible"))?;
        if app != APP_ID
            || ![10, 11, 12, 13, 14, 15, 16, 17, 18].contains(&version)
            || identity != marker.id
        {
            return Err(fail("workspace-incompatible"));
        }
        drop(check);
        let anchor = Arc::new(Dir::open_ambient_dir(&root, cap_std::ambient_authority())?);
        let identity = same_file::Handle::from_file(anchor.try_clone()?.into_std_file())?;
        let db = Database::open_with_dirs(
            &db_path,
            Arc::new(anchor.open_dir(".repeaty/media")?),
            root.join(".repeaty/media"),
            root.join(".repeaty/staging"),
        )?;
        let mut members = [
            ".repeaty",
            ".repeaty/state.sqlite3",
            "workspace.json",
            ".repeaty/objects",
            ".repeaty/staging",
            ".repeaty/retained",
            ".repeaty/media",
            "notes",
            "sources",
            "assets",
        ]
        .into_iter()
        .map(|name| {
            Ok((
                name.to_owned(),
                same_file::Handle::from_path(root.join(name))?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
        members.push((
            ".repeaty/workspace.lock".to_owned(),
            same_file::Handle::from_file(lock.0.try_clone()?)?,
        ));
        let mut library = Self {
            root,
            anchor,
            identity,
            members,
            id: marker.id,
            token: Uuid::new_v4().to_string(),
            db,
            _lock: lock,
        };
        library.recover()?;
        crate::attachments::recover(&library.db.connection, &library.anchor)?;
        Ok(library)
    }

    pub fn path(&self) -> &Path {
        &self.root
    }

    pub fn guard(&self, token: &str) -> Result<()> {
        if token != self.token {
            return Err(fail("stale-workspace-session"));
        }
        if self.identity != same_file::Handle::from_path(&self.root).map_err(io_error)? {
            return Err(fail("workspace-identity-changed"));
        }
        for (name, identity) in &self.members {
            if identity != &same_file::Handle::from_path(self.root.join(name)).map_err(io_error)? {
                return Err(fail("workspace-identity-changed"));
            }
        }
        for part in MANAGED_DIRS {
            plain(&self.root.join(part), true)?;
        }
        Ok(())
    }

    pub(super) fn target(&self, path: &str) -> Result<PathBuf> {
        if path.len() > 1024
            || path.contains('\\')
            || !path.ends_with(".md")
            || !(path.starts_with("notes/") || path.starts_with("sources/"))
        {
            return Err(Error::invalid());
        }
        if Path::new(path)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(Error::invalid());
        }
        let target = self.root.join(path);
        let mut parent = target.parent();
        while let Some(path) = parent {
            if path == self.root {
                break;
            }
            plain(path, true)?;
            parent = path.parent();
        }
        Ok(target)
    }

    pub(crate) fn read_working(&self, path: &str) -> Result<Option<Vec<u8>>> {
        self.target(path)?;
        match files::open_cap_regular(&self.anchor, path) {
            Ok(file) => match files::read_stable_file(file, files::MAX_TEXT_BYTES) {
                Ok(bytes) => Ok(Some(bytes)),
                Err(error) if error.kind() == io::ErrorKind::FileTooLarge => {
                    Err(fail("file-too-large"))
                }
                Err(error) if files::is_unsafe_open_error(&error) => Err(fail("unsafe-file")),
                Err(error) => Err(io_error(error)),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) if files::is_unsafe_open_error(&error) => Err(fail("unsafe-file")),
            Err(error) => Err(io_error(error)),
        }
    }
}
