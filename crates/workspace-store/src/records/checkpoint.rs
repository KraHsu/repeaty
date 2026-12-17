use super::{Database, STORES, now, revision, valid_id};
use crate::{
    db_util,
    error::{Error, Result},
};
use chrono::{DateTime, Duration, Timelike, Utc};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const REASON_MANUAL: &str = "手动快照";
pub const REASON_SCHEDULED: &str = "定时快照";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointPolicy {
    pub scheduled_interval_minutes: u32,
    pub keep_operation_count: usize,
    pub keep_operation_days: u32,
    pub keep_scheduled_hourly_hours: usize,
    pub keep_scheduled_daily_days: usize,
}

impl Default for CheckpointPolicy {
    fn default() -> Self {
        Self {
            scheduled_interval_minutes: 30,
            keep_operation_count: 20,
            keep_operation_days: 7,
            keep_scheduled_hourly_hours: 24,
            keep_scheduled_daily_days: 7,
        }
    }
}

impl CheckpointPolicy {
    pub fn validate(&self) -> Result<()> {
        if !matches!(self.scheduled_interval_minutes, 0 | 15 | 30 | 60)
            || self.keep_operation_count > 500
            || self.keep_operation_days > 3650
            || self.keep_scheduled_hourly_hours > 168
            || self.keep_scheduled_daily_days > 365
        {
            return Err(Error::invalid());
        }
        Ok(())
    }
}

fn deserialize_nullable_string<'de, D>(
    deserializer: D,
) -> std::result::Result<Option<Option<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointCreate {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointUpdate {
    pub id: String,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    pub label: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable_string")]
    pub note: Option<Option<String>>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckpointPruneRules {
    #[serde(default)]
    pub unpinned_operations: bool,
    #[serde(default)]
    pub older_than_days: Option<u32>,
    #[serde(default)]
    pub keep_recent_scheduled: Option<usize>,
}

#[derive(Clone, Debug)]
struct CheckpointRow {
    id: String,
    revision: i64,
    created_at: String,
    reason: String,
    cards: i64,
    notes: i64,
    sources: i64,
    label: Option<String>,
    note: Option<String>,
    pinned: bool,
    kind: String,
}

fn normalize_text(value: Option<String>, max_chars: usize) -> Result<Option<String>> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_chars {
        return Err(Error::invalid());
    }
    Ok(Some(trimmed.to_owned()))
}

fn classify_reason(reason: &str, force: bool) -> &'static str {
    if reason == REASON_MANUAL {
        "manual"
    } else if reason == REASON_SCHEDULED || reason == "自动备份" {
        "scheduled"
    } else if matches!(
        reason,
        "恢复快照前" | "恢复备份前" | "升级前快照" | "自动化修改前"
    ) {
        "safety"
    } else if force {
        "operation"
    } else {
        "scheduled"
    }
}

fn load_policy(db: &Connection) -> Result<CheckpointPolicy> {
    let raw: Option<String> = db
        .query_row("SELECT data FROM checkpoint_policy WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()?;
    match raw {
        Some(text) => {
            let policy: CheckpointPolicy = serde_json::from_str(&text)?;
            policy.validate()?;
            Ok(policy)
        }
        None => Ok(CheckpointPolicy::default()),
    }
}

fn load_rows(db: &Connection) -> Result<Vec<CheckpointRow>> {
    let mut stmt = db.prepare(
        "SELECT id,revision,created_at,reason,cards,notes,sources,label,note,pinned,kind FROM checkpoints ORDER BY revision DESC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(CheckpointRow {
                id: r.get(0)?,
                revision: r.get(1)?,
                created_at: r.get(2)?,
                reason: r.get(3)?,
                cards: r.get(4)?,
                notes: r.get(5)?,
                sources: r.get(6)?,
                label: r.get(7)?,
                note: r.get(8)?,
                pinned: r.get::<_, i64>(9)? != 0,
                kind: r.get(10)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn history_bytes_by_revision(db: &Connection) -> Result<BTreeMap<i64, u64>> {
    let mut map = BTreeMap::<i64, u64>::new();
    let mut stmt = db.prepare(
        "SELECT revision, COALESCE(SUM(length(CAST(store AS BLOB)) + length(CAST(id AS BLOB)) + COALESCE(length(CAST(data AS BLOB)), 0)), 0) FROM history GROUP BY revision",
    )?;
    for row in stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)? as u64))
    })? {
        let (rev, bytes) = row?;
        *map.entry(rev).or_insert(0) += bytes;
    }
    if db_util::table_exists(db, "retired_history")? {
        let mut stmt = db.prepare(
            "SELECT revision, COALESCE(SUM(length(CAST(table_name AS BLOB)) + length(CAST(id AS BLOB)) + COALESCE(length(CAST(data AS BLOB)), 0)), 0) FROM retired_history GROUP BY revision",
        )?;
        for row in stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)? as u64))
        })? {
            let (rev, bytes) = row?;
            *map.entry(rev).or_insert(0) += bytes;
        }
    }
    Ok(map)
}

