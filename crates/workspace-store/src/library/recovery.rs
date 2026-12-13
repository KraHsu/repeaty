use super::{Library, fail, io_error};
use crate::{
    atomic,
    error::{Error, Result},
    files,
};
use rusqlite::params;
use serde_json::{Value, json};
use std::{fs, io, path::Path};
use uuid::Uuid;

enum RecoverOutcome {
    Done,
    Conflict,
    KeepPending,
}

impl Library {
    fn read_working_io(&self, path: &str) -> io::Result<Option<Vec<u8>>> {
        match files::open_cap_regular(&self.anchor, path) {
            Ok(file) => Ok(Some(files::read_stable_file(file, files::MAX_TEXT_BYTES)?)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn recover_publication(
        &self,
        path: &str,
        hash: Option<&str>,
        expected: Option<&str>,
        slot: &str,
        staging_dir: &Path,
        candidate: &Path,
        retained: &Path,
    ) -> Result<RecoverOutcome> {
        let target = match self.target(path) {
            Ok(target) => target,
            Err(Error("workspace-missing" | "unsafe-file" | "permission-denied")) => {
                return Ok(RecoverOutcome::Conflict);
            }
            Err(error) => return Err(error),
        };
        let disk = match self.read_working_io(path) {
            Ok(Some(data)) => Some(files::digest(&data)),
            Ok(None) => None,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                return Ok(RecoverOutcome::KeepPending);
            }
            Err(error)
                if error.kind() == io::ErrorKind::FileTooLarge
                    || error.kind() == io::ErrorKind::PermissionDenied
                    || files::is_unsafe_open_error(&error) =>
            {
                return Ok(RecoverOutcome::Conflict);
            }
            Err(error) => return Err(io_error(error)),
        };
        let retained_hash = match files::read_stable(retained) {
            Ok(data) => Some(files::digest(&data)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                return Ok(RecoverOutcome::KeepPending);
            }
            Err(error)
                if error.kind() == io::ErrorKind::FileTooLarge
                    || files::is_unsafe_open_error(&error) =>
            {
                return Ok(RecoverOutcome::Conflict);
            }
            Err(error) => return Err(error.into()),
        };
        let mut candidate_hash = match files::read_stable(candidate) {
            Ok(data) => Some(files::digest(&data)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                return Ok(RecoverOutcome::KeepPending);
            }
            Err(error)
                if error.kind() == io::ErrorKind::FileTooLarge
                    || files::is_unsafe_open_error(&error) =>
            {
                return Ok(RecoverOutcome::Conflict);
            }
            Err(error) => return Err(error.into()),
        };
        if retained_hash.is_some() {
            return Ok(
                if disk.as_deref() == hash && retained_hash.as_deref() == expected {
                    RecoverOutcome::Done
                } else {
                    RecoverOutcome::Conflict
                },
            );
        }
        if candidate_hash.is_some() && candidate_hash.as_deref() != hash {
            // Only treat a mismatched candidate as an exchange residue when the
            // visible target already matches the published hash or the candidate
            // holds the expected displaced bytes; otherwise it is a corrupt/partial
            // staging file from an interrupted write and should be recreated cleanly.
            let is_exchange_residue = disk.as_deref() == hash
                || (expected.is_some() && candidate_hash.as_deref() == expected);
            if is_exchange_residue {
                atomic::publish_new(candidate, retained)?;
                return Ok(
                    if disk.as_deref() == hash && candidate_hash.as_deref() == expected {
                        RecoverOutcome::Done
                    } else {
                        RecoverOutcome::Conflict
                    },
                );
            }
            match fs::remove_file(candidate) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            candidate_hash = None;
        }
        if disk.as_deref() == hash {
            // Publication completed before its SQL acknowledgement.
            if candidate_hash.is_some() {
                let _ = fs::remove_file(candidate);
            }
            return Ok(RecoverOutcome::Done);
        }
        if disk.as_deref() != expected {
            if candidate_hash.is_some() {
                let _ = fs::remove_file(candidate);
            }
            return Ok(RecoverOutcome::Conflict);
        }
        if let Some(target_hash) = hash {
            if candidate_hash.is_none() {
                let raw = files::read_stable(&self.object(target_hash)?)?;
                if files::digest(&raw) != target_hash {
                    return Err(fail("corrupt-content-object"));
                }
                files::write_atomic_new(
                    staging_dir,
                    candidate,
                    slot,
                    &raw,
                    Some(files::MAX_TEXT_BYTES),
                )?;
            }
            if disk.is_some() {
                if let Err(error) = atomic::replace_preserving(&target, candidate, retained) {
                    if error.kind() == io::ErrorKind::WouldBlock {
                        return Ok(RecoverOutcome::KeepPending);
                    }
                    if error.kind() == io::ErrorKind::NotFound
                        || error.kind() == io::ErrorKind::PermissionDenied
                        || files::is_unsafe_open_error(&error)
                    {
                        let _ = fs::remove_file(candidate);
                        return Ok(RecoverOutcome::Conflict);
                    }
                    return Err(error.into());
                }
                if candidate.exists() {
                    atomic::publish_new(candidate, retained)?;
                }
            } else if let Err(error) = atomic::publish_new(candidate, &target) {
                if error.kind() == io::ErrorKind::WouldBlock {
                    return Ok(RecoverOutcome::KeepPending);
                }
                let already_exists = error.kind() == io::ErrorKind::AlreadyExists
                    || (cfg!(windows) && matches!(error.raw_os_error(), Some(80 | 183)));
                if already_exists
                    || error.kind() == io::ErrorKind::NotFound
                    || error.kind() == io::ErrorKind::PermissionDenied
                    || files::is_unsafe_open_error(&error)
                {
                    let _ = fs::remove_file(candidate);
                    return Ok(RecoverOutcome::Conflict);
                }
                return Err(error.into());
            }
        } else if disk.is_some()
            && let Err(error) = atomic::publish_new(&target, retained)
        {
            if error.kind() == io::ErrorKind::WouldBlock {
                return Ok(RecoverOutcome::KeepPending);
            }
            if error.kind() == io::ErrorKind::NotFound
                || error.kind() == io::ErrorKind::PermissionDenied
                || files::is_unsafe_open_error(&error)
            {
                return Ok(RecoverOutcome::Conflict);
            }
            return Err(error.into());
        }
        // A writer racing the last hash check is retained in full. Never
        // exchange back: another edit may already exist at the target.
        let displaced = match files::read_stable(retained) {
            Ok(data) => Some(files::digest(&data)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error)
                if error.kind() == io::ErrorKind::WouldBlock
                    || error.kind() == io::ErrorKind::FileTooLarge
                    || files::is_unsafe_open_error(&error) =>
            {
                return Ok(RecoverOutcome::Conflict);
            }
            Err(error) => return Err(error.into()),
        };
        if displaced.as_deref() != expected {
            Ok(RecoverOutcome::Conflict)
        } else {
            Ok(RecoverOutcome::Done)
        }
    }

    fn prune_done_retained(&self) {
        let Ok(retained_dir) = files::open_cap_dir_path(&self.anchor, ".repeaty/retained") else {
            return;
        };
        let Ok(entries) = retained_dir.entries() else {
            return;
        };
        let mut pruned_retained = false;
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let Some(stem) = name.strip_suffix(".md") else {
                continue;
            };
            if stem.len() != 101 || stem.as_bytes()[36] != b'-' {
                continue;
            }
            let op = &stem[..36];
            let path_hash = &stem[37..];
            if Uuid::parse_str(op).is_err() || !files::is_sha256_hex(path_hash) {
                continue;
            }
            let Ok(mut stmt) = self
                .db
                .connection
                .prepare("SELECT path,expected,status FROM publications WHERE operation=?1")
            else {
                continue;
            };
            let Ok(rows) = stmt.query_map([op], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            }) else {
                continue;
            };
            let matched = rows
                .flatten()
                .find(|(p, _, _)| files::digest(p.as_bytes()) == path_hash);
            if let Some((_, Some(expected), status)) = matched
                && status == "done"
                && let Ok(file) = files::open_cap_file(&retained_dir, Path::new(&name))
                && let Ok((disk_hash, _)) = files::hash_stable_file(file, files::MAX_TEXT_BYTES)
                && disk_hash == expected
                && retained_dir.remove_file(&name).is_ok()
            {
                pruned_retained = true;
            }
        }
        if pruned_retained {
            let _ = files::sync_directory(&self.root.join(".repeaty/retained"));
        }
        if let Ok(staging_dir) = files::open_cap_dir_path(&self.anchor, ".repeaty/staging")
            && let Ok(entries) = staging_dir.entries()
        {
            let mut pruned_staging = false;
            for entry in entries.flatten() {
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if name.starts_with('.')
                    && name.ends_with(".tmp")
                    && let Ok(meta) = staging_dir.symlink_metadata(&name)
                    && meta.is_file()
                    && !files::is_cap_reparse_or_symlink(&meta)
                    && staging_dir.remove_file(&name).is_ok()
                {
                    pruned_staging = true;
                }
            }
            if pruned_staging {
                let _ = files::sync_directory(&self.root.join(".repeaty/staging"));
            }
        }
    }

