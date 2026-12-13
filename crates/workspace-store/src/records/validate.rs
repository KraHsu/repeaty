use super::{Commit, Database, Patch, STORES, media_limit, store_limit, valid_id};
use crate::{
    db_util,
    error::{Error, Result},
};
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(super) fn load_validators() -> Result<HashMap<String, jsonschema::Validator>> {
    let schemas: HashMap<String, Value> =
        serde_json::from_str(include_str!("../../schema/entities.json"))?;
    schemas
        .into_iter()
        .map(|(name, schema)| {
            Ok((
                name,
                jsonschema::validator_for(&schema).map_err(|_| Error::internal())?,
            ))
        })
        .collect()
}

pub(super) fn validate_commit_patches(
    commit: &Commit,
    validators: &HashMap<String, jsonschema::Validator>,
) -> Result<()> {
    if commit.expected_revision < 0
        || commit.patches.len() > 1_000_000
        || commit.reason.as_ref().is_some_and(|s| s.len() > 160)
    {
        return Err(Error::invalid());
    }
    let mut seen = HashSet::new();
    for patch in &commit.patches {
        if !valid_id(&patch.id)
            || !STORES.contains(&patch.store.as_str())
            || !seen.insert((&patch.store, &patch.id))
        {
            return Err(Error::invalid());
        }
        let max_position = store_limit(&patch.store) - 1;
        if patch.position_only {
            if patch.value.is_some()
                || patch
                    .position
                    .is_none_or(|position| !(0..=max_position).contains(&position))
            {
                return Err(Error::invalid());
            }
            continue;
        }
        if let Some(value) = &patch.value {
            if value["id"] != patch.id
                || patch
                    .position
                    .is_none_or(|position| !(0..=max_position).contains(&position))
                || !validators[&patch.store].is_valid(value)
            {
                return Err(Error::invalid());
            }
            if patch.store == "notes" {
                crate::materials::plugin(&value["plugin"])?;
                if value["type"] == "plugin" {
                    if !value["plugin"].is_object()
                        || value["plugin"]["data"].to_string().len() > 800_000
                    {
                        return Err(Error::invalid());
                    }
                } else if !value["plugin"].is_null() {
                    return Err(Error::invalid());
                }
            }
            if patch.store == "practices"
                && value["question"]["plugin"]["data"].to_string().len() > 800_000
            {
                return Err(Error::invalid());
            }
            if patch.store == "practices" {
                crate::materials::plugin(&value["question"]["plugin"])?;
            }
            if patch.store == "attempts" {
                let status = value["status"].as_str().unwrap_or("");
                let numbered = value["submissionId"].is_string();
                let evaluated = value["result"].is_object();
                if ((status == "pending" || status == "completed") && !numbered)
                    || ((status == "completed") != evaluated)
                {
                    return Err(Error::invalid());
                }
            }
        } else if patch.position.is_some() {
            return Err(Error::invalid());
        }
    }
    Ok(())
}

pub(super) fn validate_operation_history(history: &Value) -> Result<()> {
    if history["schemaVersion"] != 1
        || ["undo", "redo"].iter().any(|key| {
            history[*key].as_array().is_none_or(|stack| {
                stack.len() > 20
                    || stack.iter().any(|operation| {
                        operation["changes"].as_array().is_some_and(|changes| {
                            changes.iter().any(|change| {
                                matches!(
                                    change["store"].as_str(),
                                    Some("automationReceipts" | "materialReceipts")
                                )
                            })
                        })
                    })
            })
        })
        || history["mediaIds"].as_array().is_none_or(|ids| {
            ids.len() > 100_000
                || ids
                    .iter()
                    .any(|id| id.as_str().is_none_or(|id| !valid_id(id)))
        })
        || serde_json::to_vec(history)?.len() > 64 * 1024 * 1024
    {
        return Err(Error::invalid());
    }
    Ok(())
}