fn checkpoint_row_bytes(row: &CheckpointRow) -> u64 {
    (row.id.len()
        + row.created_at.len()
        + row.reason.len()
        + row.kind.len()
        + row.label.as_deref().map_or(0, str::len)
        + row.note.as_deref().map_or(0, str::len)) as u64
}

fn compute_freed_bytes(
    rows: &[CheckpointRow],
    delete_ids: &HashSet<&str>,
    rev_bytes: &BTreeMap<i64, u64>,
) -> u64 {
    if delete_ids.is_empty() {
        return 0;
    }
    let mut row_bytes = 0u64;
    let mut remaining_min: Option<i64> = None;
    for row in rows {
        if delete_ids.contains(row.id.as_str()) {
            row_bytes = row_bytes.saturating_add(checkpoint_row_bytes(row));
        } else {
            remaining_min = Some(remaining_min.map_or(row.revision, |m| m.min(row.revision)));
        }
    }
    let history_freed: u64 = match remaining_min {
        None => rev_bytes.values().copied().sum(),
        Some(min_rev) => rev_bytes.range(..=min_rev).map(|(_, &bytes)| bytes).sum(),
    };
    row_bytes.saturating_add(history_freed)
}

fn estimated_pinned_bytes(
    row: &CheckpointRow,
    all_rows: &[CheckpointRow],
    rev_bytes: &BTreeMap<i64, u64>,
) -> u64 {
    if !row.pinned {
        return 0;
    }
    let mut has_older = false;
    let mut next_older: Option<i64> = None;
    for other in all_rows {
        if other.id == row.id {
            continue;
        }
        if other.revision < row.revision {
            has_older = true;
            break;
        }
        next_older = Some(next_older.map_or(other.revision, |m| m.min(other.revision)));
    }
    if has_older {
        return 0;
    }
    match next_older {
        None => rev_bytes.values().copied().sum(),
        Some(next_rev) => rev_bytes.range(..=next_rev).map(|(_, &bytes)| bytes).sum(),
    }
}

fn serialize_checkpoint(
    row: &CheckpointRow,
    all_rows: &[CheckpointRow],
    rev_bytes: &BTreeMap<i64, u64>,
) -> Value {
    json!({
        "id": row.id,
        "revision": row.revision,
        "createdAt": row.created_at,
        "reason": row.reason,
        "kind": row.kind,
        "label": row.label,
        "note": row.note,
        "pinned": row.pinned,
        "notes": row.notes,
        "cards": row.cards,
        "sources": row.sources,
        "estimatedPinnedBytes": estimated_pinned_bytes(row, all_rows, rev_bytes),
    })
}