    pub fn recover(&mut self) -> Result<()> {
        let rows = {
            let mut stmt = self.db.connection.prepare(
                "SELECT operation,path,hash,expected FROM publications WHERE status='pending'",
            )?;
            stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?
        };
        let staging_dir = self.root.join(".repeaty/staging");
        let retained_dir = self.root.join(".repeaty/retained");
        for (operation, path, hash, expected) in rows {
            if Uuid::parse_str(&operation).is_err() {
                return Err(Error::invalid());
            }
            // Stable intent-derived slots let recovery distinguish an unused candidate
            // from the actual displaced inode, even after a crash inside exchange.
            let slot = format!("{operation}-{}", files::digest(path.as_bytes()));
            let retained = retained_dir.join(format!("{slot}.md"));
            let candidate = staging_dir.join(&slot);
            let outcome = self.recover_publication(
                &path,
                hash.as_deref(),
                expected.as_deref(),
                &slot,
                &staging_dir,
                &candidate,
                &retained,
            )?;
            let status = match outcome {
                RecoverOutcome::Done => "done",
                RecoverOutcome::Conflict => "conflict",
                RecoverOutcome::KeepPending => continue,
            };
            if let Ok(target) = self.target(&path)
                && let Some(parent) = target.parent()
            {
                if status == "done" {
                    files::sync_directory(parent)?;
                } else {
                    let _ = files::sync_directory(parent);
                }
            }
            files::sync_directory(&staging_dir)?;
            files::sync_directory(&retained_dir)?;
            self.db.connection.execute(
                "UPDATE publications SET status=?1 WHERE operation=?2 AND path=?3",
                params![status, operation, path],
            )?;
            if status == "done" && retained.exists() {
                match files::read_stable(&retained) {
                    Ok(data) if Some(files::digest(&data)) == expected => {
                        let _ = fs::remove_file(&retained);
                        let _ = files::sync_directory(&retained_dir);
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    _ => {
                        // A racing old editor handle wrote to the displaced inode; keep retained.
                        self.db.connection.execute(
                            "UPDATE publications SET status='conflict' WHERE operation=?1 AND path=?2",
                            params![operation, path],
                        )?;
                    }
                }
            }
        }
        self.prune_done_retained();
        Ok(())
    }

    pub fn attention(&self) -> Result<Value> {
        let mut stmt = self.db.connection.prepare(
            "SELECT path,status FROM publications WHERE status IN ('pending','conflict') ORDER BY rowid DESC LIMIT 100",
        )?;
        Ok(Value::Array(
            stmt.query_map([], |r| {
                Ok(json!({"path":r.get::<_,String>(0)?,"status":r.get::<_,String>(1)?}))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?,
        ))
    }
}
