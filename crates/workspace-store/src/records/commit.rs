use super::{
    Commit, Database, MAX_MEDIA, Patch, STORES, media_limit, read_asset, revision, schema,
    store_limit, valid_id, validate,
};
use crate::{
    error::{Error, Result},
    files,
};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct PositionDelta {
    old_max: Option<i64>,
    inserts: i64,
    deletes: i64,
    vacated: HashSet<i64>,
    filled: HashSet<i64>,
    duplicate_pos: bool,
}

fn verify_position_contiguity(
    tx: &Transaction<'_>,
    touched_stores: &HashSet<&str>,
    position_deltas: &HashMap<&str, PositionDelta>,
) -> Result<()> {
    // Unchanged stores were validated when they were last written; verify position
    // contiguity incrementally via indexed O(log N) checks instead of full table scans.
    for store in STORES {
        if !touched_stores.contains(store) {
            continue;
        }
        let Some(delta) = position_deltas.get(store) else {
            continue;
        };
        if delta.inserts == 0
            && delta.deletes == 0
            && delta.vacated.is_empty()
            && delta.filled.is_empty()
        {
            continue;
        }
        if delta.duplicate_pos {
            return Err(Error::invalid());
        }
        let limit = store_limit(store);
        let old_count = delta.old_max.map(|m| m + 1).unwrap_or(0);
        let new_count = old_count + delta.inserts - delta.deletes;
        if new_count < 0 || new_count > limit {
            return Err(Error::invalid());
        }
        if new_count >= old_count {
            if delta
                .filled
                .iter()
                .any(|p| !delta.vacated.contains(p) && !(old_count..new_count).contains(p))
            {
                return Err(Error::invalid());
            }
        } else if delta
            .filled
            .iter()
            .any(|p| *p >= new_count || !delta.vacated.contains(p))
            || delta
                .vacated
                .iter()
                .any(|p| !delta.filled.contains(p) && !(new_count..old_count).contains(p))
        {
            return Err(Error::invalid());
        }
        let expected_max = if new_count == 0 {
            None
        } else {
            Some(new_count - 1)
        };
        let new_max: Option<i64> =
            tx.query_row(&format!("SELECT MAX(position) FROM {store}"), [], |r| {
                r.get(0)
            })?;
        if new_max != expected_max {
            return Err(Error::invalid());
        }
        let mut pos_stmt =
            tx.prepare(&format!("SELECT COUNT(*) FROM {store} WHERE position=?1"))?;
        for &pos in &delta.filled {
            let at_pos: i64 = pos_stmt.query_row([pos], |r| r.get(0))?;
            if at_pos != 1 {
                return Err(Error::invalid());
            }
        }
    }
    Ok(())
}

fn update_reader_version_gates(tx: &Transaction<'_>, commit: &Commit, current: i64) -> Result<()> {
    // This reader gate commits with the new records: a failed import cannot upgrade
    // the library, and an old application cannot strip unknown material metadata.
    if commit.patches.iter().any(|patch| {
        patch.value.as_ref().is_some_and(|value| {
            patch.store == "materialReceipts"
                || !value["document"].is_null()
                || !value["parentSourceId"].is_null()
                || !value["excerpt"]["locator"].is_null()
                || !value["origin"]["locator"].is_null()
                || !value["reading"]["locator"].is_null()
                || value["versions"].as_array().is_some_and(|versions| {
                    versions.iter().any(|version| {
                        !version["document"].is_null() || !version["reading"]["locator"].is_null()
                    })
                })
        })
    }) {
        schema::raise_user_version(tx, 11)?;
    }
    if commit.patches.iter().any(|patch| {
        patch.store == "materialFolders"
            || (patch.store == "materialReceipts"
                && patch
                    .value
                    .as_ref()
                    .is_some_and(|value| value["kind"] == "edit-content"))
            || (patch.store == "sources"
                && patch.value.as_ref().is_some_and(|value| {
                    ["folderId", "order", "properties", "annotations"]
                        .iter()
                        .any(|key| !value[*key].is_null())
                }))
    }) {
        schema::raise_user_version(tx, 13)?;
    }
    if commit.retired.is_some()
        || tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM retired_history WHERE revision=?1)",
            [current + 1],
            |row| row.get::<_, bool>(0),
        )?
        || commit.patches.iter().any(|patch| {
            patch.value.as_ref().is_some_and(|value| {
                crate::materials::needs_p4(value)
                    || patch.store == "media"
                        && value["size"].as_u64().unwrap_or(0) > MAX_MEDIA as u64
            })
        })
    {
        schema::raise_user_version(tx, 14)?;
    }
    if commit.patches.iter().any(|patch| {
        matches!(
            patch.store.as_str(),
            "sourceConnections" | "sourceCandidates"
        ) || patch
            .value
            .as_ref()
            .is_some_and(|v| !v["inbox"].is_null() || !v["binding"].is_null())
    }) {
        schema::raise_user_version(tx, 15)?;
    }
    if commit.patches.iter().any(crate::study::needs_p6) {
        schema::raise_user_version(tx, 16)?;
    }
    if commit.patches.iter().any(|patch| {
        matches!(
            patch.store.as_str(),
            "automationReceipts" | "materialCollections"
        )
    }) {
        schema::raise_user_version(tx, 17)?;
    }
    Ok(())
}