fn truncate_unreachable_history(tx: &Transaction<'_>) -> Result<()> {
    let min_rev: Option<i64> =
        tx.query_row("SELECT MIN(revision) FROM checkpoints", [], |r| r.get(0))?;
    let has_retired_history = db_util::table_exists(tx, "retired_history")?;
    match min_rev {
        Some(min) => {
            tx.execute("DELETE FROM history WHERE revision <= ?1", [min])?;
            if has_retired_history {
                tx.execute("DELETE FROM retired_history WHERE revision <= ?1", [min])?;
            }
        }
        None => {
            tx.execute("DELETE FROM history", [])?;
            if has_retired_history {
                tx.execute("DELETE FROM retired_history", [])?;
            }
        }
    }
    Ok(())
}

fn apply_retention(
    tx: &Transaction<'_>,
    policy: &CheckpointPolicy,
    now_time: DateTime<Utc>,
) -> Result<usize> {
    let rows = load_rows(tx)?;
    let mut keep = HashSet::<String>::new();
    let mut op_kept = 0usize;
    let mut safety_kept = 0usize;
    let mut hourly_buckets = HashSet::<String>::new();
    let mut daily_buckets = HashSet::<String>::new();

    for row in &rows {
        if row.pinned || row.kind == "manual" {
            keep.insert(row.id.clone());
            continue;
        }
        let Ok(parsed) = DateTime::parse_from_rfc3339(&row.created_at) else {
            keep.insert(row.id.clone());
            continue;
        };
        let time = parsed.with_timezone(&Utc);
        let age = now_time.signed_duration_since(time);
        match row.kind.as_str() {
            "operation" => {
                let within_days = policy.keep_operation_days > 0
                    && (time > now_time
                        || age <= Duration::days(i64::from(policy.keep_operation_days)));
                if op_kept < policy.keep_operation_count && within_days {
                    keep.insert(row.id.clone());
                    op_kept += 1;
                }
            }
            "safety" => {
                let safety_cap = policy.keep_operation_count.min(10);
                let within_days = policy.keep_operation_days > 0
                    && (time > now_time
                        || age <= Duration::days(i64::from(policy.keep_operation_days)));
                if safety_kept < safety_cap && within_days {
                    keep.insert(row.id.clone());
                    safety_kept += 1;
                }
            }
            _ => {
                if time > now_time {
                    keep.insert(row.id.clone());
                    continue;
                }
                let hour_key = format!("{}-{}", time.date_naive(), time.hour());
                let day_key = time.date_naive().to_string();
                let within_hourly = policy.keep_scheduled_hourly_hours > 0
                    && age <= Duration::hours(policy.keep_scheduled_hourly_hours as i64);
                let mut retain = false;
                if within_hourly && age < Duration::hours(1) {
                    retain = true;
                    if hourly_buckets.len() < policy.keep_scheduled_hourly_hours {
                        hourly_buckets.insert(hour_key);
                    }
                    if daily_buckets.len() < policy.keep_scheduled_daily_days {
                        daily_buckets.insert(day_key);
                    }
                } else {
                    if within_hourly
                        && hourly_buckets.len() < policy.keep_scheduled_hourly_hours
                        && hourly_buckets.insert(hour_key)
                    {
                        retain = true;
                    }
                    if daily_buckets.len() < policy.keep_scheduled_daily_days
                        && daily_buckets.insert(day_key)
                    {
                        retain = true;
                    }
                }
                if retain {
                    keep.insert(row.id.clone());
                }
            }
        }
    }

    let mut deleted = 0usize;
    for row in &rows {
        if !keep.contains(&row.id) {
            deleted += tx.execute("DELETE FROM checkpoints WHERE id=?1", [&row.id])?;
        }
    }
    truncate_unreachable_history(tx)?;
    Ok(deleted)
}

fn truncate_preview(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let preview: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{preview}…")
    } else {
        preview
    }
}

