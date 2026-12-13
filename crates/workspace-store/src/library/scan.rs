use super::{Library, fail, io_error};
use crate::{
    error::{Error, Result},
    files, retirement,
};
use serde_json::{Value, json};
use std::{io, path::PathBuf};

impl Library {
    pub(super) fn object(&self, hash: &str) -> Result<PathBuf> {
        if !files::is_sha256_hex(hash) {
            return Err(Error::invalid());
        }
        Ok(self.root.join(".repeaty/objects").join(hash))
    }

    pub(super) fn store_object(&self, raw: &str) -> Result<String> {
        if raw.len() as u64 > files::MAX_TEXT_BYTES {
            return Err(fail("file-too-large"));
        }
        let hash = files::digest(raw.as_bytes());
        let path = self.object(&hash)?;
        match files::read_stable(&path) {
            Ok(existing) => {
                if existing != raw.as_bytes() {
                    return Err(fail("corrupt-content-object"));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                files::write_atomic_new(
                    &self.root.join(".repeaty/staging"),
                    &path,
                    "object",
                    raw.as_bytes(),
                    Some(files::MAX_TEXT_BYTES),
                )
                .map_err(|error| {
                    if error.kind() == io::ErrorKind::InvalidData {
                        fail("corrupt-content-object")
                    } else {
                        error.into()
                    }
                })?;
            }
            Err(error) => return Err(error.into()),
        }
        Ok(hash)
    }

    pub fn documents(&self, ids: Option<&[String]>) -> Result<Value> {
        self.document_rows(ids, false)
    }

    pub(super) fn document_rows(&self, ids: Option<&[String]>, retired: bool) -> Result<Value> {
        let table = if retired {
            "(SELECT 'note' AS kind,id,path,hash FROM retired_documents)"
        } else {
            "documents"
        };
        let mut stmt = self.db.connection.prepare(&format!(
            "SELECT kind,id,path,hash FROM {table} WHERE ?1 IS NULL OR id IN (SELECT value FROM json_each(?1)) ORDER BY path"
        ))?;
        let rows = stmt
            .query_map([ids.map(serde_json::to_string).transpose()?], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut result = Vec::new();
        let mut bytes = 0;
        for (kind, id, path, hash) in rows {
            let raw = String::from_utf8(files::read_stable(&self.object(&hash)?)?)
                .map_err(|_| Error::invalid())?;
            if files::digest(raw.as_bytes()) != hash {
                return Err(fail("corrupt-content-object"));
            }
            bytes += raw.len();
            if bytes > 32 * 1024 * 1024 {
                return Err(fail("workspace-limit"));
            }
            result.push(json!({"kind":kind,"id":id,"path":path,"hash":hash,"raw":raw}));
        }
        Ok(Value::Array(result))
    }

    pub fn scan(&self) -> Result<Value> {
        let accepted = self.documents(None)?;
        let mut working = Vec::new();
        let mut bytes = 0usize;
        for folder in ["notes", "sources"] {
            self.walk(folder, 0, &mut working, &mut bytes)?;
        }
        working.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
        let hashes = working
            .iter()
            .map(|file| json!([file["path"], file["hash"]]))
            .collect::<Vec<_>>();
        let scan_hash = files::digest(&serde_json::to_vec(&hashes)?);
        let retired = retirement::listing(&self.db.connection, "", 0)?;
        Ok(json!({
            "accepted": accepted,
            "working": working,
            "scanHash": scan_hash,
            "retired": retired["notes"],
            "retiredCount": retired["total"],
            "attention": self.attention()?
        }))
    }

    pub(crate) fn walk(
        &self,
        path: &str,
        depth: usize,
        out: &mut Vec<Value>,
        bytes: &mut usize,
    ) -> Result<()> {
        if depth > 12 || out.len() >= 4096 {
            return Err(fail("workspace-limit"));
        }
        let dir = match files::open_cap_dir_path(&self.anchor, path) {
            Ok(dir) => dir,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) if files::is_unsafe_open_error(&error) => return Err(fail("unsafe-file")),
            Err(error) => return Err(io_error(error)),
        };
        let entries = match dir.entries() {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io_error(error)),
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(io_error(error)),
            };
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| fail("invalid-utf8"))?;
            if name.starts_with('.') {
                continue;
            }
            let child_path = format!("{path}/{name}");
            let meta = match dir.symlink_metadata(&name) {
                Ok(meta) => meta,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(io_error(error)),
            };
            if files::is_cap_reparse_or_symlink(&meta) {
                return Err(fail("unsafe-file"));
            }
            if meta.is_dir() {
                self.walk(&child_path, depth + 1, out, bytes)?;
            } else if meta.is_file() && child_path.ends_with(".md") {
                if out.len() >= 4096 {
                    return Err(fail("workspace-limit"));
                }
                let Some(raw) = self.read_working(&child_path)? else {
                    continue;
                };
                *bytes += raw.len();
                if *bytes > 32 * 1024 * 1024 {
                    return Err(fail("workspace-limit"));
                }
                let raw = String::from_utf8(raw).map_err(|_| fail("invalid-utf8"))?;
                out.push(json!({"path":child_path,"raw":raw,"hash":files::digest(raw.as_bytes())}));
            }
        }
        Ok(())
    }
}
