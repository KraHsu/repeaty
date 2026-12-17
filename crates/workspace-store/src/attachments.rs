//! Explicit attachment maintenance. Ordinary commits never run this full scan.
//! Trash is a transactional tombstone: immutable shared bytes stay in place until
//! an explicit purge, so a crash cannot strand another id sharing the same object.
use crate::{
    db_util,
    error::{Error, Result},
    files,
};
use cap_std::fs::Dir;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io,
    path::Path,
};

const MAX_FILES: usize = 50_000;
const MAX_TEXT_SCAN: u64 = 512 * 1024 * 1024;
const REF_TABLES: &[(&str, &str)] = &[
    ("active", "notes"),
    ("active", "sources"),
    ("active", "media"),
    ("history", "history"),
    ("history", "retired_history"),
    ("retired", "retired_notes"),
    ("retired", "retired_records"),
    ("retired", "retired_media"),
    ("drafts", "card_drafts"),
    ("drafts", "source_drafts"),
    ("undo", "operation_history"),
    ("plugins", "values_store"),
    ("sync", "sync_events"),
    ("sync", "sync_archives"),
];

pub fn schema(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS attachment_trash(id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,trashed_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attachment_purge(path TEXT PRIMARY KEY,hash TEXT NOT NULL,ids TEXT NOT NULL);")?;
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Mutation {
    pub expected_revision: i64,
    pub inventory_token: String,
    pub action: Action,
    pub ids: Vec<String>,
}
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Trash,
    Restore,
    Purge,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    name: String,
    path: String,
    mime: String,
    size: u64,
    hash: String,
    state: String,
    source: String,
    refs: BTreeMap<String, u64>,
    reasons: Vec<String>,
    checkpoint_ids: Vec<String>,
    checkpoint_revisions: Vec<i64>,
    retired_note_ids: Vec<String>,
    trashed_at: Option<String>,
    available: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Inventory {
    revision: i64,
    inventory_token: String,
    entries: Vec<Entry>,
    totals: Value,
    plugin_protection: bool,
}
#[derive(Clone)]
struct DiskFile {
    path: String,
    hash: String,
    size: u64,
    available: bool,
}

struct RefTracker {
    targets: HashMap<String, Vec<usize>>,
    counts: Vec<BTreeMap<&'static str, u64>>,
    max_history_rev: Vec<Option<i64>>,
    retired_notes: Vec<BTreeSet<String>>,
    matched: HashSet<usize>,
}
impl RefTracker {
    fn new(slot_count: usize) -> Self {
        Self {
            targets: HashMap::new(),
            counts: vec![BTreeMap::new(); slot_count],
            max_history_rev: vec![None; slot_count],
            retired_notes: vec![BTreeSet::new(); slot_count],
            matched: HashSet::new(),
        }
    }
    fn register(&mut self, slot: usize, token: String) {
        let entry = self.targets.entry(token).or_default();
        if !entry.contains(&slot) {
            entry.push(slot);
        }
    }
    fn record_token(&mut self, token: &str) {
        if let Some(slots) = self.targets.get(token) {
            for &slot in slots {
                self.matched.insert(slot);
            }
        }
    }
    fn visit_string(&mut self, s: &str) {
        self.record_token(s);
        for token in s.split(|c: char| !c.is_alphanumeric() && !"-_./%".contains(c)) {
            if !token.is_empty() {
                self.record_token(token.trim_start_matches("../"));
            }
        }
        // Settings often store a JSON document inside a JSON string.
        if (s.starts_with('{') || s.starts_with('['))
            && let Ok(nested) = serde_json::from_str::<Value>(s)
        {
            self.visit_value(&nested);
        }
    }
    fn visit_value(&mut self, value: &Value) {
        match value {
            Value::String(s) => self.visit_string(s),
            Value::Array(items) => {
                for v in items {
                    self.visit_value(v);
                }
            }
            Value::Object(items) => {
                for (k, v) in items {
                    self.record_token(k);
                    self.visit_value(v);
                }
            }
            _ => {}
        }
    }
    fn scan_value_with_context(
        &mut self,
        category: &'static str,
        value: &Value,
        history_rev: Option<i64>,
        retired_note_ids: &[String],
    ) {
        if self.targets.is_empty() {
            return;
        }
        self.matched.clear();
        self.visit_value(value);
        for slot in self.matched.drain() {
            *self.counts[slot].entry(category).or_insert(0) += 1;
            if let Some(rev) = history_rev {
                self.max_history_rev[slot] =
                    Some(self.max_history_rev[slot].map_or(rev, |prev| prev.max(rev)));
            }
            for note_id in retired_note_ids {
                self.retired_notes[slot].insert(note_id.clone());
            }
        }
    }
    fn scan_value(&mut self, category: &'static str, value: &Value) {
        self.scan_value_with_context(category, value, None, &[]);
    }
    fn scan_text(&mut self, category: &'static str, text: &str) {
        if self.targets.is_empty() {
            return;
        }
        self.matched.clear();
        self.visit_string(text);
        for slot in self.matched.drain() {
            *self.counts[slot].entry(category).or_insert(0) += 1;
        }
    }
    fn is_referenced(&self, slot: usize) -> bool {
        !self.counts[slot].is_empty()
    }
    fn take_counts(&mut self, slot: usize) -> BTreeMap<String, u64> {
        std::mem::take(&mut self.counts[slot])
            .into_iter()
            .map(|(category, count)| (category.to_owned(), count))
            .collect()
    }
    fn take_retired_notes(&mut self, slot: usize) -> Vec<String> {
        std::mem::take(&mut self.retired_notes[slot])
            .into_iter()
            .collect()
    }
}

fn open_dir(parent: &Dir, name: &str) -> Result<Dir> {
    files::open_cap_dir(parent, Path::new(name)).map_err(|_| Error("unsafe-file"))
}
fn read_text(dir: &Dir, path: &str) -> Result<Vec<u8>> {
    files::open_cap_file(dir, Path::new(path))
        .and_then(|file| files::read_stable_file(file, files::media_size_limit_for_path(path)))
        .map_err(|_| Error("unsafe-file"))
}
fn walk_binary(
    dir: &Dir,
    prefix: &str,
    result: &mut Vec<DiskFile>,
    tolerate_unsafe: bool,
) -> Result<()> {
    let entries = match dir.entries() {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) if tolerate_unsafe => {
            let _ = error;
            return Ok(());
        }
        Err(error) => return Err(error.into()),
    };
    for item in entries {
        let item = match item {
            Ok(item) => item,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) if tolerate_unsafe => {
                let _ = error;
                continue;
            }
            Err(error) => return Err(error.into()),
        };
        let name = match item.file_name().into_string() {
            Ok(name) => name,
            Err(_) if tolerate_unsafe => continue,
            Err(_) => return Err(Error("unsafe-file")),
        };
        let path = format!("{prefix}/{name}");
        let meta = match dir.symlink_metadata(&name) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) if tolerate_unsafe => {
                if result.len() >= MAX_FILES {
                    return Err(Error("workspace-limit"));
                }
                result.push(DiskFile {
                    path,
                    hash: String::new(),
                    size: 0,
                    available: false,
                });
                continue;
            }
            Err(error) => return Err(error.into()),
        };
        if files::is_cap_reparse_or_symlink(&meta) {
            if tolerate_unsafe {
                if result.len() >= MAX_FILES {
                    return Err(Error("workspace-limit"));
                }
                result.push(DiskFile {
                    path,
                    hash: String::new(),
                    size: 0,
                    available: false,
                });
                continue;
            }
            return Err(Error("unsafe-file"));
        }
        if meta.is_dir() {
            if path.len() > 1024 {
                if tolerate_unsafe {
                    continue;
                }
                return Err(Error("workspace-limit"));
            }
            match open_dir(dir, &name) {
                Ok(child) => walk_binary(&child, &path, result, tolerate_unsafe)?,
                Err(_) if tolerate_unsafe => {
                    if result.len() >= MAX_FILES {
                        return Err(Error("workspace-limit"));
                    }
                    result.push(DiskFile {
                        path,
                        hash: String::new(),
                        size: 0,
                        available: false,
                    });
                }
                Err(error) => return Err(error),
            }
        } else if meta.is_file() {
            if result.len() >= MAX_FILES {
                return Err(Error("workspace-limit"));
            }
            let limit = files::media_size_limit_for_path(&name);
            match files::open_cap_file(dir, Path::new(&name))
                .and_then(|file| files::hash_stable_file(file, limit))
            {
                Ok((hash, size)) => result.push(DiskFile {
                    path,
                    hash,
                    size,
                    available: true,
                }),
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(_) if tolerate_unsafe => result.push(DiskFile {
                    path,
                    hash: String::new(),
                    size: meta.len(),
                    available: false,
                }),
                Err(_) => return Err(Error("unsafe-file")),
            }
        } else if tolerate_unsafe {
            if result.len() >= MAX_FILES {
                return Err(Error("workspace-limit"));
            }
            result.push(DiskFile {
                path,
                hash: String::new(),
                size: 0,
                available: false,
            });
        } else {
            return Err(Error("unsafe-file"));
        }
    }
    Ok(())
}
fn scan_binary(root: &Dir, path: &str, tolerate_unsafe: bool) -> Result<Vec<DiskFile>> {
    let mut dir = root.try_clone()?;
    for name in path.split('/') {
        match dir.symlink_metadata(name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
            Ok(meta) if files::is_cap_reparse_or_symlink(&meta) => {
                return Err(Error("unsafe-file"));
            }
            Ok(_) => dir = open_dir(&dir, name)?,
        }
    }
    let mut files = Vec::new();
    walk_binary(&dir, path, &mut files, tolerate_unsafe)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

#[allow(clippy::too_many_arguments)]
fn walk_text_refs(
    dir: &Dir,
    prefix: &str,
    category: &'static str,
    is_plugin_data: bool,
    tracker: &mut RefTracker,
    fingerprint: &mut Vec<(String, String)>,
    plugin_protection: &mut bool,
    bytes: &mut u64,
    file_count: &mut usize,
    tolerate_errors_as_protection: bool,
) -> Result<()> {
    for item in dir.entries()? {
        let item = match item {
            Ok(item) => item,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        let name = match item.file_name().into_string() {
            Ok(name) => name,
            Err(_) if tolerate_errors_as_protection => {
                *plugin_protection = true;
                continue;
            }
            Err(_) => return Err(Error("unsafe-file")),
        };
        let path = format!("{prefix}/{name}");
        let meta = match dir.symlink_metadata(&name) {
            Ok(meta) => meta,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        if files::is_cap_reparse_or_symlink(&meta) {
            if tolerate_errors_as_protection {
                *plugin_protection = true;
                continue;
            }
            return Err(Error("unsafe-file"));
        }
        if meta.is_dir() {
            if path.len() > 1024 {
                return Err(Error("workspace-limit"));
            }
            let child = match open_dir(dir, &name) {
                Ok(child) => child,
                Err(_) if tolerate_errors_as_protection => {
                    *plugin_protection = true;
                    continue;
                }
                Err(error) => return Err(error),
            };
            walk_text_refs(
                &child,
                &path,
                category,
                is_plugin_data,
                tracker,
                fingerprint,
                plugin_protection,
                bytes,
                file_count,
                tolerate_errors_as_protection,
            )?;
        } else if meta.is_file() {
            if *file_count >= MAX_FILES {
                return Err(Error("workspace-limit"));
            }
            *file_count += 1;
            let content = match read_text(dir, &name) {
                Ok(content) => content,
                Err(_) if tolerate_errors_as_protection => {
                    *plugin_protection = true;
                    continue;
                }
                Err(error) => return Err(error),
            };
            *bytes += content.len() as u64;
            if *bytes > MAX_TEXT_SCAN {
                return Err(Error("workspace-limit"));
            }
            let hash = files::digest(&content);
            let text = String::from_utf8(content).ok();
            if let Some(text) = &text {
                tracker.scan_text(category, text);
            }
            if is_plugin_data
                && text
                    .as_ref()
                    .is_none_or(|s| serde_json::from_str::<Value>(s).is_err())
            {
                *plugin_protection = true;
            }
            fingerprint.push((path, hash));
        } else if tolerate_errors_as_protection {
            *plugin_protection = true;
        } else {
            return Err(Error("unsafe-file"));
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn scan_text_refs(
    root: &Dir,
    location: &str,
    category: &'static str,
    is_plugin_data: bool,
    tracker: &mut RefTracker,
    fingerprint: &mut Vec<(String, String)>,
    plugin_protection: &mut bool,
    bytes: &mut u64,
    tolerate_errors_as_protection: bool,
) -> Result<()> {
    let mut dir = root.try_clone()?;
    for name in location.split('/') {
        match dir.symlink_metadata(name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
            Ok(meta) if files::is_cap_reparse_or_symlink(&meta) => {
                if tolerate_errors_as_protection {
                    *plugin_protection = true;
                    return Ok(());
                }
                return Err(Error("unsafe-file"));
            }
            Ok(_) => dir = open_dir(&dir, name)?,
        }
    }
    let start = fingerprint.len();
    let mut file_count = 0usize;
    walk_text_refs(
        &dir,
        location,
        category,
        is_plugin_data,
        tracker,
        fingerprint,
        plugin_protection,
        bytes,
        &mut file_count,
        tolerate_errors_as_protection,
    )?;
    fingerprint[start..].sort_by(|a, b| a.0.cmp(&b.0));
    Ok(())
}

fn media_names(value: &Value, names: &mut BTreeMap<String, String>) {
    if let (Some(id), Some(name), Some(mime)) = (
        value["id"].as_str(),
        value["name"].as_str(),
        value["type"].as_str(),
    ) && mime.contains('/')
    {
        names.entry(id.into()).or_insert_with(|| name.into());
    }
    match value {
        Value::Array(items) => {
            for item in items {
                media_names(item, names);
            }
        }
        Value::Object(items) => {
            for item in items.values() {
                media_names(item, names);
            }
        }
        _ => {}
    }
}
fn table_has_column(db: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut stmt = db.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? == column {
            return Ok(true);
        }
    }
    Ok(false)
}
fn collect_refs(
    db: &Connection,
    tables: &HashSet<String>,
    tracker: &mut RefTracker,
    mut names: Option<&mut BTreeMap<String, String>>,
) -> Result<()> {
    let mut card_to_retired_note = HashMap::<String, String>::new();
    if tables.contains("retired_cards")
        && table_has_column(db, "retired_cards", "id")?
        && table_has_column(db, "retired_cards", "note_id")?
    {
        let mut stmt = db.prepare("SELECT id, note_id FROM retired_cards")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (card_id, note_id) = row?;
            card_to_retired_note.insert(card_id, note_id);
        }
    }
    let mut media_to_retired_notes = HashMap::<String, Vec<String>>::new();
    if tables.contains("retired_notes") && table_has_column(db, "retired_notes", "id")? {
        let mut stmt = db.prepare("SELECT id, data FROM retired_notes WHERE data IS NOT NULL")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (note_id, raw) = row?;
            if let Ok(value) = serde_json::from_str::<Value>(&raw) {
                for key in ["frontMedia", "backMedia"] {
                    for media_id in value[key]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                    {
                        media_to_retired_notes
                            .entry(media_id.to_owned())
                            .or_default()
                            .push(note_id.clone());
                    }
                }
                for entry in value["inlineMedia"].as_array().into_iter().flatten() {
                    if let Some(media_id) = entry["mediaId"].as_str() {
                        media_to_retired_notes
                            .entry(media_id.to_owned())
                            .or_default()
                            .push(note_id.clone());
                    }
                }
            }
        }
    }

    for &(category, table) in REF_TABLES {
        if !tables.contains(table) {
            continue;
        }
        if matches!(table, "history" | "retired_history")
            && table_has_column(db, table, "revision")?
        {
            let mut stmt = db.prepare(&format!(
                "SELECT revision, data FROM {table} WHERE data IS NOT NULL"
            ))?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (rev, raw) = row?;
                let value: Value = serde_json::from_str(&raw)?;
                tracker.scan_value_with_context(category, &value, Some(rev), &[]);
                if let Some(names) = names.as_deref_mut() {
                    media_names(&value, names);
                }
            }
            continue;
        }
        if table == "retired_notes" && table_has_column(db, table, "id")? {
            let mut stmt =
                db.prepare("SELECT id, data FROM retired_notes WHERE data IS NOT NULL")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (note_id, raw) = row?;
                let value: Value = serde_json::from_str(&raw)?;
                tracker.scan_value_with_context(category, &value, None, &[note_id]);
                if let Some(names) = names.as_deref_mut() {
                    media_names(&value, names);
                }
            }
            continue;
        }
        if table == "retired_records" && table_has_column(db, table, "card_id")? {
            let mut stmt =
                db.prepare("SELECT card_id, data FROM retired_records WHERE data IS NOT NULL")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (card_id, raw) = row?;
                let value: Value = serde_json::from_str(&raw)?;
                let note_ids: Vec<String> = card_to_retired_note
                    .get(&card_id)
                    .cloned()
                    .into_iter()
                    .collect();
                tracker.scan_value_with_context(category, &value, None, &note_ids);
                if let Some(names) = names.as_deref_mut() {
                    media_names(&value, names);
                }
            }
            continue;
        }
        if table == "retired_media" && table_has_column(db, table, "id")? {
            let mut stmt =
                db.prepare("SELECT id, data FROM retired_media WHERE data IS NOT NULL")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (media_id, raw) = row?;
                let value: Value = serde_json::from_str(&raw)?;
                let note_ids = media_to_retired_notes
                    .get(&media_id)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                tracker.scan_value_with_context(category, &value, None, note_ids);
                if let Some(names) = names.as_deref_mut() {
                    media_names(&value, names);
                }
            }
            continue;
        }
        let mut stmt = db.prepare(&format!("SELECT data FROM {table} WHERE data IS NOT NULL"))?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows {
            let value: Value = serde_json::from_str(&row?)?;
            tracker.scan_value(category, &value);
            if let Some(names) = names.as_deref_mut() {
                media_names(&value, names);
            }
        }
    }
    Ok(())
}
fn opaque_plugin_values(db: &Connection, tables: &HashSet<String>) -> Result<bool> {
    if !tables.contains("values_store") {
        return Ok(false);
    }
    let mut values = db.prepare("SELECT data FROM values_store WHERE namespace LIKE 'plugin:%'")?;
    for row in values.query_map([], |r| r.get::<_, String>(0))? {
        let value: Value = serde_json::from_str(&row?)?;
        if let Value::String(text) = value
            && serde_json::from_str::<Value>(&text).is_err()
        {
            return Ok(true);
        }
    }
    Ok(false)
}
fn snapshot(db: &Connection, root: &Dir) -> Result<Inventory> {
    let revision: i64 = db.query_row("SELECT revision FROM workspace WHERE id=1", [], |r| {
        r.get(0)
    })?;
    let tables = db_util::existing_tables(db)?;
    let trash: BTreeMap<String, String> = {
        let mut stmt = db.prepare("SELECT id,trashed_at FROM attachment_trash ORDER BY id")?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<_, _>>()?
    };
    let asset_rows: Vec<(String, String, String, u64)> = {
        let mut stmt = db.prepare("SELECT id,mime,path,size FROM assets ORDER BY id")?;
        stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? as u64,
            ))
        })?
        .collect::<std::result::Result<_, _>>()?
    };
    let mut tracker = RefTracker::new(asset_rows.len());
    for (slot, (id, _, path, _)) in asset_rows.iter().enumerate() {
        tracker.register(slot, id.clone());
        tracker.register(slot, path.clone());
        tracker.register(slot, format!("assets/{path}"));
    }
    let mut names = BTreeMap::new();
    collect_refs(db, &tables, &mut tracker, Some(&mut names))?;
    let objects = scan_binary(root, ".repeaty/media", false)?;
    let working = scan_binary(root, "assets", true)?;
    let mut fingerprint = Vec::new();
    let mut plugin_protection = opaque_plugin_values(db, &tables)?;
    let mut text_bytes = 0u64;
    for location in ["notes", "sources", ".repeaty/plugin-data"] {
        let is_plugin_data = location == ".repeaty/plugin-data";
        let category = if is_plugin_data { "plugins" } else { "working" };
        scan_text_refs(
            root,
            location,
            category,
            is_plugin_data,
            &mut tracker,
            &mut fingerprint,
            &mut plugin_protection,
            &mut text_bytes,
            false,
        )?;
    }
    // Arbitrary plugin files have no reference declaration. Keep every asset while
    // opaque private data exists rather than assuming its encoding is understood.
    let checkpoints: Vec<(String, i64)> = if tables.contains("checkpoints")
        && table_has_column(db, "checkpoints", "id")?
        && table_has_column(db, "checkpoints", "revision")?
    {
        let mut stmt = db.prepare("SELECT id, revision FROM checkpoints ORDER BY revision ASC")?;
        stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    let object_map: HashMap<&str, &DiskFile> = objects
        .iter()
        .map(|file| (file.path.as_str(), file))
        .collect();
    let mut entries = Vec::with_capacity(asset_rows.len());
    let mut managed_paths = HashSet::with_capacity(asset_rows.len());
    let mut managed_working_copies = HashSet::with_capacity(asset_rows.len());
    for (slot, (id, mime, path, size)) in asset_rows.into_iter().enumerate() {
        let hash = path.split('.').next().unwrap_or("").to_owned();
        let object_path = format!(".repeaty/media/{path}");
        let working_path = format!("assets/{path}");
        managed_paths.insert(object_path.clone());
        managed_working_copies.insert((working_path, hash.clone()));
        let mut counts = tracker.take_counts(slot);
        if plugin_protection {
            counts.insert("unknownPlugin".into(), 1);
        }
        let reasons: Vec<String> = counts.keys().cloned().collect();
        let (checkpoint_ids, checkpoint_revisions) =
            if let Some(max_rev) = tracker.max_history_rev[slot] {
                let mut cp_ids = Vec::new();
                let mut cp_revs = Vec::new();
                for (cp_id, cp_rev) in &checkpoints {
                    if *cp_rev < max_rev {
                        cp_ids.push(cp_id.clone());
                        cp_revs.push(*cp_rev);
                    }
                }
                (cp_ids, cp_revs)
            } else {
                (Vec::new(), Vec::new())
            };
        let retired_note_ids = tracker.take_retired_notes(slot);
        let available = object_map
            .get(object_path.as_str())
            .is_some_and(|f| f.available && f.hash == hash && f.size == size);
        let state = if trash.contains_key(&id) {
            "trash"
        } else if counts.is_empty() {
            "unused"
        } else {
            "referenced"
        };
        entries.push(Entry {
            id: id.clone(),
            name: names.remove(&id).unwrap_or_else(|| path.clone()),
            path: object_path,
            mime,
            size,
            hash,
            state: state.into(),
            source: "managed".into(),
            refs: counts,
            reasons,
            checkpoint_ids,
            checkpoint_revisions,
            retired_note_ids,
            trashed_at: trash.get(&id).cloned(),
            available,
        });
    }
    for file in &working {
        if file.available
            && managed_working_copies.contains(&(file.path.clone(), file.hash.clone()))
        {
            continue;
        }
        entries.push(Entry {
            id: format!("external:{}", file.path),
            name: file.path.rsplit('/').next().unwrap_or("").into(),
            path: file.path.clone(),
            mime: "application/octet-stream".into(),
            size: file.size,
            hash: file.hash.clone(),
            state: "external".into(),
            source: "external".into(),
            refs: BTreeMap::new(),
            reasons: Vec::new(),
            checkpoint_ids: Vec::new(),
            checkpoint_revisions: Vec::new(),
            retired_note_ids: Vec::new(),
            trashed_at: None,
            available: file.available,
        });
    }
    for file in objects.iter().filter(|f| !managed_paths.contains(&f.path)) {
        entries.push(Entry {
            id: format!("external:{}", file.path),
            name: file.path.rsplit('/').next().unwrap_or("").into(),
            path: file.path.clone(),
            mime: "application/octet-stream".into(),
            size: file.size,
            hash: file.hash.clone(),
            state: "external".into(),
            source: "external".into(),
            refs: BTreeMap::new(),
            reasons: Vec::new(),
            checkpoint_ids: Vec::new(),
            checkpoint_revisions: Vec::new(),
            retired_note_ids: Vec::new(),
            trashed_at: None,
            available: file.available,
        });
    }
    let mut unique = BTreeMap::new();
    let mut physical = 0u64;
    for file in objects.iter().chain(&working) {
        if file.available {
            physical += file.size;
            unique.insert(file.hash.clone(), file.size);
            fingerprint.push((file.path.clone(), file.hash.clone()));
        } else {
            fingerprint.push((file.path.clone(), "unavailable".into()));
        }
    }
    let unique_bytes: u64 = unique.values().sum();
    let totals = json!({
        "physicalBytes": physical,
        "uniqueBytes": unique_bytes,
        "duplicateBytes": physical.saturating_sub(unique_bytes),
        "objects": objects.len(),
        "workingFiles": working.len(),
        "unused": entries.iter().filter(|e| e.state == "unused" && e.available).count(),
        "trash": trash.len(),
        "external": entries.iter().filter(|e| e.state == "external").count()
    });
    let inventory_token = files::digest(&serde_json::to_vec(&(
        revision,
        &entries,
        &fingerprint,
        plugin_protection,
    ))?);
    Ok(Inventory {
        revision,
        inventory_token,
        entries,
        totals,
        plugin_protection,
    })
}
pub fn inventory(db: &Connection, root: &Dir) -> Result<Value> {
    Ok(serde_json::to_value(snapshot(db, root)?)?)
}