fn reconstruct_library(tx: &Transaction<'_>, target: i64) -> Result<Value> {
    let mut library = json!({"version": 19});
    for store in STORES {
        let mut rows = BTreeMap::<String, (i64, Value)>::new();
        let mut stmt = tx.prepare(&format!("SELECT id,position,data FROM {store}"))?;
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })? {
            let (id, pos, data) = row?;
            rows.insert(id, (pos, serde_json::from_str(&data)?));
        }
        let mut history = tx.prepare(
            "SELECT id,position,data FROM history WHERE store=?1 AND revision>?2 ORDER BY revision DESC",
        )?;
        for row in history.query_map(params![store, target], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })? {
            let (id, pos, data) = row?;
            if let (Some(pos), Some(data)) = (pos, data) {
                rows.insert(id, (pos, serde_json::from_str(&data)?));
            } else {
                rows.remove(&id);
            }
        }
        let mut values: Vec<_> = rows.into_values().collect();
        values.sort_by_key(|(position, _)| *position);
        library[store] = Value::Array(values.into_iter().map(|(_, data)| data).collect());
    }
    Ok(library)
}

fn library_counts(library: &Value) -> Value {
    let len = |store: &str| {
        library[store]
            .as_array()
            .map(|items| items.len() as u64)
            .unwrap_or(0)
    };
    json!({
        "decks": len("decks"),
        "notes": len("notes"),
        "cards": len("cards"),
        "sources": len("sources"),
        "reviews": len("reviews"),
    })
}