impl Database {
    /// Validate only what this patch changed: the row itself plus the JSON references that
    /// foreign keys cannot express. Unchanged rows were already validated when they were
    /// written; rescanning all of them made every save scale with the whole library, and a
    /// reading-position save happens every few hundred milliseconds while scrolling.
    pub(super) fn validate_patch(
        tx: &Transaction<'_>,
        patch: &Patch,
        previous: Option<&Value>,
        portable_replacement: bool,
    ) -> Result<()> {
        match patch.store.as_str() {
            "sources" => {
                Self::validate_source(tx, patch, previous, portable_replacement)?;
                Self::validate_source_binding(tx, patch, previous)?;
                if let Some(value) = &patch.value {
                    if previous.is_none_or(|old| {
                        old["folderId"] != value["folderId"]
                            || old["parentSourceId"] != value["parentSourceId"]
                    }) && let Some(id) = value["folderId"].as_str()
                        && (!value["parentSourceId"].is_null()
                            || !Self::exists(
                                tx,
                                "SELECT EXISTS(SELECT 1 FROM materialFolders WHERE id=?1)",
                                id,
                            )?)
                    {
                        return Err(Error::invalid());
                    }
                    if previous.is_none_or(|old| {
                        old["annotations"] != value["annotations"]
                            || old["versions"] != value["versions"]
                            || old["mediaId"] != value["mediaId"]
                    }) {
                        let mut ids = HashSet::new();
                        for annotation in value["annotations"].as_array().into_iter().flatten() {
                            if !ids.insert(annotation["id"].as_str().unwrap_or("")) {
                                return Err(Error::invalid());
                            }
                            let snapshot = Self::source_snapshot(value, annotation)?;
                            let text = Self::source_body(tx, &snapshot)?;
                            let start = annotation["start"].as_u64().unwrap_or(u64::MAX) as usize;
                            let end = annotation["end"].as_u64().unwrap_or(0) as usize;
                            let quote: Vec<u16> = annotation["quote"]
                                .as_str()
                                .unwrap_or("")
                                .encode_utf16()
                                .collect();
                            if end <= start || text.get(start..end) != Some(quote.as_slice()) {
                                return Err(Error::invalid());
                            }
                            let mut reference = annotation.clone();
                            reference["sourceId"] = json!(patch.id);
                            crate::materials::reference(&snapshot, &reference, &text)?;
                        }
                    }
                }
                Self::validate_inline_media(tx, patch, previous)
            }
            "materialFolders" => Self::validate_folder(tx, patch),
            "materialCollections" => {
                if let Some(value) = &patch.value {
                    let mut members = HashSet::new();
                    // These are ordered soft references: deleting a source must not erase
                    // its collection membership, which can become available after restore.
                    for id in value["sourceIds"].as_array().into_iter().flatten() {
                        if !members.insert(id.as_str().unwrap_or("")) {
                            return Err(Error::invalid());
                        }
                    }
                }
                Ok(())
            }
            "sourceConnections" => Self::validate_source_connection(tx, patch),
            "sourceCandidates" => Self::validate_source_candidate(tx, patch, previous),
            "notes" => {
                Self::validate_note(tx, patch, previous)?;
                Self::validate_inline_media(tx, patch, previous)
            }
            "media" => Self::validate_media(tx, patch),
            "reviews" | "practices" | "attempts" => Self::validate_history(tx, patch),
            "studySettings" | "studyActivity" => crate::study::validate(patch),
            "materialReceipts" => {
                if let Some(value) = &patch.value {
                    let duplicate: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM materialReceipts WHERE id<>?1 AND json_extract(data,'$.pluginId')=?2 AND json_extract(data,'$.kind')=?3 AND json_extract(data,'$.operationId')=?4)", params![patch.id, value["pluginId"].as_str().unwrap_or(""), value["kind"].as_str().unwrap_or(""), value["operationId"].as_str().unwrap_or("")], |row| row.get(0))?;
                    if duplicate {
                        return Err(Error::invalid());
                    }
                }
                if previous
                    .zip(patch.value.as_ref())
                    .is_some_and(|(before, next)| before != next)
                {
                    return Err(Error::invalid());
                }
                Ok(())
            }
            "automationReceipts" => {
                if let Some(value) = &patch.value {
                    let duplicate: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM automationReceipts WHERE id<>?1 AND json_extract(data,'$.actorId')=?2 AND json_extract(data,'$.requestId')=?3)", params![patch.id, value["actorId"].as_str().unwrap_or(""), value["requestId"].as_str().unwrap_or("")], |row| row.get(0))?;
                    if duplicate {
                        return Err(Error::invalid());
                    }
                }
                if previous
                    .zip(patch.value.as_ref())
                    .is_some_and(|(before, next)| before != next)
                {
                    return Err(Error::invalid());
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn exists(tx: &Transaction<'_>, sql: &str, id: &str) -> Result<bool> {
        Ok(tx.query_row(sql, [id], |row| row.get(0))?)
    }

    fn validate_source_connection(tx: &Transaction<'_>, patch: &Patch) -> Result<()> {
        if let Some(value) = &patch.value {
            // Zod refinements are not present in JSON Schema exports.
            if value["settings"].to_string().len() > 16 * 1024 {
                return Err(Error::invalid());
            }
        } else if Self::exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM sources WHERE json_extract(data,'$.binding.connectionId')=?1) OR EXISTS(SELECT 1 FROM sourceCandidates WHERE json_extract(data,'$.connectionId')=?1)",
            &patch.id,
        )? {
            return Err(Error::invalid());
        }
        Ok(())
    }