/// Finish only previously authorized object deletions. A shared path or changed
/// file is retained. A failed unlink remains recorded and can be retried safely.
pub fn recover(db: &Connection, root: &Dir) -> Result<()> {
    let mut stmt = db.prepare("SELECT path,hash,ids FROM attachment_purge ORDER BY path")?;
    let pending = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    if pending.is_empty() {
        return Ok(());
    }
    let mut parsed_pending = Vec::with_capacity(pending.len());
    let mut tracker = RefTracker::new(pending.len());
    for (slot, (path, hash, ids)) in pending.into_iter().enumerate() {
        if path.contains('/')
            || path.contains('\\')
            || path.split('.').next() != Some(&hash)
            || !files::is_sha256_hex(&hash)
        {
            return Err(Error::invalid());
        }
        let removed_ids: Vec<String> = serde_json::from_str(&ids)?;
        tracker.register(slot, path.clone());
        tracker.register(slot, format!("assets/{path}"));
        for id in &removed_ids {
            tracker.register(slot, id.clone());
        }
        parsed_pending.push((path, hash));
    }
    let tables = db_util::existing_tables(db)?;
    collect_refs(db, &tables, &mut tracker, None)?;
    let mut plugin_protection = opaque_plugin_values(db, &tables)?;
    let mut scanned_bytes = 0u64;
    let mut ignored_fingerprint = Vec::new();
    for location in ["notes", "sources", ".repeaty/plugin-data"] {
        let is_plugin_data = location == ".repeaty/plugin-data";
        let category = if is_plugin_data { "plugins" } else { "working" };
        scan_text_refs(
            root,
            location,
            category,
            is_plugin_data,
            &mut tracker,
            &mut ignored_fingerprint,
            &mut plugin_protection,
            &mut scanned_bytes,
            true,
        )?;
    }
    for (slot, (path, hash)) in parsed_pending.into_iter().enumerate() {
        let used: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE path=?1)",
            [&path],
            |r| r.get(0),
        )?;
        let referenced = plugin_protection || tracker.is_referenced(slot);
        if !used && !referenced {
            let media_dir = open_dir(&open_dir(root, ".repeaty")?, "media")?;
            match media_dir.symlink_metadata(&path) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
                Ok(meta) => {
                    if !files::is_cap_reparse_or_symlink(&meta) && meta.is_file() {
                        match files::open_cap_file(&media_dir, Path::new(&path)).and_then(|file| {
                            files::hash_stable_file(file, files::media_size_limit_for_path(&path))
                        }) {
                            Ok((disk_hash, _)) if disk_hash == hash => {
                                match media_dir.remove_file(&path) {
                                    Ok(()) => {}
                                    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                                    Err(e) => return Err(e.into()),
                                }
                            }
                            Ok(_) => {}
                            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                            Err(e) => return Err(e.into()),
                        }
                    }
                }
            }
            if let Ok(assets_dir) = open_dir(root, "assets") {
                match assets_dir.symlink_metadata(&path) {
                    Ok(meta) if !files::is_cap_reparse_or_symlink(&meta) && meta.is_file() => {
                        // Never remove a working copy edited, symlinked, or replaced outside Repeaty.
                        if let Ok((disk_hash, _)) =
                            files::open_cap_file(&assets_dir, Path::new(&path)).and_then(|file| {
                                files::hash_stable_file(
                                    file,
                                    files::media_size_limit_for_path(&path),
                                )
                            })
                            && disk_hash == hash
                        {
                            let _ = assets_dir.remove_file(&path);
                        }
                    }
                    _ => {
                        // Treat missing, symlinked, oversized, or unreadable assets/{path}
                        // as externally modified: skip deletion and clear pending purge.
                    }
                }
            }
        }
        db.execute("DELETE FROM attachment_purge WHERE path=?1", [path])?;
    }
    Ok(())
}
pub fn mutate(db: &mut Connection, root: &Dir, input: Mutation) -> Result<Value> {
    if input.ids.is_empty()
        || input.ids.len() > 500
        || input.ids.iter().collect::<BTreeSet<_>>().len() != input.ids.len()
    {
        return Err(Error::invalid());
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let current = snapshot(&tx, root)?;
    if current.revision != input.expected_revision
        || current.inventory_token != input.inventory_token
    {
        return Err(Error::conflict());
    }
    for id in &input.ids {
        let entry = current
            .entries
            .iter()
            .find(|e| &e.id == id && e.source == "managed")
            .ok_or_else(Error::invalid)?;
        if !entry.available || (input.action != Action::Restore && !entry.refs.is_empty()) {
            return Err(Error::conflict());
        }
        if (input.action == Action::Trash && entry.state != "unused")
            || (input.action != Action::Trash && entry.state != "trash")
        {
            return Err(Error::conflict());
        }
    }
    for id in &input.ids {
        match input.action {
            Action::Trash => {
                tx.execute(
                    "INSERT INTO attachment_trash VALUES(?1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                    [id],
                )?;
            }
            Action::Restore => {
                tx.execute("DELETE FROM attachment_trash WHERE id=?1", [id])?;
            }
            Action::Purge => {
                let path: String =
                    tx.query_row("SELECT path FROM assets WHERE id=?1", [id], |r| r.get(0))?;
                let hash = path.split('.').next().ok_or_else(Error::invalid)?;
                tx.execute("INSERT INTO attachment_purge VALUES(?1,?2,json_array(?3)) ON CONFLICT(path) DO UPDATE SET ids=json_insert(ids,'$[#]',?3)",params![path,hash,id])?;
                tx.execute("DELETE FROM attachment_trash WHERE id=?1", [id])?;
                tx.execute("DELETE FROM assets WHERE id=?1", [id])?;
            }
        }
    }
    // Older clients automatically garbage-collect assets without understanding
    // trash or durable undo protection. Gate them only after a successful write.
    let version: i64 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
    tx.pragma_update(None, "user_version", version.max(12))?;
    tx.commit()?;
    recover(db, root)?;
    inventory(db, root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::MAX_MEDIA;
    use std::fs;
    struct Fixture {
        _temp: tempfile::TempDir,
        root: Dir,
        db: Connection,
    }
    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            for path in [
                ".repeaty/media",
                ".repeaty/plugin-data",
                "assets",
                "notes",
                "sources",
            ] {
                fs::create_dir_all(temp.path().join(path)).unwrap();
            }
            let root = Dir::open_ambient_dir(temp.path(), cap_std::ambient_authority()).unwrap();
            let db = Connection::open_in_memory().unwrap();
            db.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE workspace(id INTEGER PRIMARY KEY,revision INTEGER); INSERT INTO workspace VALUES(1,7); CREATE TABLE assets(id TEXT PRIMARY KEY,mime TEXT,path TEXT,size INTEGER,created INTEGER); CREATE TABLE values_store(namespace TEXT,id TEXT,data TEXT);").unwrap();
            for table in [
                "notes",
                "sources",
                "media",
                "history",
                "retired_notes",
                "retired_records",
                "retired_media",
                "card_drafts",
                "operation_history",
            ] {
                db.execute_batch(&format!("CREATE TABLE {table}(data TEXT)"))
                    .unwrap();
            }
            schema(&db).unwrap();
            Self {
                _temp: temp,
                root,
                db,
            }
        }
        fn asset(&self, id: &str, bytes: &[u8]) -> String {
            let path = format!("{}.png", files::digest(bytes));
            self.root
                .write(format!(".repeaty/media/{path}"), bytes)
                .unwrap();
            self.db
                .execute(
                    "INSERT INTO assets VALUES(?1,'image/png',?2,?3,0)",
                    params![id, path, bytes.len() as i64],
                )
                .unwrap();
            path
        }
        fn perform(&mut self, action: Action, ids: &[&str]) -> Result<Value> {
            let view = snapshot(&self.db, &self.root)?;
            mutate(
                &mut self.db,
                &self.root,
                Mutation {
                    expected_revision: view.revision,
                    inventory_token: view.inventory_token,
                    action,
                    ids: ids.iter().map(|s| s.to_string()).collect(),
                },
            )
        }
    }
    #[test]
    fn protects_current_versions_history_retired_drafts_undo_plugins_and_working_documents() {
        let mut f = Fixture::new();
        for (table, id, data) in [
            ("notes", "active", json!({"frontMedia":["active"]})),
            (
                "sources",
                "version",
                json!({"versions":[{"document":{"originalMediaId":"version"}}]}),
            ),
            ("history", "historic", json!({"frontMedia":["historic"]})),
            ("retired_media", "retired", json!({"id":"retired"})),
            (
                "card_drafts",
                "draft",
                json!({"uploads":[{"meta":{"id":"draft"}}]}),
            ),
            ("operation_history", "undo", json!({"mediaIds":["undo"]})),
        ] {
            f.asset(id, id.as_bytes());
            f.db.execute(
                &format!("INSERT INTO {table} VALUES(?1)"),
                [data.to_string()],
            )
            .unwrap();
        }
        let working = f.asset("working", b"working");
        f.root
            .write(
                "notes/external.md",
                format!("![image](../assets/{working})"),
            )
            .unwrap();
        f.asset("plugin", b"plugin");
        f.db.execute(
            "INSERT INTO values_store VALUES('plugin:demo','state',?1)",
            [json!({"image":"plugin"}).to_string()],
        )
        .unwrap();
        for id in [
            "active", "version", "historic", "retired", "draft", "undo", "plugin", "working",
        ] {
            assert_eq!(
                f.perform(Action::Trash, &[id]).unwrap_err().0,
                "revision-conflict"
            );
        }
        f.asset("unused", b"unused");
        assert!(f.perform(Action::Trash, &["unused"]).is_ok());
    }
    #[test]
    fn shares_physical_objects_and_roundtrips_trash_without_changing_revision_or_identity() {
        let mut f = Fixture::new();
        let path = f.asset("first", b"shared");
        f.asset("second", b"shared");
        f.root.write(format!("assets/{path}"), b"shared").unwrap();
        let view = inventory(&f.db, &f.root).unwrap();
        assert_eq!(view["totals"]["physicalBytes"], 12);
        assert_eq!(view["totals"]["uniqueBytes"], 6);
        assert_eq!(view["totals"]["duplicateBytes"], 6);
        f.perform(Action::Trash, &["first", "second"]).unwrap();
        f.perform(Action::Restore, &["first"]).unwrap();
        assert_eq!(snapshot(&f.db, &f.root).unwrap().revision, 7);
        assert_eq!(
            f.db.query_row("SELECT path FROM assets WHERE id='first'", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            path
        );
        f.perform(Action::Trash, &["first"]).unwrap();
        f.perform(Action::Purge, &["first"]).unwrap();
        assert!(f.root.exists(format!(".repeaty/media/{path}")));
        f.perform(Action::Purge, &["second"]).unwrap();
        assert!(!f.root.exists(format!(".repeaty/media/{path}")));
        assert!(!f.root.exists(format!("assets/{path}")));
    }
    #[test]
    fn preview_detects_new_refs_and_external_writes_even_without_revision_change() {
        let mut f = Fixture::new();
        f.asset("unclaimed", b"original");
        let view = snapshot(&f.db, &f.root).unwrap();
        assert_eq!(
            f.db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        f.db.execute(
            "INSERT INTO card_drafts VALUES(?1)",
            [json!({"mediaId":"unclaimed"}).to_string()],
        )
        .unwrap();
        let request = Mutation {
            expected_revision: 7,
            inventory_token: view.inventory_token,
            action: Action::Trash,
            ids: vec!["unclaimed".into()],
        };
        assert_eq!(
            mutate(&mut f.db, &f.root, request).unwrap_err().0,
            "revision-conflict"
        );
        assert_eq!(
            f.db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            f.db.query_row("SELECT count(*) FROM attachment_trash", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        f.db.execute("DELETE FROM card_drafts", []).unwrap();
        f.perform(Action::Trash, &["unclaimed"]).unwrap();
        assert_eq!(
            f.db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            12
        );
        f.db.execute(
            "INSERT INTO operation_history VALUES(?1)",
            [json!({"mediaIds":["unclaimed"]}).to_string()],
        )
        .unwrap();
        assert!(f.perform(Action::Purge, &["unclaimed"]).is_err());
        assert!(f.perform(Action::Restore, &["unclaimed"]).is_ok());
    }
    #[test]
    fn keeps_external_and_modified_working_files_and_unknown_plugin_data() {
        let mut f = Fixture::new();
        let path = f.asset("orphan", b"accepted");
        f.root
            .write(format!("assets/{path}"), b"external edit")
            .unwrap();
        f.root.write("assets/user.png", b"user original").unwrap();
        let view = inventory(&f.db, &f.root).unwrap();
        assert_eq!(view["totals"]["external"], 2);
        assert!(
            f.perform(Action::Trash, &["external:assets/user.png"])
                .is_err()
        );
        f.root
            .write(".repeaty/plugin-data/custom.dat", b"opaque encoded refs")
            .unwrap();
        assert!(snapshot(&f.db, &f.root).unwrap().plugin_protection);
        assert!(f.perform(Action::Trash, &["orphan"]).is_err());
        f.root
            .remove_file(".repeaty/plugin-data/custom.dat")
            .unwrap();
        f.perform(Action::Trash, &["orphan"]).unwrap();
        f.perform(Action::Purge, &["orphan"]).unwrap();
        assert_eq!(
            f.root.read(format!("assets/{path}")).unwrap(),
            b"external edit"
        );
        assert_eq!(f.root.read("assets/user.png").unwrap(), b"user original");
    }
    #[test]
    fn interrupted_purge_retries_only_unchanged_unshared_objects() {
        let f = Fixture::new();
        let path = f.asset("orphan", b"old");
        f.db.execute(
            "INSERT INTO attachment_purge VALUES(?1,?2,'[\"orphan\"]')",
            params![path, files::digest(b"old")],
        )
        .unwrap();
        f.db.execute("DELETE FROM assets WHERE id='orphan'", [])
            .unwrap();
        f.root.write(format!("assets/{path}"), b"edited").unwrap();
        recover(&f.db, &f.root).unwrap();
        recover(&f.db, &f.root).unwrap();
        assert!(!f.root.exists(format!(".repeaty/media/{path}")));
        assert_eq!(f.root.read(format!("assets/{path}")).unwrap(), b"edited");
    }
    #[test]
    fn recover_skips_oversized_or_symlinked_working_asset_and_clears_pending_purge() {
        let f = Fixture::new();
        // Case 1: oversized working asset (> MAX_MEDIA).
        let huge_path = f.asset("orphan-huge", b"old-huge");
        f.db.execute(
            "INSERT INTO attachment_purge VALUES(?1,?2,'[\"orphan-huge\"]')",
            params![huge_path, files::digest(b"old-huge")],
        )
        .unwrap();
        f.db.execute("DELETE FROM assets WHERE id='orphan-huge'", [])
            .unwrap();
        let huge = fs::File::create(f._temp.path().join("assets").join(&huge_path)).unwrap();
        huge.set_len(MAX_MEDIA as u64 + 1024).unwrap();
        // Case 2: symlinked working asset (Unix).
        #[cfg(unix)]
        let (sym_path, _outside) = {
            let outside = tempfile::tempdir().unwrap();
            let target = outside.path().join("external.png");
            fs::write(&target, b"old-sym").unwrap();
            let sym_path = f.asset("orphan-sym", b"old-sym");
            f.db.execute(
                "INSERT INTO attachment_purge VALUES(?1,?2,'[\"orphan-sym\"]')",
                params![sym_path, files::digest(b"old-sym")],
            )
            .unwrap();
            f.db.execute("DELETE FROM assets WHERE id='orphan-sym'", [])
                .unwrap();
            std::os::unix::fs::symlink(&target, f._temp.path().join("assets").join(&sym_path))
                .unwrap();
            (sym_path, outside)
        };

        recover(&f.db, &f.root).unwrap();
        let remaining: i64 =
            f.db.query_row("SELECT COUNT(*) FROM attachment_purge", [], |r| r.get(0))
                .unwrap();
        assert_eq!(remaining, 0);
        assert!(!f.root.exists(format!(".repeaty/media/{huge_path}")));
        assert!(f._temp.path().join("assets").join(&huge_path).exists());
        #[cfg(unix)]
        {
            assert!(!f.root.exists(format!(".repeaty/media/{sym_path}")));
            assert!(
                f._temp
                    .path()
                    .join("assets")
                    .join(&sym_path)
                    .symlink_metadata()
                    .is_ok()
            );
        }
    }
    #[cfg(unix)]
    #[test]
    fn rejects_linked_directories_and_files_instead_of_traversing_outside() {
        let f = Fixture::new();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.png"), b"secret").unwrap();
        // External symlink/oversized files in assets/ are flagged unavailable without
        // traversing outside or aborting the entire inventory.
        std::os::unix::fs::symlink(outside.path(), f._temp.path().join("assets/linked")).unwrap();
        let huge = fs::File::create(f._temp.path().join("assets/huge.png")).unwrap();
        huge.set_len(MAX_MEDIA as u64 + 1).unwrap();
        let view = inventory(&f.db, &f.root).unwrap();
        let entries = view["entries"].as_array().unwrap();
        assert!(
            !entries
                .iter()
                .any(|e| e["path"].as_str().is_some_and(|p| p.contains("secret.png")))
        );
        assert!(entries.iter().any(|e| {
            e["path"] == "assets/linked" && e["state"] == "external" && e["available"] == false
        }));
        assert!(entries.iter().any(|e| {
            e["path"] == "assets/huge.png" && e["state"] == "external" && e["available"] == false
        }));
        // Managed private storage still strictly rejects symlinks.
        std::os::unix::fs::symlink(outside.path(), f._temp.path().join(".repeaty/media/linked"))
            .unwrap();
        assert_eq!(inventory(&f.db, &f.root).unwrap_err().0, "unsafe-file");
    }

    #[test]
    fn protects_unapplied_sync_events_and_sync_archives_from_purge() {
        let mut f = Fixture::new();
        f.db.execute_batch(
            "CREATE TABLE sync_events(cursor INTEGER PRIMARY KEY, id TEXT, device TEXT, sequence INTEGER, data TEXT);
             CREATE TABLE sync_archives(group_id TEXT, id TEXT, data TEXT);",
        )
        .unwrap();
        f.asset("sync-pending", b"pending-sync-blob");
        f.asset("sync-archived", b"archived-sync-blob");
        f.db.execute(
            "INSERT INTO sync_events VALUES(1,'ev-1','dev-1',1,?1)",
            [json!({"changes":[{"store":"media","after":{"id":"sync-pending"}}]}).to_string()],
        )
        .unwrap();
        f.db.execute(
            "INSERT INTO sync_archives VALUES('grp-1','ar-1',?1)",
            [json!({"mediaId":"sync-archived"}).to_string()],
        )
        .unwrap();

        let view = inventory(&f.db, &f.root).unwrap();
        let entries = view["entries"].as_array().unwrap();
        for id in ["sync-pending", "sync-archived"] {
            let entry = entries.iter().find(|e| e["id"] == id).unwrap();
            assert_eq!(entry["state"], "referenced");
            assert_eq!(entry["refs"]["sync"], 1);
            assert_eq!(
                f.perform(Action::Trash, &[id]).unwrap_err().0,
                "revision-conflict"
            );
        }
    }

    #[test]
    fn recover_rejects_uppercase_hex_in_pending_purge() {
        let f = Fixture::new();
        let upper_hash = files::digest(b"abc").to_uppercase();
        let bad_path = format!("{upper_hash}.png");
        f.db.execute(
            "INSERT INTO attachment_purge VALUES(?1,?2,'[\"id1\"]')",
            params![bad_path, upper_hash],
        )
        .unwrap();
        assert_eq!(recover(&f.db, &f.root).unwrap_err().0, "invalid-data");
    }

    #[test]
    fn streams_binary_inventory_beyond_512_mib_without_hitting_scan_cap() {
        let f = Fixture::new();
        // 9 x 60 MiB sparse PDF files = 540 MiB (> old 512 MiB MAX_SCAN cap).
        let file_size = 60u64 * 1024 * 1024;
        for i in 0..9 {
            let file =
                fs::File::create(f._temp.path().join(format!("assets/doc-{i}.PDF"))).unwrap();
            file.set_len(file_size).unwrap();
        }
        let view = inventory(&f.db, &f.root).unwrap();
        assert_eq!(view["totals"]["workingFiles"], 9);
        assert_eq!(view["totals"]["physicalBytes"], 9 * file_size);
        assert_eq!(view["totals"]["uniqueBytes"], file_size);
    }
}