impl Database {
    pub(super) fn checkpoint(tx: &Transaction<'_>, reason: &str, force: bool) -> Result<()> {
        let policy = load_policy(tx)?;
        let rev = revision(tx)?;
        let notes: i64 = tx.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let sources: i64 = tx.query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0))?;
        if !force {
            if notes == 0 && sources == 0 {
                return Ok(());
            }
            if policy.scheduled_interval_minutes == 0 {
                return Ok(());
            }
            let latest: Option<String> = tx
                .query_row(
                    "SELECT created_at FROM checkpoints ORDER BY revision DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            if latest
                .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                .is_some_and(|time| {
                    (Utc::now() - time.with_timezone(&Utc))
                        < Duration::minutes(i64::from(policy.scheduled_interval_minutes))
                })
            {
                return Ok(());
            }
        }
        let kind = classify_reason(reason, force);
        let cards: i64 = tx.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get(0))?;
        tx.execute(
            "INSERT OR IGNORE INTO checkpoints(id,revision,created_at,reason,cards,notes,label,note,pinned,kind,sources) VALUES(?1,?2,?3,?4,?5,?6,NULL,NULL,0,?7,?8)",
            params![
                uuid::Uuid::new_v4().to_string(),
                rev,
                now(),
                reason,
                cards,
                notes,
                kind,
                sources
            ],
        )?;
        apply_retention(tx, &policy, Utc::now())?;
        Ok(())
    }

    pub fn backup_now(&mut self, force: bool) -> Result<()> {
        let tx = self.connection.transaction()?;
        Self::checkpoint(
            &tx,
            if force {
                REASON_MANUAL
            } else {
                REASON_SCHEDULED
            },
            force,
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn checkpoint_create(&mut self, input: CheckpointCreate) -> Result<Value> {
        let label = normalize_text(input.label, 120)?;
        let note = normalize_text(input.note, 1000)?;
        let tx = self.connection.transaction()?;
        let rev = revision(&tx)?;
        let existing_id: Option<String> = tx
            .query_row("SELECT id FROM checkpoints WHERE revision=?1", [rev], |r| {
                r.get(0)
            })
            .optional()?;
        let (created, id) = if let Some(id) = existing_id {
            (false, id)
        } else {
            let cards: i64 = tx.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get(0))?;
            let notes: i64 = tx.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
            let sources: i64 = tx.query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0))?;
            let id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO checkpoints(id,revision,created_at,reason,cards,notes,label,note,pinned,kind,sources) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'manual',?10)",
                params![
                    id,
                    rev,
                    now(),
                    REASON_MANUAL,
                    cards,
                    notes,
                    label,
                    note,
                    i64::from(input.pinned),
                    sources
                ],
            )?;
            let policy = load_policy(&tx)?;
            apply_retention(&tx, &policy, Utc::now())?;
            (true, id)
        };
        let rows = load_rows(&tx)?;
        let rev_bytes = history_bytes_by_revision(&tx)?;
        let row = rows
            .iter()
            .find(|r| r.id == id)
            .ok_or_else(Error::missing)?;
        let checkpoint = serialize_checkpoint(row, &rows, &rev_bytes);
        tx.commit()?;
        Ok(json!({
            "created": created,
            "checkpoint": checkpoint,
        }))
    }

    pub fn backups(&self) -> Result<Value> {
        let rows = load_rows(&self.connection)?;
        let rev_bytes = history_bytes_by_revision(&self.connection)?;
        let items = rows
            .iter()
            .map(|row| serialize_checkpoint(row, &rows, &rev_bytes))
            .collect();
        Ok(Value::Array(items))
    }

    pub fn checkpoint_list(&self) -> Result<Value> {
        let rows = load_rows(&self.connection)?;
        let rev_bytes = history_bytes_by_revision(&self.connection)?;
        let policy = load_policy(&self.connection)?;
        let total_history_bytes: u64 = rev_bytes.values().copied().sum();
        let checkpoints: Vec<Value> = rows
            .iter()
            .map(|row| serialize_checkpoint(row, &rows, &rev_bytes))
            .collect();
        Ok(json!({
            "checkpoints": checkpoints,
            "totalHistoryBytes": total_history_bytes,
            "policy": policy,
        }))
    }

    pub fn checkpoint_meta(&self, id: &str) -> Result<Value> {
        let rows = load_rows(&self.connection)?;
        let rev_bytes = history_bytes_by_revision(&self.connection)?;
        let row = rows
            .iter()
            .find(|r| r.id == id)
            .ok_or_else(Error::missing)?;
        Ok(serialize_checkpoint(row, &rows, &rev_bytes))
    }

    pub fn checkpoint_update(&mut self, input: CheckpointUpdate) -> Result<Value> {
        if !valid_id(&input.id)
            || (input.label.is_none() && input.note.is_none() && input.pinned.is_none())
        {
            return Err(Error::invalid());
        }
        let next_label = match input.label {
            Some(value) => Some(normalize_text(value, 120)?),
            None => None,
        };
        let next_note = match input.note {
            Some(value) => Some(normalize_text(value, 1000)?),
            None => None,
        };
        let tx = self.connection.transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM checkpoints WHERE id=?1)",
            [&input.id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(Error::missing());
        }
        if let Some(label) = next_label {
            tx.execute(
                "UPDATE checkpoints SET label=?1 WHERE id=?2",
                params![label, input.id],
            )?;
        }
        if let Some(note) = next_note {
            tx.execute(
                "UPDATE checkpoints SET note=?1 WHERE id=?2",
                params![note, input.id],
            )?;
        }
        if let Some(pinned) = input.pinned {
            tx.execute(
                "UPDATE checkpoints SET pinned=?1 WHERE id=?2",
                params![i64::from(pinned), input.id],
            )?;
        }
        let rows = load_rows(&tx)?;
        let rev_bytes = history_bytes_by_revision(&tx)?;
        let row = rows
            .iter()
            .find(|r| r.id == input.id)
            .ok_or_else(Error::missing)?;
        let updated = serialize_checkpoint(row, &rows, &rev_bytes);
        tx.commit()?;
        Ok(updated)
    }

    pub fn checkpoint_delete(&mut self, ids: &[String]) -> Result<Value> {
        if ids.is_empty()
            || ids.len() > 500
            || ids.iter().any(|id| !valid_id(id))
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err(Error::invalid());
        }
        let tx = self.connection.transaction()?;
        let rows = load_rows(&tx)?;
        let rev_bytes = history_bytes_by_revision(&tx)?;
        let requested: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let existing: HashSet<&str> = rows
            .iter()
            .filter(|row| requested.contains(row.id.as_str()))
            .map(|row| row.id.as_str())
            .collect();
        let freed_bytes = compute_freed_bytes(&rows, &existing, &rev_bytes);
        let mut deleted = 0usize;
        for id in &existing {
            deleted += tx.execute("DELETE FROM checkpoints WHERE id=?1", [*id])?;
        }
        if deleted > 0 {
            truncate_unreachable_history(&tx)?;
        }
        tx.commit()?;
        Ok(json!({
            "deleted": deleted,
            "freedBytes": freed_bytes,
        }))
    }

    pub fn checkpoint_prune(
        &mut self,
        rules: &CheckpointPruneRules,
        dry_run: bool,
    ) -> Result<Value> {
        self.checkpoint_prune_at(rules, dry_run, Utc::now())
    }

    pub(crate) fn checkpoint_prune_at(
        &mut self,
        rules: &CheckpointPruneRules,
        dry_run: bool,
        now_time: DateTime<Utc>,
    ) -> Result<Value> {
        if rules
            .older_than_days
            .is_some_and(|days| !(1..=3650).contains(&days))
            || rules.keep_recent_scheduled.is_some_and(|n| n > 1000)
        {
            return Err(Error::invalid());
        }
        let tx = self.connection.transaction()?;
        let rows = load_rows(&tx)?;
        let rev_bytes = history_bytes_by_revision(&tx)?;
        let mut matched = HashSet::<String>::new();
        let mut scheduled_seen = 0usize;
        for row in &rows {
            if row.pinned {
                continue;
            }
            if rules.unpinned_operations && row.kind == "operation" {
                matched.insert(row.id.clone());
            }
            if let Some(days) = rules.older_than_days
                && let Ok(parsed) = DateTime::parse_from_rfc3339(&row.created_at)
                && now_time.signed_duration_since(parsed.with_timezone(&Utc))
                    > Duration::days(i64::from(days))
            {
                matched.insert(row.id.clone());
            }
            if let Some(keep_n) = rules.keep_recent_scheduled
                && row.kind == "scheduled"
            {
                if scheduled_seen >= keep_n {
                    matched.insert(row.id.clone());
                }
                scheduled_seen += 1;
            }
        }
        let ordered_ids: Vec<String> = rows
            .iter()
            .filter(|row| matched.contains(&row.id))
            .map(|row| row.id.clone())
            .collect();
        let delete_refs: HashSet<&str> = ordered_ids.iter().map(String::as_str).collect();
        let freed_bytes = compute_freed_bytes(&rows, &delete_refs, &rev_bytes);
        if !dry_run && !ordered_ids.is_empty() {
            for id in &ordered_ids {
                tx.execute("DELETE FROM checkpoints WHERE id=?1", [id])?;
            }
            truncate_unreachable_history(&tx)?;
        }
        tx.commit()?;
        Ok(json!({
            "ids": ordered_ids,
            "deleted": ordered_ids.len(),
            "freedBytes": freed_bytes,
            "dryRun": dry_run,
        }))
    }

    pub fn checkpoint_policy_get(&self) -> Result<Value> {
        Ok(serde_json::to_value(load_policy(&self.connection)?)?)
    }

    pub fn checkpoint_policy_set(&mut self, policy: CheckpointPolicy) -> Result<Value> {
        policy.validate()?;
        let tx = self.connection.transaction()?;
        tx.execute(
            "INSERT INTO checkpoint_policy(id,data) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            [serde_json::to_string(&policy)?],
        )?;
        tx.commit()?;
        Ok(serde_json::to_value(policy)?)
    }

    pub fn backup(&self, id: &str) -> Result<Value> {
        let tx = self.connection.unchecked_transaction()?;
        let target: i64 = tx
            .query_row("SELECT revision FROM checkpoints WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or_else(Error::missing)?;
        let library = reconstruct_library(&tx, target)?;
        tx.commit()?;
        Ok(library)
    }

    pub fn checkpoint_diff(&self, id: &str, offset: usize, limit: usize) -> Result<Value> {
        if offset > 1_000_000 || !(1..=200).contains(&limit) {
            return Err(Error::invalid());
        }
        let tx = self.connection.unchecked_transaction()?;
        let target: i64 = tx
            .query_row("SELECT revision FROM checkpoints WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or_else(Error::missing)?;
        let snapshot = reconstruct_library(&tx, target)?;
        let current = Self::library_history(&tx, true)?;
        tx.commit()?;

        let snapshot_counts = library_counts(&snapshot);
        let current_counts = library_counts(&current);

        let snap_notes: HashMap<&str, &Value> = snapshot["notes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|note| note["id"].as_str().map(|id| (id, note)))
            .collect();
        let curr_notes: HashMap<&str, &Value> = current["notes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|note| note["id"].as_str().map(|id| (id, note)))
            .collect();

        enum DiffKind {
            Modified,
            Added,
            Removed,
        }
        let mut modified = Vec::<(String, String, Value)>::new();
        let mut added = Vec::<(String, String, Value)>::new();
        let mut removed = Vec::<(String, String, Value)>::new();

        const COMPARE_FIELDS: &[&str] = &[
            "deckId",
            "type",
            "format",
            "front",
            "back",
            "tags",
            "frontMedia",
            "backMedia",
            "inlineMedia",
            "excerpt",
            "plugin",
            "studyPriority",
        ];

        for (&note_id, &curr) in &curr_notes {
            let updated_at = curr["updatedAt"].as_str().unwrap_or("").to_owned();
            if let Some(&snap) = snap_notes.get(note_id) {
                let changed_fields: Vec<&str> = COMPARE_FIELDS
                    .iter()
                    .copied()
                    .filter(|field| snap[*field] != curr[*field])
                    .collect();
                if !changed_fields.is_empty() {
                    modified.push((
                        updated_at.clone(),
                        note_id.to_owned(),
                        json!({
                            "id": note_id,
                            "deckId": curr["deckId"].as_str().unwrap_or(""),
                            "front": truncate_preview(curr["front"].as_str().unwrap_or(""), 240),
                            "back": truncate_preview(curr["back"].as_str().unwrap_or(""), 240),
                            "beforeFront": truncate_preview(snap["front"].as_str().unwrap_or(""), 240),
                            "afterFront": truncate_preview(curr["front"].as_str().unwrap_or(""), 240),
                            "updatedAt": updated_at,
                            "changedFields": changed_fields,
                        }),
                    ));
                }
            } else {
                added.push((
                    updated_at.clone(),
                    note_id.to_owned(),
                    json!({
                        "id": note_id,
                        "deckId": curr["deckId"].as_str().unwrap_or(""),
                        "front": truncate_preview(curr["front"].as_str().unwrap_or(""), 240),
                        "back": truncate_preview(curr["back"].as_str().unwrap_or(""), 240),
                        "updatedAt": updated_at,
                    }),
                ));
            }
        }
        for (&note_id, &snap) in &snap_notes {
            if !curr_notes.contains_key(note_id) {
                let updated_at = snap["updatedAt"].as_str().unwrap_or("").to_owned();
                removed.push((
                    updated_at.clone(),
                    note_id.to_owned(),
                    json!({
                        "id": note_id,
                        "deckId": snap["deckId"].as_str().unwrap_or(""),
                        "front": truncate_preview(snap["front"].as_str().unwrap_or(""), 240),
                        "back": truncate_preview(snap["back"].as_str().unwrap_or(""), 240),
                        "updatedAt": updated_at,
                    }),
                ));
            }
        }
        let sort_entries = |items: &mut Vec<(String, String, Value)>| {
            items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        };
        sort_entries(&mut modified);
        sort_entries(&mut added);
        sort_entries(&mut removed);

        let modified_count = modified.len();
        let added_count = added.len();
        let removed_count = removed.len();
        let total_changed = modified_count + added_count + removed_count;

        let mut page_modified = Vec::new();
        let mut page_added = Vec::new();
        let mut page_removed = Vec::new();
        let combined = modified
            .into_iter()
            .map(|(_, _, v)| (DiffKind::Modified, v))
            .chain(added.into_iter().map(|(_, _, v)| (DiffKind::Added, v)))
            .chain(removed.into_iter().map(|(_, _, v)| (DiffKind::Removed, v)));
        let mut taken = 0usize;
        for (kind, item) in combined.skip(offset).take(limit) {
            taken += 1;
            match kind {
                DiffKind::Modified => page_modified.push(item),
                DiffKind::Added => page_added.push(item),
                DiffKind::Removed => page_removed.push(item),
            }
        }
        let has_more = offset.saturating_add(taken) < total_changed;
        Ok(json!({
            "snapshotCounts": snapshot_counts,
            "currentCounts": current_counts,
            "addedNotes": page_added,
            "removedNotes": page_removed,
            "modifiedNotes": page_modified,
            "totalChanged": total_changed,
            "addedCount": added_count,
            "removedCount": removed_count,
            "modifiedCount": modified_count,
            "hasMore": has_more,
        }))
    }

    pub fn storage_breakdown(&self) -> Result<Value> {
        let db = &self.connection;
        let pages: i64 = db.pragma_query_value(None, "page_count", |r| r.get(0))?;
        let page_size: i64 = db.pragma_query_value(None, "page_size", |r| r.get(0))?;
        let db_bytes = pages.saturating_mul(page_size).max(0) as u64;
        let history_bytes: u64 = history_bytes_by_revision(db)?.values().copied().sum();
        let has_trash = db_util::table_exists(db, "attachment_trash")?;
        let trash_bytes: u64 = if has_trash {
            db.query_row(
                "SELECT COALESCE(SUM(a.size), 0) FROM assets a JOIN attachment_trash t ON t.id = a.id",
                [],
                |r| r.get::<_, i64>(0),
            )?
            .max(0) as u64
        } else {
            0
        };
        let attachments_bytes: u64 = if has_trash {
            db.query_row(
                "SELECT COALESCE(SUM(size), 0) FROM (SELECT path, MAX(size) AS size FROM assets WHERE id NOT IN (SELECT id FROM attachment_trash) GROUP BY path)",
                [],
                |r| r.get::<_, i64>(0),
            )?
            .max(0) as u64
        } else {
            db.query_row(
                "SELECT COALESCE(SUM(size), 0) FROM (SELECT path, MAX(size) AS size FROM assets GROUP BY path)",
                [],
                |r| r.get::<_, i64>(0),
            )?
            .max(0) as u64
        };
        let mut retired_bytes = 0u64;
        for (table, expr) in [
            (
                "retired_notes",
                "length(CAST(id AS BLOB)) + length(CAST(data AS BLOB)) + length(CAST(retired_at AS BLOB))",
            ),
            (
                "retired_cards",
                "length(CAST(id AS BLOB)) + length(CAST(note_id AS BLOB)) + length(CAST(variant AS BLOB)) + length(CAST(data AS BLOB)) + length(CAST(retired_at AS BLOB))",
            ),
            (
                "retired_records",
                "length(CAST(store AS BLOB)) + length(CAST(id AS BLOB)) + length(CAST(card_id AS BLOB)) + length(CAST(data AS BLOB))",
            ),
            (
                "retired_media",
                "length(CAST(id AS BLOB)) + length(CAST(data AS BLOB))",
            ),
            (
                "retired_documents",
                "length(CAST(id AS BLOB)) + length(CAST(path AS BLOB)) + length(CAST(hash AS BLOB))",
            ),
        ] {
            if db_util::table_exists(db, table)? {
                let bytes: i64 = db.query_row(
                    &format!("SELECT COALESCE(SUM({expr}), 0) FROM {table}"),
                    [],
                    |r| r.get(0),
                )?;
                retired_bytes = retired_bytes.saturating_add(bytes.max(0) as u64);
            }
        }
        Ok(json!({
            "dbBytes": db_bytes,
            "historyBytes": history_bytes,
            "attachmentsBytes": attachments_bytes,
            "retiredBytes": retired_bytes,
            "trashBytes": trash_bytes,
        }))
    }
}