    fn validate_source_binding(
        tx: &Transaction<'_>,
        patch: &Patch,
        previous: Option<&Value>,
    ) -> Result<()> {
        let Some(value) = &patch.value else {
            return Ok(());
        };
        if previous.is_some_and(|before| {
            ["binding", "mediaId", "versions"]
                .iter()
                .all(|key| before[*key] == value[*key])
        }) {
            return Ok(());
        }
        if let Some(binding) = value.get("binding") {
            let connection = binding["connectionId"]
                .as_str()
                .ok_or_else(Error::invalid)?;
            if !Self::exists(tx, "SELECT EXISTS(SELECT 1 FROM sourceConnections WHERE id=?1)", connection)?
                || tx.query_row("SELECT EXISTS(SELECT 1 FROM sources WHERE id<>?1 AND json_extract(data,'$.binding.connectionId')=?2 AND json_extract(data,'$.binding.key')=?3)", params![patch.id, connection, binding["key"].as_str().unwrap_or("")], |r|r.get::<_,bool>(0))?
            {
                return Err(Error::invalid());
            }
            Self::source_snapshot(value, &json!({"mediaId":binding["acceptedMediaId"]}))?;
        }
        // Only candidates pointing to the changed material need a baseline recheck.
        if previous.is_none_or(|before| {
            before["mediaId"] != value["mediaId"] || before["versions"] != value["versions"]
        }) {
            let mut statement = tx.prepare("SELECT json_extract(data,'$.baseMediaId') FROM sourceCandidates WHERE json_extract(data,'$.sourceId')=?1 AND json_extract(data,'$.baseMediaId') IS NOT NULL")?;
            for row in statement.query_map([&patch.id], |row| row.get::<_, String>(0))? {
                Self::source_snapshot(value, &json!({"mediaId":row?}))?;
            }
        }
        Ok(())
    }

