use super::{Library, Save, fail};
use crate::{
    error::{Error, Result},
    files,
    records::Commit,
    retirement, working_media,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::io;
use uuid::Uuid;

impl Library {
    fn hydrate_retired_document(&self, value: &mut Value) -> Result<()> {
        if let Some(doc) = value["document"].as_object_mut() {
            let hash = doc["hash"].as_str().ok_or_else(Error::invalid)?;
            let bytes = files::read_stable(&self.object(hash)?)?;
            if files::digest(&bytes) != hash {
                return Err(fail("corrupt-content-object"));
            }
            doc.insert(
                "raw".into(),
                Value::String(String::from_utf8(bytes).map_err(|_| Error::invalid())?),
            );
        }
        Ok(())
    }

    pub fn save(&mut self, request: Save) -> Result<Value> {
        self.guard(&self.token.clone())?;
        if Uuid::parse_str(&request.operation_id).is_err() || request.documents.len() > 100_000 {
            return Err(Error::invalid());
        }
        let fingerprint = files::digest(&serde_json::to_vec(&request)?);
        let prior: Option<(String, i64)> = self
            .db
            .connection
            .query_row(
                "SELECT digest,revision FROM receipts WHERE id=?1",
                [&request.operation_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((hash, revision)) = prior {
            if hash != fingerprint {
                return Err(fail("operation-conflict"));
            }
            self.recover()?;
            return Ok(json!({"revision":revision,"attention":self.attention()?}));
        }
        if let Some(expected) = &request.scan_hash
            && self.scan()?["scanHash"].as_str() != Some(expected)
        {
            return Err(fail("working-file-changed"));
        }
        working_media::verify(&self.anchor, &request.asset_observations)?;
        if let Some(sync) = &request.sync {
            let mut ids = request
                .patches
                .iter()
                .filter(|patch| patch.store == "media" && patch.value.is_some())
                .map(|patch| patch.id.clone())
                .collect::<Vec<_>>();
            ids.extend(sync.retired_media.keys().cloned());
            self.publish_sync_assets(&ids)?;
        }
        if let Some(entries) = &request.retired {
            for entry in entries {
                if let Some(raw) = entry["document"]["raw"].as_str()
                    && self.store_object(raw)? != entry["document"]["hash"]
                {
                    return Err(Error::invalid());
                }
            }
        }
        let mut documents = Vec::new();
        for doc in &request.documents {
            if !["note", "source"].contains(&doc.kind.as_str())
                || doc.id.is_empty()
                || doc.id.encode_utf16().count() > 150
                || (doc.missing && doc.working_hash.is_some())
                || (doc.kind == "note"
                    && doc.raw.is_none()
                    && doc.missing
                    && request.scan_hash.is_none())
            {
                return Err(Error::invalid());
            }
            self.target(&doc.path)?;
            let store = if doc.kind == "note" {
                "notes"
            } else {
                "sources"
            };
            if !doc.path.starts_with(&format!("{store}/"))
                || !request.patches.iter().any(|patch| {
                    patch.store == store
                        && !patch.position_only
                        && patch.id == doc.id
                        && patch.value.is_some() == doc.raw.is_some()
                })
            {
                return Err(Error::invalid());
            }
            let prior: Option<String> = self
                .db
                .connection
                .query_row(
                    "SELECT hash FROM documents WHERE kind=?1 AND id=?2",
                    params![doc.kind, doc.id],
                    |r| r.get(0),
                )
                .optional()?;
            if prior != doc.expected_hash {
                return Err(Error::conflict());
            }
            let disk = self
                .read_working(&doc.path)?
                .map(|data| files::digest(&data));
            let expected_disk = if doc.missing {
                None
            } else {
                doc.working_hash
                    .clone()
                    .or_else(|| doc.expected_hash.clone())
            };
            if disk != expected_disk {
                return Err(fail("working-file-changed"));
            }
            let next = doc
                .raw
                .as_ref()
                .map(|raw| self.store_object(raw))
                .transpose()?;
            documents.push((doc, next));
        }
        // Every changed note must have its editable Markdown accepted in the same transaction.
        for patch in &request.patches {
            let source_content = if patch.store == "sources" && !patch.position_only {
                let previous: Option<String> = self
                    .db
                    .connection
                    .query_row("SELECT data FROM sources WHERE id=?1", [&patch.id], |row| {
                        row.get(0)
                    })
                    .optional()?;
                match (previous, &patch.value) {
                    (Some(raw), Some(value)) => {
                        let before: Value = serde_json::from_str(&raw)?;
                        [
                            "title",
                            "url",
                            "mediaId",
                            "format",
                            "characters",
                            "origin",
                            "kind",
                            "derived",
                            "versions",
                            "inlineMedia",
                            "document",
                        ]
                        .iter()
                        .any(|key| before[key] != value[key])
                    }
                    _ => true,
                }
            } else {
                false
            };
            if (patch.store == "notes" || source_content)
                && !patch.position_only
                && !request.documents.iter().any(|doc| {
                    doc.kind
                        == if patch.store == "notes" {
                            "note"
                        } else {
                            "source"
                        }
                        && doc.id == patch.id
                })
            {
                return Err(Error::invalid());
            }
        }
        let consume = request.consume_card_draft;
        let consume_source = request.consume_source_draft;
        let operation = request.operation_id;
        let patches = request.patches;
        let metadata = patches
            .iter()
            .map(|patch| crate::records::Patch {
                store: patch.store.clone(),
                id: patch.id.clone(),
                position: None,
                value: patch.value.as_ref().map(|_| Value::Null),
                position_only: patch.position_only,
            })
            .collect::<Vec<_>>();
        let capture = &metadata;
        let anchor = &self.anchor;
        let observations = &request.asset_observations;
        let reactivate = &metadata;
        let sync = request.sync;
        let sync_device = self.db.sync_device.clone();
        let skip_checkpoint = request.skip_checkpoint;
        let revision = self.db.commit_callbacks_with_options(
            Commit {
                expected_revision: request.expected_revision,
                patches,
                reason: request.reason,
                operation_history: request.operation_history,
                retired: request.retired,
            },
            skip_checkpoint,
            |tx| {
                working_media::verify(anchor, observations)?;
                retirement::capture(tx, capture)
            },
            |tx| {
                working_media::verify(anchor, observations)?;
                retirement::reactivate(tx, reactivate)?;
                if let Some(sync) = &sync {
                    crate::sync::apply(tx, sync, sync_device.as_deref())?;
                }
                if let Some(id) = consume
                    && tx.execute("DELETE FROM card_drafts WHERE id=?1", [id])? != 1
                {
                    return Err(Error::conflict());
                }
                if let Some(id) = consume_source
                    && tx.execute(
                        "DELETE FROM source_drafts WHERE json_extract(data,'$.id')=?1",
                        [id],
                    )? != 1
                {
                    return Err(Error::conflict());
                }
                for (doc, hash) in &documents {
                    // A newly accepted observation supersedes older incomplete publication
                    // attempts for this document, including its previous working path.
                    tx.execute(
                        "UPDATE publications SET status='superseded' WHERE status IN ('pending','conflict') AND (path=?1 OR path IN (SELECT path FROM documents WHERE kind=?2 AND id=?3))",
                        params![doc.path, doc.kind, doc.id],
                    )?;
                    if let Some(hash) = hash {
                        tx.execute(
                            "INSERT INTO documents VALUES(?1,?2,?3,?4) ON CONFLICT(kind,id) DO UPDATE SET path=excluded.path,hash=excluded.hash",
                            params![doc.kind, doc.id, doc.path, hash],
                        )?;
                    } else {
                        tx.execute(
                            "DELETE FROM documents WHERE kind=?1 AND id=?2",
                            params![doc.kind, doc.id],
                        )?;
                    }
                    tx.execute(
                        "INSERT INTO publications(operation,path,hash,expected) VALUES(?1,?2,?3,?4)",
                        params![
                            operation,
                            doc.path,
                            hash,
                            if doc.missing {
                                None
                            } else {
                                doc.working_hash
                                    .clone()
                                    .or_else(|| doc.expected_hash.clone())
                            }
                        ],
                    )?;
                }
                tx.execute(
                    "INSERT INTO receipts VALUES(?1,?2,?3)",
                    params![operation, fingerprint, request.expected_revision + 1],
                )?;
                Ok(())
            },
        )?;
        // The accepted transaction is committed. A publication failure is diagnostic,
        // not a failed grade that could be retried as another learning operation.
        if self.recover().is_err() {
            // Pending intents remain durable and retry on open.
        }
        Ok(json!({"revision":revision,"attention":self.attention()?}))
    }

    pub fn read(&mut self, request: Value) -> Result<Value> {
        match request["type"].as_str().unwrap_or("") {
            "attachment-inventory" => {
                crate::attachments::inventory(&self.db.connection, &self.anchor)
            }
            "load" => self.db.load_summary(),
            "documents" => self.documents(
                request
                    .get("ids")
                    .and_then(Value::as_array)
                    .map(|ids| {
                        ids.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .collect::<Vec<_>>()
                    })
                    .as_deref(),
            ),
            "retired-documents" => {
                let ids = request["ids"]
                    .as_array()
                    .ok_or_else(Error::invalid)?
                    .iter()
                    .map(|id| id.as_str().map(str::to_owned).ok_or_else(Error::invalid))
                    .collect::<Result<Vec<_>>>()?;
                if ids.len() > 100_000 {
                    return Err(Error::invalid());
                }
                self.document_rows(Some(&ids), true)
            }
            "scan" => self.scan(),
            "observe" => self.observe(&request),
            "inspect-assets" => self.inspect_assets(&request),
            "retired-list" => retirement::listing(
                &self.db.connection,
                request["query"].as_str().ok_or_else(Error::invalid)?,
                request["offset"].as_i64().ok_or_else(Error::invalid)?,
            ),
            "retired-notes" => {
                let mut values = retirement::export(
                    &self.db.connection,
                    request["revision"].as_i64().ok_or_else(Error::invalid)?,
                    request["backupId"].as_str(),
                )?;
                for value in &mut values {
                    self.hydrate_retired_document(value)?;
                }
                Ok(json!(values))
            }
            "retired-note" => {
                let mut value = retirement::note(
                    &self.db.connection,
                    request["id"].as_str().ok_or_else(Error::invalid)?,
                )?;
                self.hydrate_retired_document(&mut value)?;
                Ok(value)
            }
            "retired-attempt" => retirement::attempt(
                &self.db.connection,
                request["id"].as_str().ok_or_else(Error::invalid)?,
                request["revision"].as_i64().ok_or_else(Error::invalid)?,
            ),
            "settings" => {
                let mut stmt = self
                    .db
                    .connection
                    .prepare("SELECT id,data FROM values_store WHERE namespace='settings'")?;
                let mut values = serde_json::Map::new();
                for row in
                    stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                {
                    let (key, raw) = row?;
                    values.insert(key, serde_json::from_str(&raw)?);
                }
                Ok(Value::Object(values))
            }
            "check-media" => {
                let table = match request["kind"].as_str() {
                    Some("note") => "notes",
                    Some("source") => "sources",
                    _ => return Err(Error::invalid()),
                };
                let raw: Option<String> = self
                    .db
                    .connection
                    .query_row(
                        &format!("SELECT data FROM {table} WHERE id=?1"),
                        [request["id"].as_str().ok_or_else(Error::invalid)?],
                        |row| row.get(0),
                    )
                    .optional()?;
                let mut changed = Vec::new();
                let mut total = 0;
                if let Some(raw) = raw {
                    let value: Value = serde_json::from_str(&raw)?;
                    let mut seen = std::collections::HashSet::new();
                    for reference in value["inlineMedia"].as_array().into_iter().flatten() {
                        let path = reference["path"].as_str().ok_or_else(Error::invalid)?;
                        if !seen.insert(path.to_owned()) {
                            continue;
                        }
                        let hash = match working_media::read(&self.anchor, path) {
                            Ok(Some(bytes)) => {
                                total += bytes.len();
                                if total > 50 * 1024 * 1024 {
                                    return Err(Error("workspace-limit"));
                                }
                                Some(files::digest(&bytes))
                            }
                            _ => None,
                        };
                        if hash.as_deref() != reference["hash"].as_str() {
                            changed.push(path.to_owned());
                        }
                    }
                }
                Ok(json!({"changed":changed}))
            }
            "asset-files" => {
                use base64::Engine;
                let paths = request["paths"].as_array().ok_or_else(Error::invalid)?;
                if paths.len() > 64 {
                    return Err(Error::invalid());
                }
                let mut result = Vec::new();
                let mut total = 0;
                for path in paths {
                    let path = path.as_str().ok_or_else(Error::invalid)?;
                    let mime = working_media::mime(path)?;
                    let bytes =
                        working_media::read(&self.anchor, path)?.ok_or_else(Error::missing)?;
                    total += bytes.len();
                    if bytes.is_empty() || total > 50 * 1024 * 1024 {
                        return Err(Error("workspace-limit"));
                    }
                    result.push(json!({
                        "path": path,
                        "type": mime,
                        "hash": files::digest(&bytes),
                        "body": base64::engine::general_purpose::STANDARD.encode(bytes)
                    }));
                }
                Ok(json!(result))
            }
            "asset-paths" => {
                let ids = request["ids"].as_array().ok_or_else(Error::invalid)?;
                if ids.len() > 20000 || ids.iter().any(|id| !id.is_string()) {
                    return Err(Error::invalid());
                }
                let mut stmt = self.db.connection.prepare(
                    "SELECT id,path FROM assets WHERE id IN (SELECT value FROM json_each(?1))",
                )?;
                let mut values = serde_json::Map::new();
                for row in stmt.query_map([serde_json::to_string(ids)?], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })? {
                    let (id, path) = row?;
                    values.insert(id, Value::String(format!("assets/{path}")));
                }
                Ok(Value::Object(values))
            }
            "attempts" => self
                .db
                .read_attempts(serde_json::from_value(request["input"].clone())?),
            "media" => {
                match self
                    .db
                    .media(request["id"].as_str().ok_or_else(Error::invalid)?)
                {
                    Ok((mime, bytes)) => {
                        use base64::Engine;
                        Ok(json!({
                            "type": mime,
                            "body": base64::engine::general_purpose::STANDARD.encode(bytes)
                        }))
                    }
                    Err(error) if error.0 == "not-found" => Ok(Value::Null),
                    Err(error) => Err(error),
                }
            }
            "backups" => self.db.backups(),
            "backup" => self
                .db
                .backup(request["id"].as_str().ok_or_else(Error::invalid)?),
            "checkpoint-list" => self.db.checkpoint_list(),
            "checkpoint-diff" => {
                let id = request["id"].as_str().ok_or_else(Error::invalid)?;
                let offset = request
                    .get("offset")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                let limit = request
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(50) as usize;
                self.db.checkpoint_diff(id, offset, limit)
            }
            "checkpoint-export" => {
                let id = request["id"].as_str().ok_or_else(Error::invalid)?;
                let checkpoint = self.db.checkpoint_meta(id)?;
                let library = self.db.backup(id)?;
                let current_rev: i64 = self.db.connection.query_row(
                    "SELECT revision FROM workspace WHERE id=1",
                    [],
                    |r| r.get(0),
                )?;
                let retired = match retirement::export(&self.db.connection, current_rev, Some(id)) {
                    Ok(mut entries) => {
                        for entry in &mut entries {
                            self.hydrate_retired_document(entry)?;
                        }
                        entries
                    }
                    Err(Error("retired-history-unavailable")) => Vec::new(),
                    Err(error) => return Err(error),
                };
                Ok(json!({
                    "checkpoint": checkpoint,
                    "library": library,
                    "retired": retired,
                }))
            }
            "checkpoint-policy-get" => self.db.checkpoint_policy_get(),
            "storage-breakdown" => self.db.storage_breakdown(),
            "source-draft" => {
                let id = request["sourceId"].as_str().ok_or_else(Error::invalid)?;
                let raw: Option<String> = self
                    .db
                    .connection
                    .query_row("SELECT data FROM source_drafts WHERE id=?1", [id], |r| {
                        r.get(0)
                    })
                    .optional()?;
                Ok(raw
                    .map(|value| serde_json::from_str(&value))
                    .transpose()?
                    .unwrap_or(Value::Null))
            }
            "drafts" => {
                let mut stmt = self.db.connection.prepare(
                    "SELECT data FROM card_drafts ORDER BY json_extract(data,'$.position'),id",
                )?;
                let raw = stmt
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(Value::Array(
                    raw.iter()
                        .map(|raw| serde_json::from_str(raw))
                        .collect::<std::result::Result<_, _>>()?,
                ))
            }
            "value" => {
                let raw: Option<String> = self
                    .db
                    .connection
                    .query_row(
                        "SELECT data FROM values_store WHERE namespace=?1 AND id=?2",
                        params![
                            request["namespace"].as_str().ok_or_else(Error::invalid)?,
                            request["id"].as_str().ok_or_else(Error::invalid)?
                        ],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(raw
                    .map(|s| serde_json::from_str(&s))
                    .transpose()?
                    .unwrap_or(Value::Null))
            }
            _ => Err(Error::invalid()),
        }
    }

    pub fn write(&mut self, request: Value) -> Result<Value> {
        match request["type"].as_str().unwrap_or("") {
            "attachment-mutate" => {
                let mut input = request.clone();
                input
                    .as_object_mut()
                    .ok_or_else(Error::invalid)?
                    .remove("type");
                crate::attachments::mutate(
                    &mut self.db.connection,
                    &self.anchor,
                    serde_json::from_value(input)?,
                )
            }
            "commit" => self.save(serde_json::from_value(request["input"].clone())?),
            "media" => {
                use base64::Engine;
                let encoded = request["body"].as_str().ok_or_else(Error::invalid)?;
                if encoded.len()
                    > crate::records::media_limit(request["mime"].as_str().unwrap_or(""))
                        .div_ceil(3)
                        * 4
                {
                    return Err(Error::invalid());
                }
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(encoded)
                    .map_err(|_| Error::invalid())?;
                self.db.put_media(
                    request["id"].as_str().ok_or_else(Error::invalid)?,
                    request["mime"].as_str().ok_or_else(Error::invalid)?,
                    &bytes,
                )?;
                if !request["mime"].as_str().unwrap_or("").starts_with("text/") {
                    let path: String = self.db.connection.query_row(
                        "SELECT path FROM assets WHERE id=?1",
                        [request["id"].as_str().unwrap_or("")],
                        |row| row.get(0),
                    )?;
                    let path = format!("assets/{path}");
                    if let Some(existing) = working_media::read(&self.anchor, &path)? {
                        if existing != bytes {
                            return Err(Error("working-file-changed"));
                        }
                    } else {
                        files::write_atomic_new(
                            &self.root.join(".repeaty/staging"),
                            &self.root.join(&path),
                            "asset",
                            &bytes,
                            Some(files::media_size_limit_for_path(&path)),
                        )
                        .map_err(|error| {
                            if error.kind() == io::ErrorKind::InvalidData {
                                Error("working-file-changed")
                            } else {
                                error.into()
                            }
                        })?;
                    }
                }
                Ok(Value::Null)
            }
            "backup" => {
                self.db
                    .backup_now(request["force"].as_bool().unwrap_or(false))?;
                Ok(Value::Null)
            }
            "checkpoint-create" => {
                let mut input = request.clone();
                input
                    .as_object_mut()
                    .ok_or_else(Error::invalid)?
                    .remove("type");
                let parsed: crate::records::CheckpointCreate = serde_json::from_value(input)?;
                self.db.checkpoint_create(parsed)
            }
            "checkpoint-update" => {
                let mut input = request.clone();
                input
                    .as_object_mut()
                    .ok_or_else(Error::invalid)?
                    .remove("type");
                let parsed: crate::records::CheckpointUpdate = serde_json::from_value(input)?;
                self.db.checkpoint_update(parsed)
            }
            "checkpoint-delete" => {
                let ids: Vec<String> = serde_json::from_value(request["ids"].clone())?;
                self.db.checkpoint_delete(&ids)
            }
            "checkpoint-prune" => {
                let rules: crate::records::CheckpointPruneRules =
                    serde_json::from_value(request["rules"].clone())?;
                let dry_run = request
                    .get("dryRun")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.db.checkpoint_prune(&rules, dry_run)
            }
            "checkpoint-policy-set" => {
                let policy: crate::records::CheckpointPolicy =
                    serde_json::from_value(request["policy"].clone())?;
                self.db.checkpoint_policy_set(policy)
            }
            "retired-purge" => {
                let ids: Vec<String> = serde_json::from_value(request["ids"].clone())?;
                let tx = self.db.connection.transaction()?;
                let result = retirement::purge(&tx, &ids)?;
                crate::sync::flush(&tx, self.db.sync_device.as_deref())?;
                tx.commit()?;
                Ok(result)
            }
            "source-draft" => {
                let draft = &request["draft"];
                let source_id = draft["sourceId"].as_str().ok_or_else(Error::invalid)?;
                let id = draft["id"].as_str().ok_or_else(Error::invalid)?;
                let media_id = draft["mediaId"].as_str().ok_or_else(Error::invalid)?;
                if source_id.len() > 100
                    || source_id.is_empty()
                    || Uuid::parse_str(id).is_err()
                    || media_id.is_empty()
                    || media_id.len() > 100
                    || draft["scope"].as_str() != Some(&format!("local:workspace:{}", self.id))
                    || draft["content"]
                        .as_str()
                        .is_none_or(|v| v.encode_utf16().count() > 250_000)
                    || draft["properties"]
                        .as_str()
                        .is_none_or(|v| v.encode_utf16().count() > 65_536)
                    || draft["title"]
                        .as_str()
                        .is_none_or(|v| v.encode_utf16().count() > 160)
                    || draft["url"]
                        .as_str()
                        .is_none_or(|v| v.encode_utf16().count() > 2048)
                    || draft["updatedAt"]
                        .as_str()
                        .is_none_or(|v| chrono::DateTime::parse_from_rfc3339(v).is_err())
                    || draft.to_string().len() > 2 * 1024 * 1024
                {
                    return Err(Error::invalid());
                }
                let tx = self.db.connection.transaction()?;
                let source: Option<String> = tx
                    .query_row("SELECT data FROM sources WHERE id=?1", [source_id], |r| {
                        r.get(0)
                    })
                    .optional()?;
                let source: Value = serde_json::from_str(&source.ok_or_else(Error::conflict)?)?;
                if source["mediaId"] != media_id
                    && !source["versions"].as_array().is_some_and(|versions| {
                        versions
                            .iter()
                            .any(|version| version["mediaId"] == media_id)
                    })
                {
                    return Err(Error::conflict());
                }
                tx.execute(
                    "INSERT INTO source_drafts VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                    params![source_id, draft.to_string()],
                )?;
                let count: i64 =
                    tx.query_row("SELECT COUNT(*) FROM source_drafts", [], |r| r.get(0))?;
                if count > 50 {
                    return Err(fail("draft-limit"));
                }
                let version: u32 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
                tx.pragma_update(None, "user_version", version.max(13))?;
                tx.commit()?;
                Ok(Value::Null)
            }
            "source-draft-remove" => {
                self.db.connection.execute(
                    "DELETE FROM source_drafts WHERE id=?1 AND json_extract(data,'$.id')=?2",
                    params![
                        request["sourceId"].as_str().ok_or_else(Error::invalid)?,
                        request["id"].as_str().ok_or_else(Error::invalid)?
                    ],
                )?;
                Ok(Value::Null)
            }
            "draft-add" | "draft-update" => {
                let entries = request["entries"].as_array().ok_or_else(Error::invalid)?;
                let tx = self.db.connection.transaction()?;
                for entry in entries {
                    let id = entry["id"].as_str().ok_or_else(Error::invalid)?;
                    if Uuid::parse_str(id).is_err()
                        || entry["scope"].as_str() != Some(&format!("local:workspace:{}", self.id))
                        || entry.to_string().len() > 20 * 1024 * 1024
                    {
                        return Err(Error::invalid());
                    }
                    if request["type"] == "draft-add" {
                        tx.execute(
                            "INSERT OR IGNORE INTO card_drafts VALUES(?1,?2)",
                            params![id, entry.to_string()],
                        )?;
                    } else if tx.execute(
                        "UPDATE card_drafts SET data=?1 WHERE id=?2",
                        params![entry.to_string(), id],
                    )? != 1
                    {
                        return Err(Error::conflict());
                    }
                }
                let count: i64 =
                    tx.query_row("SELECT COUNT(*) FROM card_drafts", [], |r| r.get(0))?;
                if count > 50 {
                    return Err(fail("draft-limit"));
                }
                tx.commit()?;
                Ok(Value::Null)
            }
            "draft-remove" => {
                self.db.connection.execute(
                    "DELETE FROM card_drafts WHERE id=?1",
                    [request["id"].as_str().ok_or_else(Error::invalid)?],
                )?;
                Ok(Value::Null)
            }
            "value" => {
                let ns = request["namespace"].as_str().ok_or_else(Error::invalid)?;
                let id = request["id"].as_str().ok_or_else(Error::invalid)?;
                let plugin_namespace = ns.strip_prefix("plugin:").is_some_and(|id| {
                    !id.is_empty()
                        && id.len() <= 64
                        && id.as_bytes()[0].is_ascii_lowercase()
                        && id
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                });
                if !(["leetcode", "settings"].contains(&ns) || plugin_namespace)
                    || id.len() > 512
                    || request["value"].to_string().len() > 2 * 1024 * 1024
                {
                    return Err(Error::invalid());
                }
                if request["value"].is_null() {
                    let tx = self.db.connection.transaction()?;
                    tx.execute(
                        "DELETE FROM values_store WHERE namespace=?1 AND id=?2",
                        params![ns, id],
                    )?;
                    crate::sync::flush(&tx, self.db.sync_device.as_deref())?;
                    tx.commit()?;
                } else {
                    let tx = self.db.connection.transaction()?;
                    tx.execute(
                        "INSERT INTO values_store VALUES(?1,?2,?3) ON CONFLICT(namespace,id) DO UPDATE SET data=excluded.data",
                        params![ns, id, request["value"].to_string()],
                    )?;
                    crate::sync::flush(&tx, self.db.sync_device.as_deref())?;
                    tx.commit()?;
                }
                Ok(Value::Null)
            }
            _ => Err(Error::invalid()),
        }
    }
}