impl Database {
    pub fn commit(&mut self, commit: Commit) -> Result<i64> {
        self.commit_with(commit, |_| Ok(()))
    }

    pub(crate) fn commit_with(
        &mut self,
        commit: Commit,
        finish: impl FnOnce(&Transaction<'_>) -> Result<()>,
    ) -> Result<i64> {
        self.commit_callbacks(commit, |_| Ok(()), finish)
    }

    pub(crate) fn commit_callbacks(
        &mut self,
        commit: Commit,
        begin: impl FnOnce(&Transaction<'_>) -> Result<()>,
        finish: impl FnOnce(&Transaction<'_>) -> Result<()>,
    ) -> Result<i64> {
        self.commit_callbacks_with_options(commit, false, begin, finish)
    }

    pub(crate) fn commit_callbacks_with_options(
        &mut self,
        commit: Commit,
        skip_checkpoint: bool,
        begin: impl FnOnce(&Transaction<'_>) -> Result<()>,
        finish: impl FnOnce(&Transaction<'_>) -> Result<()>,
    ) -> Result<i64> {
        validate::validate_commit_patches(&commit, &self.validators)?;
        let tx = self.connection.transaction()?;
        let current = revision(&tx)?;
        if current != commit.expected_revision {
            return Err(Error::conflict());
        }
        if current > 0 && !skip_checkpoint {
            Self::checkpoint(
                &tx,
                commit.reason.as_deref().unwrap_or("定时快照"),
                commit.reason.is_some(),
            )?;
        }
        let retain: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM checkpoints)", [], |row| {
            row.get(0)
        })?;
        let mut position_deltas: HashMap<&str, PositionDelta> = HashMap::new();
        // Remember what each patched row looked like before, so validation can skip records
        // whose content did not change (reading-position saves are the common case).
        let mut changed: Vec<(&Patch, Option<Value>)> = Vec::new();
        begin(&tx)?;
        for patch in &commit.patches {
            let store = &patch.store;
            if !position_deltas.contains_key(store.as_str()) {
                // O(log N) lookup via `{store}_position` index before applying patches to `store`.
                let old_max: Option<i64> =
                    tx.query_row(&format!("SELECT MAX(position) FROM {store}"), [], |r| {
                        r.get(0)
                    })?;
                position_deltas.insert(
                    store.as_str(),
                    PositionDelta {
                        old_max,
                        ..PositionDelta::default()
                    },
                );
            }
            let delta = position_deltas.get_mut(store.as_str()).unwrap();
            if patch.position_only {
                let previous_pos: Option<i64> = tx
                    .query_row(
                        &format!("SELECT position FROM {store} WHERE id=?1"),
                        [&patch.id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(old_pos) = previous_pos else {
                    return Err(Error::conflict());
                };
                let new_pos = patch.position.ok_or_else(Error::invalid)?;
                if old_pos != new_pos {
                    if !delta.vacated.insert(old_pos) {
                        delta.duplicate_pos = true;
                    }
                    if !delta.filled.insert(new_pos) {
                        delta.duplicate_pos = true;
                    }
                }
                if retain {
                    tx.execute(
                        &format!(
                            "INSERT INTO history SELECT ?1,'{store}',id,position,data FROM {store} WHERE id=?2"
                        ),
                        params![current + 1, patch.id],
                    )?;
                }
                if tx.execute(
                    &format!("UPDATE {store} SET position=?1 WHERE id=?2"),
                    params![patch.position, patch.id],
                )? != 1
                {
                    return Err(Error::conflict());
                }
                changed.push((patch, None));
                continue;
            }
            let previous: Option<(i64, String)> = tx
                .query_row(
                    &format!("SELECT position,data FROM {store} WHERE id=?1"),
                    [&patch.id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let previous_pos = previous.as_ref().map(|p| p.0);
            let previous_value = previous
                .as_ref()
                .map(|(_, data)| serde_json::from_str::<Value>(data))
                .transpose()?;
            if retain {
                tx.execute(
                    "INSERT INTO history VALUES(?1,?2,?3,?4,?5)",
                    params![
                        current + 1,
                        store,
                        patch.id,
                        previous_pos,
                        previous.as_ref().map(|p| &p.1)
                    ],
                )?;
            }
            match (previous_pos, patch.position) {
                (None, Some(new_pos)) => {
                    delta.inserts += 1;
                    if !delta.filled.insert(new_pos) {
                        delta.duplicate_pos = true;
                    }
                }
                (Some(old_pos), None) => {
                    delta.deletes += 1;
                    if !delta.vacated.insert(old_pos) {
                        delta.duplicate_pos = true;
                    }
                }
                (Some(old_pos), Some(new_pos)) if old_pos != new_pos => {
                    if !delta.vacated.insert(old_pos) {
                        delta.duplicate_pos = true;
                    }
                    if !delta.filled.insert(new_pos) {
                        delta.duplicate_pos = true;
                    }
                }
                _ => {}
            }
            let touched = match (&patch.value, &previous_value) {
                (Some(value), Some(before)) => before != value || previous_pos != patch.position,
                _ => true,
            };
            if let Some(value) = &patch.value {
                tx.execute(
                    &format!(
                        "INSERT INTO {store}(id,position,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET position=excluded.position,data=excluded.data"
                    ),
                    params![patch.id, patch.position, value.to_string()],
                )?;
            } else {
                tx.execute(&format!("DELETE FROM {store} WHERE id=?1"), [&patch.id])?;
            }
            if touched {
                changed.push((patch, previous_value));
            }
        }
        let touched_stores: HashSet<&str> = changed
            .iter()
            .map(|(patch, _)| patch.store.as_str())
            .collect();
        verify_position_contiguity(&tx, &touched_stores, &position_deltas)?;
        if touched_stores.contains("materialFolders") {
            Self::validate_folder_graph(&tx)?;
        }
        if changed.iter().any(|(patch, previous)| {
            patch.store == "sources"
                && patch.value.as_ref().is_none_or(|value| {
                    previous.as_ref().is_none_or(|old| {
                        ["studySequence", "parentSourceId"]
                            .iter()
                            .any(|key| old[*key] != value[*key])
                            || old["document"]["container"] != value["document"]["container"]
                    })
                })
        }) {
            crate::materials::sequences(&tx)?;
        }
        if let Some(retired) = &commit.retired {
            crate::retirement::portable_validate(&tx, retired, &self.validators)?;
            crate::retirement::replace(&tx, retired)?;
        }
        for (patch, previous) in &changed {
            if !patch.position_only {
                Self::validate_patch(&tx, patch, previous.as_ref(), commit.retired.is_some())?;
            }
        }
        if ["decks", "studySettings", "fsrsModels"]
            .iter()
            .any(|store| touched_stores.contains(store))
        {
            crate::study::validate_model_selections(&tx)?;
        }
        finish(&tx)?;
        if let Some(history) = &commit.operation_history {
            validate::validate_operation_history(history)?;
            tx.execute(
                "INSERT INTO operation_history VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                [history.to_string()],
            )?;
            schema::raise_user_version(&tx, 12)?;
        }
        update_reader_version_gates(&tx, &commit, current)?;
        tx.execute("UPDATE workspace SET revision=?1 WHERE id=1", [current + 1])?;
        crate::sync::flush(&tx, self.sync_device.as_deref())?;
        tx.commit()?;
        Ok(current + 1)
    }

    pub fn put_media(&mut self, id: &str, mime: &str, bytes: &[u8]) -> Result<()> {
        let Some(extension) = files::extension_for_mime(mime) else {
            return Err(Error::invalid());
        };
        if !valid_id(id) || bytes.is_empty() || bytes.len() > media_limit(mime) {
            return Err(Error::invalid());
        }
        if mime.starts_with("text/")
            && ((mime != "text/html" && bytes.len() > 1024 * 1024)
                || std::str::from_utf8(bytes).is_err())
        {
            return Err(Error::invalid());
        }
        let existing: Option<(String, Vec<u8>)> = self
            .connection
            .query_row(
                "SELECT mime,asset_bytes(path) FROM assets WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((prior_mime, prior_bytes)) = existing {
            return if prior_mime == mime && prior_bytes == bytes {
                Ok(())
            } else {
                Err(Error::conflict())
            };
        }
        let hash = files::digest(bytes);
        let path = format!("{hash}.{extension}");
        match read_asset(&self.assets, &path) {
            Ok(existing) => {
                if existing != bytes {
                    return Err(Error::invalid());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                files::write_atomic_new(
                    &self.staging_dir,
                    &self.assets_dir.join(&path),
                    "media",
                    bytes,
                    Some(media_limit(mime) as u64),
                )
                .map_err(|error| {
                    if error.kind() == std::io::ErrorKind::InvalidData {
                        Error::invalid()
                    } else {
                        error.into()
                    }
                })?;
            }
            Err(error) => return Err(error.into()),
        }
        self.connection.execute(
            "INSERT INTO assets VALUES(?1,?2,?3,?4,unixepoch())",
            params![id, mime, path, bytes.len() as i64],
        )?;
        Ok(())
    }

    pub fn media(&self, id: &str) -> Result<(String, Vec<u8>)> {
        self.connection
            .query_row(
                "SELECT mime,asset_bytes(path) FROM assets WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(Error::missing)
    }
}