    fn validate_source_candidate(
        tx: &Transaction<'_>,
        patch: &Patch,
        previous: Option<&Value>,
    ) -> Result<()> {
        let Some(value) = &patch.value else {
            return Ok(());
        };
        let connection = value["connectionId"].as_str().ok_or_else(Error::invalid)?;
        if !Self::exists(tx, "SELECT EXISTS(SELECT 1 FROM sourceConnections WHERE id=?1)", connection)?
            || tx.query_row("SELECT EXISTS(SELECT 1 FROM sourceCandidates WHERE id<>?1 AND json_extract(data,'$.connectionId')=?2 AND json_extract(data,'$.key')=?3)", params![patch.id, connection, value["key"].as_str().unwrap_or("")], |r|r.get::<_,bool>(0))?
        {
            return Err(Error::invalid());
        }
        let mut paths = HashSet::new();
        for resource in value["resources"].as_array().into_iter().flatten() {
            let path = resource["path"].as_str().ok_or_else(Error::invalid)?;
            if !crate::materials::material_path(path)
                || !paths.insert(path)
                || !Self::exists(
                    tx,
                    "SELECT EXISTS(SELECT 1 FROM media WHERE id=?1)",
                    resource["mediaId"].as_str().unwrap_or(""),
                )?
            {
                return Err(Error::invalid());
            }
        }
        if value["path"]
            .as_str()
            .is_some_and(|path| !crate::materials::material_path(path))
        {
            return Err(Error::invalid());
        }
        if let (Some(source_id), Some(base)) =
            (value["sourceId"].as_str(), value["baseMediaId"].as_str())
        {
            let source: Option<String> = tx
                .query_row("SELECT data FROM sources WHERE id=?1", [source_id], |row| {
                    row.get(0)
                })
                .optional()?;
            // A removed material may leave a candidate for explicit re-association.
            if let Some(source) = source {
                Self::source_snapshot(&serde_json::from_str(&source)?, &json!({"mediaId":base}))?;
            }
        }
        if value["kind"] == "missing" {
            return if value["sourceId"].as_str().is_some() && value["mediaId"].is_null() {
                Ok(())
            } else {
                Err(Error::invalid())
            };
        }
        let Some(media) = value["mediaId"].as_str() else {
            return Err(Error::invalid());
        };
        if value["characters"]
            .as_u64()
            .is_none_or(|count| count == 0 || count > 250_000)
        {
            return Err(Error::invalid());
        }
        if !Self::exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM media WHERE id=?1 AND json_extract(data,'$.type') IN ('text/plain','text/markdown'))",
            media,
        )? {
            return Err(Error::invalid());
        }
        if previous.is_none_or(|before| {
            before["mediaId"] != value["mediaId"] || before["characters"] != value["characters"]
        }) {
            Self::source_body(tx, value)?;
        }
        Ok(())
    }

    pub(super) fn validate_folder_graph(tx: &Transaction<'_>) -> Result<()> {
        let mut query =
            tx.prepare("SELECT id,json_extract(data,'$.parentId') FROM materialFolders")?;
        let folders = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })?
            .collect::<std::result::Result<HashMap<_, _>, _>>()?;
        for id in folders.keys() {
            let mut seen = HashSet::new();
            let mut current = Some(id);
            while let Some(id) = current {
                if seen.len() >= 32 || !seen.insert(id) {
                    return Err(Error::invalid());
                }
                current = folders.get(id).ok_or_else(Error::invalid)?.as_ref();
            }
        }
        Ok(())
    }

    fn validate_folder(tx: &Transaction<'_>, patch: &Patch) -> Result<()> {
        if patch.value.is_none()
            && Self::exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM materialFolders WHERE json_extract(data,'$.parentId')=?1) OR EXISTS(SELECT 1 FROM sources WHERE json_extract(data,'$.folderId')=?1)",
                &patch.id,
            )?
        {
            return Err(Error::invalid());
        }
        Ok(())
    }

    fn validate_inline_media(
        tx: &Transaction<'_>,
        patch: &Patch,
        previous: Option<&Value>,
    ) -> Result<()> {
        let Some(value) = &patch.value else {
            return Ok(());
        };
        if previous.is_some_and(|before| {
            before["inlineMedia"] == value["inlineMedia"] && before["versions"] == value["versions"]
        }) {
            return Ok(());
        }
        for snapshot in
            std::iter::once(value).chain(value["versions"].as_array().into_iter().flatten())
        {
            for reference in snapshot["inlineMedia"].as_array().into_iter().flatten() {
                let valid: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM assets a JOIN media m ON m.id=a.id WHERE a.id=?1 AND substr(a.path,1,64)=?2 AND (a.mime LIKE 'image/%' OR a.mime LIKE 'audio/%'))", params![reference["mediaId"].as_str().unwrap_or(""), reference["hash"].as_str().unwrap_or("")], |row| row.get(0))?;
                if !valid {
                    return Err(Error::invalid());
                }
            }
        }
        Ok(())
    }

    fn validate_media(tx: &Transaction<'_>, patch: &Patch) -> Result<()> {
        let Some(value) = patch.value.as_ref() else {
            // Deleting an asset that a note still attaches would leave a dangling reference.
            let referenced: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM notes n, json_each(json_extract(n.data,'$.frontMedia')) m WHERE m.value=?1) OR EXISTS(SELECT 1 FROM notes n, json_each(json_extract(n.data,'$.backMedia')) m WHERE m.value=?1) OR EXISTS(SELECT 1 FROM sources s, json_each(json_extract(s.data,'$.versions')) v WHERE json_extract(v.value,'$.mediaId')=?1) OR EXISTS(SELECT 1 FROM (SELECT data FROM notes UNION ALL SELECT data FROM sources) r,json_each(json_extract(r.data,'$.inlineMedia')) m WHERE json_extract(m.value,'$.mediaId')=?1) OR EXISTS(SELECT 1 FROM sources s,json_each(json_extract(s.data,'$.versions')) v,json_each(json_extract(v.value,'$.inlineMedia')) m WHERE json_extract(m.value,'$.mediaId')=?1) OR EXISTS(SELECT 1 FROM sources WHERE json_extract(data,'$.document.originalMediaId')=?1) OR EXISTS(SELECT 1 FROM sources s,json_each(json_extract(s.data,'$.versions')) v WHERE json_extract(v.value,'$.document.originalMediaId')=?1)",
                [&patch.id],
                |row| row.get(0),
            )?;
            let resources: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM sources s,json_each(json_extract(s.data,'$.document.resources')) r WHERE json_extract(r.value,'$.mediaId')=?1) OR EXISTS(SELECT 1 FROM sources s,json_each(json_extract(s.data,'$.versions')) v,json_each(json_extract(v.value,'$.document.resources')) r WHERE json_extract(r.value,'$.mediaId')=?1)", [&patch.id], |row| row.get(0))?;
            let candidates = Self::exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM sourceCandidates WHERE json_extract(data,'$.mediaId')=?1) OR EXISTS(SELECT 1 FROM sourceCandidates c,json_each(json_extract(c.data,'$.resources')) r WHERE json_extract(r.value,'$.mediaId')=?1)",
                &patch.id,
            )?;
            return if referenced || resources || candidates {
                Err(Error::invalid())
            } else {
                Ok(())
            };
        };
        let stored: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets a WHERE a.id=?1 AND a.mime=json_extract(?2,'$.type') AND a.size=json_extract(?2,'$.size'))",
            params![patch.id, value.to_string()],
            |row| row.get(0),
        )?;
        if stored
            && value["size"].as_u64().unwrap_or(u64::MAX)
                <= media_limit(value["type"].as_str().unwrap_or("")) as u64
        {
            Ok(())
        } else {
            Err(Error::invalid())
        }
    }

    fn validate_history(tx: &Transaction<'_>, patch: &Patch) -> Result<()> {
        let invalid = Error::invalid();
        match patch.store.as_str() {
            "reviews" => {
                let Some(value) = patch.value.as_ref() else {
                    return if Self::exists(
                        tx,
                        "SELECT EXISTS(SELECT 1 FROM practices WHERE json_extract(data,'$.reviewId')=?1)",
                        &patch.id,
                    )? {
                        Err(invalid)
                    } else {
                        Ok(())
                    };
                };
                if let Some(practice) = value["practiceId"].as_str() {
                    let card: Option<String> = tx
                        .query_row(
                            "SELECT card_id FROM practices WHERE id=?1",
                            [practice],
                            |row| row.get(0),
                        )
                        .optional()?;
                    if card.as_deref() != value["cardId"].as_str() {
                        return Err(invalid);
                    }
                }
                Ok(())
            }
            "practices" => {
                let Some(value) = patch.value.as_ref() else {
                    return if Self::exists(
                        tx,
                        "SELECT EXISTS(SELECT 1 FROM reviews WHERE json_extract(data,'$.practiceId')=?1)",
                        &patch.id,
                    )? {
                        Err(invalid)
                    } else {
                        Ok(())
                    };
                };
                let Some(review_id) = value["reviewId"].as_str() else {
                    return Ok(());
                };
                let row: Option<String> = tx
                    .query_row("SELECT data FROM reviews WHERE id=?1", [review_id], |row| {
                        row.get(0)
                    })
                    .optional()?;
                let Some(row) = row else { return Err(invalid) };
                let review: Value = serde_json::from_str(&row)?;
                if review["cardId"] != value["cardId"]
                    || review["practiceId"] != value["id"]
                    || review["rating"] != value["rating"]
                {
                    return Err(invalid);
                }
                Ok(())
            }
            _ => {
                let Some(value) = patch.value.as_ref() else {
                    return Ok(());
                };
                if let Some(practice) = value["practiceId"].as_str()
                    && !Self::exists(
                        tx,
                        "SELECT EXISTS(SELECT 1 FROM practices WHERE id=?1)",
                        practice,
                    )?
                {
                    return Err(invalid);
                }
                Ok(())
            }
        }
    }

    fn source_snapshot(source: &Value, reference: &Value) -> Result<Value> {
        let versions = source["versions"].as_array();
        let id = reference["mediaId"]
            .as_str()
            .or_else(|| {
                versions
                    .and_then(|v| v.first())
                    .and_then(|v| v["mediaId"].as_str())
            })
            .or_else(|| source["mediaId"].as_str());
        if id == source["mediaId"].as_str() {
            return Ok(source.clone());
        }
        versions
            .and_then(|v| v.iter().find(|v| v["mediaId"].as_str() == id))
            .cloned()
            .ok_or_else(Error::invalid)
    }

    fn source_body(tx: &Transaction<'_>, source: &Value) -> Result<Vec<u16>> {
        let body: Vec<u8> = tx
            .query_row(
                "SELECT asset_bytes(path) FROM assets WHERE id=?1",
                [source["mediaId"].as_str().unwrap_or("")],
                |row| row.get(0),
            )
            .map_err(|_| Error::invalid())?;
        let text = std::str::from_utf8(&body).map_err(|_| Error::invalid())?;
        if text.trim().is_empty()
            || text.contains('\r')
            || text.encode_utf16().count() as u64 != source["characters"].as_u64().unwrap_or(0)
        {
            return Err(Error::invalid());
        }
        Ok(text.encode_utf16().collect())
    }

    fn validate_source(
        tx: &Transaction<'_>,
        patch: &Patch,
        previous: Option<&Value>,
        portable_replacement: bool,
    ) -> Result<()> {
        let Some(value) = patch.value.as_ref() else {
            let referenced: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM sources WHERE json_extract(data,'$.origin.sourceId')=?1 OR json_extract(data,'$.parentSourceId')=?1) OR EXISTS(SELECT 1 FROM notes WHERE json_extract(data,'$.excerpt.sourceId')=?1)",
                [&patch.id],
                |row| row.get(0),
            )?;
            let retired = Self::retired_source_refs(tx, &patch.id)?;
            return if referenced || !retired.is_empty() {
                Err(Error::invalid())
            } else {
                Ok(())
            };
        };
        let versions = value["versions"].as_array().cloned().unwrap_or_default();
        if previous.is_none_or(|before| {
            before["parentSourceId"] != value["parentSourceId"]
                || before["origin"] != value["origin"]
        }) {
            crate::materials::hierarchy(tx, value)?;
        }
        let mut seen = HashSet::new();
        for snapshot in std::iter::once(value).chain(versions.iter()) {
            crate::materials::reading(snapshot, &patch.id)?;
            if !seen.insert(snapshot["mediaId"].as_str().unwrap_or("")) {
                return Err(Error::invalid());
            }
            if let Some(reading) = snapshot.get("reading").filter(|v| !v.is_null()) {
                let preview = reading["view"].as_str() == Some("preview");
                if reading["offset"].as_u64().unwrap_or(0)
                    > snapshot["characters"].as_u64().unwrap_or(0)
                    || (preview && snapshot["format"].as_str() != Some("markdown"))
                    || (!preview && reading["fraction"].as_f64().unwrap_or(0.0) != 0.0)
                {
                    return Err(Error::invalid());
                }
            }
        }
        // Queue/position-only saves never read source bodies or scan the workspace.
        let content_changed = previous.is_none_or(|before| {
            [
                "mediaId",
                "characters",
                "format",
                "kind",
                "origin",
                "versions",
                "derived",
                "inlineMedia",
                "document",
            ]
            .iter()
            .any(|key| before[key] != value[key])
        });
        if !content_changed {
            return Ok(());
        }
        if let Some(before) = previous {
            // A snapshot identity includes its attachment bindings. Reusing the text
            // media ID with different attachments would silently alter old quotations.
            for snapshot in std::iter::once(value).chain(versions.iter()) {
                if let Ok(old) =
                    Self::source_snapshot(before, &json!({"mediaId":snapshot["mediaId"]}))
                {
                    for key in ["format", "characters", "inlineMedia", "derived", "document"] {
                        let same = if key == "inlineMedia" {
                            old[key].as_array().cloned().unwrap_or_default()
                                == snapshot[key].as_array().cloned().unwrap_or_default()
                        } else {
                            old[key] == snapshot[key]
                        };
                        if !same {
                            return Err(Error::invalid());
                        }
                    }
                }
            }
        }
        let parent = if let Some(origin) = value.get("origin").filter(|v| !v.is_null()) {
            if origin["sourceId"].as_str() == Some(patch.id.as_str())
                || value["kind"].as_str() != Some("excerpt")
            {
                return Err(Error::invalid());
            }
            let row: String = tx
                .query_row(
                    "SELECT data FROM sources WHERE id=?1",
                    [origin["sourceId"].as_str().unwrap_or("")],
                    |row| row.get(0),
                )
                .map_err(|_| Error::invalid())?;
            Some(Self::source_snapshot(&serde_json::from_str(&row)?, origin)?)
        } else {
            None
        };
        for snapshot in std::iter::once(value).chain(versions.iter()) {
            crate::materials::document(tx, snapshot)?;
            let mime = if snapshot["format"].as_str() == Some("markdown") {
                "text/markdown"
            } else {
                "text/plain"
            };
            let media_ok: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM media WHERE id=?1 AND json_extract(data,'$.type')=?2 AND json_extract(data,'$.size')<=1048576)", params![snapshot["mediaId"].as_str().unwrap_or(""), mime], |row| row.get(0))?;
            if !media_ok {
                return Err(Error::invalid());
            }
            let body = Self::source_body(tx, snapshot)?;
            if let Some(parent) = &parent {
                let origin = &value["origin"];
                let start = origin["start"].as_u64().unwrap_or(0) as usize;
                let end = origin["end"].as_u64().unwrap_or(0) as usize;
                let derived = snapshot["derived"].as_bool() == Some(true);
                let original = Self::source_body(tx, parent)?;
                crate::materials::reference(parent, origin, &original)?;
                if end <= start
                    || end - start > 10_000
                    || end > original.len()
                    || (!derived
                        && (snapshot["format"] != parent["format"]
                            || original.get(start..end) != Some(body.as_slice())))
                {
                    return Err(Error::invalid());
                }
            }
        }
        // Every existing quote must still resolve, including a reference without an explicit version.
        let mut statement = tx.prepare("SELECT data, 'source' FROM sources WHERE json_extract(data,'$.origin.sourceId')=?1 UNION ALL SELECT data, 'note' FROM notes WHERE json_extract(data,'$.excerpt.sourceId')=?1")?;
        let mut references = statement
            .query_map([&patch.id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        references.extend(
            Self::retired_source_refs(tx, &patch.id)?
                .into_iter()
                .map(|data| (data, "note".into())),
        );
        for (data, kind) in references {
            let child: Value = serde_json::from_str(&data)?;
            let reference = &child[if kind == "source" {
                "origin"
            } else {
                "excerpt"
            }];
            let parent = Self::source_snapshot(value, reference)?;
            // Legacy references without mediaId mean the original first snapshot.
            // Keeping the quote text is not enough: deleting/reordering versions
            // must not silently bind active or retired records to a different one.
            // Explicit portable replacement validates the supplied whole collection
            // and may legitimately rekey every media identity during restoration.
            if !portable_replacement
                && reference["mediaId"].as_str().is_none()
                && let Some(before) = previous
                && Self::source_snapshot(before, reference)?["mediaId"] != parent["mediaId"]
            {
                return Err(Error::invalid());
            }
            let text = Self::source_body(tx, &parent)?;
            crate::materials::reference(&parent, reference, &text)?;
            let start = reference["start"].as_u64().unwrap_or(0) as usize;
            let end = reference["end"].as_u64().unwrap_or(0) as usize;
            if kind == "note" {
                let quote: Vec<u16> = reference["quote"]
                    .as_str()
                    .unwrap_or("")
                    .encode_utf16()
                    .collect();
                if text.get(start..end) != Some(quote.as_slice()) {
                    return Err(Error::invalid());
                }
                for locator in child["plugin"]["variantLocators"]
                    .as_object()
                    .into_iter()
                    .flat_map(|map| map.values())
                {
                    let mut variant_reference = reference.clone();
                    variant_reference["locator"] = locator.clone();
                    crate::materials::reference(&parent, &variant_reference, &text)?;
                }
            } else {
                for snapshot in std::iter::once(&child)
                    .chain(child["versions"].as_array().into_iter().flatten())
                {
                    if snapshot["derived"].as_bool() != Some(true)
                        && text.get(start..end) != Some(Self::source_body(tx, snapshot)?.as_slice())
                    {
                        return Err(Error::invalid());
                    }
                }
            }
        }
        Ok(())
    }

    fn retired_source_refs(tx: &Transaction<'_>, id: &str) -> Result<Vec<String>> {
        if !db_util::table_exists(tx, "retired_notes")? {
            return Ok(vec![]);
        }
        let mut statement = tx.prepare(
            "SELECT data FROM retired_notes WHERE json_extract(data,'$.excerpt.sourceId')=?1",
        )?;
        Ok(statement
            .query_map([id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn validate_note(tx: &Transaction<'_>, patch: &Patch, previous: Option<&Value>) -> Result<()> {
        let Some(value) = patch.value.as_ref() else {
            return Ok(());
        };
        if previous.is_none_or(|before| {
            before["plugin"]["variantLocators"] != value["plugin"]["variantLocators"]
                || before["excerpt"] != value["excerpt"]
        }) && let Some(locators) = value["plugin"]["variantLocators"].as_object()
            && !locators.is_empty()
        {
            let excerpt = &value["excerpt"];
            let raw: String = tx
                .query_row(
                    "SELECT data FROM sources WHERE id=?1",
                    [excerpt["sourceId"].as_str().unwrap_or("")],
                    |row| row.get(0),
                )
                .map_err(|_| Error::invalid())?;
            let snapshot = Self::source_snapshot(&serde_json::from_str(&raw)?, excerpt)?;
            let text = Self::source_body(tx, &snapshot)?;
            for locator in locators.values() {
                let mut reference = excerpt.clone();
                reference["locator"] = locator.clone();
                crate::materials::reference(&snapshot, &reference, &text)?;
            }
        }
        if previous.is_none_or(|before| {
            before["frontMedia"] != value["frontMedia"] || before["backMedia"] != value["backMedia"]
        }) {
            let mut stmt =
                tx.prepare("SELECT json_extract(data,'$.type') FROM media WHERE id=?1")?;
            for key in ["frontMedia", "backMedia"] {
                for id in value[key].as_array().cloned().unwrap_or_default() {
                    let kind: Option<String> = stmt
                        .query_row([id.as_str().unwrap_or("")], |row| row.get(0))
                        .optional()?;
                    match kind {
                        None => return Err(Error::invalid()),
                        Some(kind)
                            if !kind.starts_with("image/") && !kind.starts_with("audio/") =>
                        {
                            return Err(Error::invalid());
                        }
                        _ => {}
                    }
                }
            }
        }
        if let Some(excerpt) = value.get("excerpt").filter(|excerpt| !excerpt.is_null())
            && previous.is_none_or(|before| before["excerpt"] != *excerpt)
        {
            let source_id = excerpt["sourceId"].as_str().unwrap_or("");
            let row: Option<String> = tx
                .query_row("SELECT data FROM sources WHERE id=?1", [source_id], |row| {
                    row.get(0)
                })
                .optional()?;
            let Some(row) = row else {
                return Err(Error::invalid());
            };
            let source = Self::source_snapshot(&serde_json::from_str(&row)?, excerpt)?;
            let start = excerpt["start"].as_u64().unwrap_or(0) as usize;
            let end = excerpt["end"].as_u64().unwrap_or(0) as usize;
            let quote = excerpt["quote"].as_str().ok_or_else(Error::invalid)?;
            let utf16: Vec<u16> = quote.encode_utf16().collect();
            if end > source["characters"].as_u64().unwrap_or(0) as usize
                || quote.trim().is_empty()
                || utf16.len() > 10_000
            {
                return Err(Error::invalid());
            }
            let text = Self::source_body(tx, &source)?;
            crate::materials::reference(&source, excerpt, &text)?;
            if text.get(start..end) != Some(utf16.as_slice()) {
                return Err(Error::invalid());
            }
        }
        Ok(())
    }
}
