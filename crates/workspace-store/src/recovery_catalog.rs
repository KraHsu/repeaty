//! Device-local backup destinations and retention. Never included in portable workspaces.
use crate::{
    backup::Summary,
    error::{Error, Result},
    sessions::Sessions,
};
use chrono::{DateTime, Datelike, Timelike, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub enabled: bool,
    pub interval_minutes: u32,
    pub hourly: usize,
    pub daily: usize,
    pub weekly: usize,
    pub monthly: usize,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_minutes: 60,
            hourly: 24,
            daily: 7,
            weekly: 4,
            monthly: 12,
        }
    }
}
impl Policy {
    pub fn validate(&self) -> Result<()> {
        if !(15..=10080).contains(&self.interval_minutes)
            || [self.hourly, self.daily, self.weekly, self.monthly]
                .iter()
                .any(|n| *n > 1000)
        {
            return Err(Error::invalid());
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
    pub policy: Policy,
    pub targets: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TargetRun {
    pub attempted_at: i64,
    pub succeeded_at: Option<i64>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupCounts {
    pub notes: u64,
    pub cards: u64,
    pub sources: u64,
    pub reviews: u64,
}
impl BackupCounts {
    pub fn from_map(counts: &BTreeMap<String, u64>) -> Self {
        Self {
            notes: counts.get("notes").copied().unwrap_or(0),
            cards: counts.get("cards").copied().unwrap_or(0),
            sources: counts.get("sources").copied().unwrap_or(0),
            reviews: counts.get("reviews").copied().unwrap_or(0),
        }
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub summary: Summary,
    pub target_index: usize,
    pub target: String,
    pub pinned: bool,
    pub label: Option<String>,
    pub counts: BackupCounts,
}
#[derive(Clone, Debug)]
pub struct PruneOutcome {
    pub entries: Vec<Summary>,
    pub freed_bytes: u64,
    pub dry_run: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetResult {
    pub target: String,
    pub backup: Option<Summary>,
    pub error: Option<String>,
    pub pruned: usize,
}
#[derive(Clone, Debug)]
pub struct PreparedTarget {
    pub target: String,
    pub directory: PathBuf,
    pub output: PathBuf,
    pub policy: Policy,
    pub attempted_at: i64,
}
pub struct Catalog {
    db: Connection,
}
impl Catalog {
    pub fn open(directory: &Path) -> Result<Self> {
        let db = Connection::open(directory.join("workspace-backups.sqlite3"))?;
        db.execute_batch(
            "PRAGMA busy_timeout = 5000;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = FULL;
            CREATE TABLE IF NOT EXISTS configuration (workspace TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS runs (workspace TEXT NOT NULL, target TEXT NOT NULL, attempted INTEGER NOT NULL, succeeded INTEGER, PRIMARY KEY(workspace,target));
            CREATE TABLE IF NOT EXISTS backup_metadata (workspace TEXT NOT NULL, backup_id TEXT NOT NULL, label TEXT, pinned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(workspace, backup_id));",
        )?;
        Ok(Self { db })
    }
    pub fn configuration(&self, id: &str) -> Result<Configuration> {
        let raw: Option<String> = self
            .db
            .query_row(
                "SELECT value FROM configuration WHERE workspace=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        raw.map(|v| serde_json::from_str(&v).map_err(Into::into))
            .unwrap_or_else(|| Ok(Configuration::default()))
    }
    pub fn set_policy(&self, id: &str, policy: Policy) -> Result<Configuration> {
        policy.validate()?;
        let mut config = self.configuration(id)?;
        config.policy = policy;
        self.save(id, &config)?;
        Ok(config)
    }
    pub fn target(
        &self,
        id: &str,
        workspace: &Path,
        slot: usize,
        target: Option<&Path>,
    ) -> Result<Configuration> {
        if slot > 1 {
            return Err(Error::invalid());
        }
        let mut config = self.configuration(id)?;
        if let Some(target) = target {
            let root = checked_directory(target)?;
            let workspace = std::fs::canonicalize(workspace)?;
            if root.starts_with(&workspace) || workspace.starts_with(&root) {
                return Err(Error("backup-target-overlap"));
            }
            let root = root.to_string_lossy().into_owned();
            if config
                .targets
                .iter()
                .enumerate()
                .any(|(index, value)| index != slot && value == &root)
            {
                return Err(Error::invalid());
            }
            if slot > config.targets.len() {
                return Err(Error::invalid());
            }
            if slot == config.targets.len() {
                config.targets.push(root);
            } else {
                config.targets[slot] = root;
            }
        } else if slot < config.targets.len() {
            config.targets.remove(slot);
        }
        self.save(id, &config)?;
        Ok(config)
    }
    fn save(&self, id: &str, config: &Configuration) -> Result<()> {
        self.db.execute("INSERT INTO configuration VALUES(?1,?2) ON CONFLICT(workspace) DO UPDATE SET value=excluded.value", params![id, serde_json::to_string(config)?])?;
        Ok(())
    }
    pub fn runs(&self, id: &str) -> Result<BTreeMap<String, TargetRun>> {
        let mut stmt = self.db.prepare(
            "SELECT target, attempted, succeeded FROM runs WHERE workspace=?1 ORDER BY target",
        )?;
        let rows = stmt
            .query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    TargetRun {
                        attempted_at: r.get(1)?,
                        succeeded_at: r.get(2)?,
                    },
                ))
            })?
            .collect::<std::result::Result<BTreeMap<_, _>, _>>()?;
        Ok(rows)
    }
    pub fn metadata(&self, id: &str, backup_id: &str) -> Result<(Option<String>, bool)> {
        let row: Option<(Option<String>, i64)> = self
            .db
            .query_row(
                "SELECT label, pinned FROM backup_metadata WHERE workspace=?1 AND backup_id=?2",
                params![id, backup_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row
            .map(|(label, pinned)| (label, pinned != 0))
            .unwrap_or((None, false)))
    }
    fn all_metadata(&self, id: &str) -> Result<HashMap<String, (Option<String>, bool)>> {
        let mut stmt = self.db.prepare(
            "SELECT backup_id, label, pinned FROM backup_metadata WHERE workspace=?1",
        )?;
        let rows = stmt
            .query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)? != 0),
                ))
            })?
            .collect::<std::result::Result<HashMap<_, _>, _>>()?;
        Ok(rows)
    }
    pub fn resolve_managed_backup(
        &self,
        id: &str,
        archive_path: &Path,
    ) -> Result<(usize, PathBuf, String)> {
        let file_name = archive_path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(Error("unsafe-backup-file"))?
            .to_owned();
        let uuid_part = file_name
            .strip_prefix("backup-")
            .and_then(|s| s.strip_suffix(".repeaty-workspace"))
            .ok_or(Error("unsafe-backup-file"))?;
        if uuid::Uuid::parse_str(uuid_part).is_err() {
            return Err(Error("unsafe-backup-file"));
        }
        let parent = archive_path.parent().ok_or(Error("unsafe-backup-file"))?;
        let canonical_parent = checked_directory(parent).map_err(|_| Error("unsafe-backup-file"))?;
        let file_meta = std::fs::symlink_metadata(archive_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                Error::missing()
            } else {
                Error("unsafe-backup-file")
            }
        })?;
        if !file_meta.is_file() || crate::files::is_reparse_or_symlink(&file_meta) {
            return Err(Error("unsafe-backup-file"));
        }
        let config = self.configuration(id)?;
        for (target_index, target) in config.targets.iter().enumerate() {
            let Ok(managed) = managed_directory(Path::new(target), id, false) else {
                continue;
            };
            if managed == canonical_parent {
                let checked = Sessions::list_backup_summary(archive_path)?;
                if checked.source_workspace_id != id {
                    return Err(Error("unsafe-backup-file"));
                }
                return Ok((target_index, managed, file_name));
            }
        }
        Err(Error("unsafe-backup-file"))
    }
    pub fn set_label(
        &self,
        id: &str,
        summary: &Summary,
        label: Option<String>,
    ) -> Result<(Option<String>, bool)> {
        let normalized = match label {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else if trimmed.chars().count() > 120 {
                    return Err(Error::invalid());
                } else {
                    Some(trimmed.to_owned())
                }
            }
            None => None,
        };
        let _ = self.resolve_managed_backup(id, Path::new(&summary.archive_path))?;
        self.db.execute(
            "INSERT INTO backup_metadata(workspace, backup_id, label, pinned) VALUES(?1,?2,?3,0) ON CONFLICT(workspace, backup_id) DO UPDATE SET label=excluded.label",
            params![id, summary.id, normalized],
        )?;
        self.metadata(id, &summary.id)
    }
    pub fn set_pinned(
        &self,
        id: &str,
        summary: &Summary,
        pinned: bool,
    ) -> Result<(Option<String>, bool)> {
        let _ = self.resolve_managed_backup(id, Path::new(&summary.archive_path))?;
        self.db.execute(
            "INSERT INTO backup_metadata(workspace, backup_id, label, pinned) VALUES(?1,?2,NULL,?3) ON CONFLICT(workspace, backup_id) DO UPDATE SET pinned=excluded.pinned",
            params![id, summary.id, i64::from(pinned)],
        )?;
        self.metadata(id, &summary.id)
    }
    pub fn delete_backup(&self, id: &str, summary: &Summary) -> Result<u64> {
        let (_, managed_dir, file_name) =
            self.resolve_managed_backup(id, Path::new(&summary.archive_path))?;
        let dir = cap_std::fs::Dir::open_ambient_dir(&managed_dir, cap_std::ambient_authority())?;
        let dir_identity = same_file::Handle::from_file(dir.try_clone()?.into_std_file())?;
        let before = crate::files::open_cap_file(&dir, Path::new(&file_name))?;
        let before_meta = before.metadata()?;
        let identity = same_file::Handle::from_file(before)?;
        let listed = Sessions::list_backup_summary(Path::new(&summary.archive_path))?;
        let after = crate::files::open_cap_file(&dir, Path::new(&file_name))?;
        let after_meta = after.metadata()?;
        if checked_directory(&managed_dir)? != managed_dir
            || same_file::Handle::from_path(&managed_dir)? != dir_identity
            || listed.manifest_sha256 != summary.manifest_sha256
            || listed.source_workspace_id != id
            || same_file::Handle::from_file(after)? != identity
            || before_meta.len() != after_meta.len()
            || before_meta.modified().ok() != after_meta.modified().ok()
        {
            return Err(Error("working-file-changed"));
        }
        let freed_bytes = before_meta.len();
        dir.remove_file(&file_name)?;
        self.db.execute(
            "DELETE FROM backup_metadata WHERE workspace=?1 AND backup_id=?2",
            params![id, summary.id],
        )?;
        Ok(freed_bytes)
    }
    pub fn list(&self, id: &str) -> Result<(Vec<Summary>, Vec<TargetResult>)> {
        let (entries, errors) = self.list_enriched(id)?;
        Ok((entries.into_iter().map(|e| e.summary).collect(), errors))
    }
    pub fn list_enriched(&self, id: &str) -> Result<(Vec<CatalogEntry>, Vec<TargetResult>)> {
        let metadata = self.all_metadata(id)?;
        let mut entries = vec![];
        let mut errors = vec![];
        for (target_index, target) in self.configuration(id)?.targets.into_iter().enumerate() {
            match managed_directory(Path::new(&target), id, false).and_then(|p| scan(&p, id)) {
                Ok(found) => {
                    for summary in found {
                        let (label, pinned) = metadata
                            .get(&summary.id)
                            .cloned()
                            .unwrap_or((None, false));
                        let counts = BackupCounts::from_map(&summary.counts);
                        entries.push(CatalogEntry {
                            summary,
                            target_index,
                            target: target.clone(),
                            pinned,
                            label,
                            counts,
                        });
                    }
                }
                Err(error) => errors.push(TargetResult {
                    target,
                    backup: None,
                    error: Some(error.0.into()),
                    pruned: 0,
                }),
            }
        }
        entries.sort_by(|a, b| {
            let pa = DateTime::parse_from_rfc3339(&a.summary.created_at)
                .map(|d| d.with_timezone(&Utc))
                .ok();
            let pb = DateTime::parse_from_rfc3339(&b.summary.created_at)
                .map(|d| d.with_timezone(&Utc))
                .ok();
            pb.cmp(&pa)
                .then_with(|| b.summary.created_at.cmp(&a.summary.created_at))
        });
        Ok((entries, errors))
    }
    pub fn prune(
        &self,
        id: &str,
        target_index: Option<usize>,
        dry_run: bool,
        cancel: &AtomicBool,
    ) -> Result<PruneOutcome> {
        let config = self.configuration(id)?;
        let indices: Vec<usize> = match target_index {
            Some(index) => {
                if index >= config.targets.len() {
                    return Err(Error::invalid());
                }
                vec![index]
            }
            None => (0..config.targets.len()).collect(),
        };
        let metadata = self.all_metadata(id)?;
        let mut matched_entries = Vec::new();
        let mut freed_bytes = 0u64;
        for index in indices {
            if cancel.load(Ordering::Acquire) {
                return Err(Error("backup-cancelled"));
            }
            let target = &config.targets[index];
            let directory = managed_directory(Path::new(target), id, false)?;
            let entries = scan(&directory, id)?;
            if entries.is_empty() {
                continue;
            }
            let times = entries
                .iter()
                .map(|e| {
                    DateTime::parse_from_rfc3339(&e.created_at)
                        .map(|d| d.with_timezone(&Utc))
                        .map_err(|_| Error::invalid())
                })
                .collect::<Result<Vec<_>>>()?;
            let pinned: Vec<bool> = entries
                .iter()
                .map(|e| metadata.get(&e.id).is_some_and(|(_, p)| *p))
                .collect();
            let keep = retained_with_pins(&times, &pinned, &config.policy, Utc::now());
            let candidates: Vec<&Summary> = entries
                .iter()
                .enumerate()
                .filter(|(i, _)| !keep.contains(i))
                .map(|(_, e)| e)
                .collect();
            if candidates.is_empty() {
                continue;
            }
            if dry_run {
                for entry in candidates {
                    let size = std::fs::symlink_metadata(&entry.archive_path)
                        .map(|m| m.len())
                        .unwrap_or(entry.total_bytes);
                    freed_bytes = freed_bytes.saturating_add(size);
                    matched_entries.push(entry.clone());
                }
                continue;
            }
            for keep_index in &keep {
                let entry = &entries[*keep_index];
                let checked =
                    Sessions::inspect_backup_with_cancel(Path::new(&entry.archive_path), cancel)?;
                if !checked.verified
                    || checked.manifest_sha256 != entry.manifest_sha256
                    || checked.source_workspace_id != id
                {
                    return Err(Error("working-file-changed"));
                }
            }
            for entry in candidates {
                if cancel.load(Ordering::Acquire) {
                    return Err(Error("backup-cancelled"));
                }
                let dir_path = checked_directory(&directory)?;
                if dir_path != directory {
                    return Err(Error("working-file-changed"));
                }
                let dir =
                    cap_std::fs::Dir::open_ambient_dir(&dir_path, cap_std::ambient_authority())?;
                let dir_identity =
                    same_file::Handle::from_file(dir.try_clone()?.into_std_file())?;
                let path = Path::new(&entry.archive_path);
                let file_name = path.file_name().ok_or(Error("invalid-path"))?;
                let before = crate::files::open_cap_file(&dir, Path::new(file_name))?;
                let before_metadata = before.metadata()?;
                let identity = same_file::Handle::from_file(before)?;
                let verified = Sessions::inspect_backup_with_cancel(path, cancel)?;
                let after = crate::files::open_cap_file(&dir, Path::new(file_name))?;
                let after_metadata = after.metadata()?;
                if checked_directory(&directory)? != directory
                    || same_file::Handle::from_path(&directory)? != dir_identity
                    || !verified.verified
                    || verified.manifest_sha256 != entry.manifest_sha256
                    || verified.source_workspace_id != id
                    || same_file::Handle::from_file(after)? != identity
                    || before_metadata.len() != after_metadata.len()
                    || before_metadata.modified().ok() != after_metadata.modified().ok()
                {
                    return Err(Error("working-file-changed"));
                }
                if cancel.load(Ordering::Acquire) {
                    return Err(Error("backup-cancelled"));
                }
                dir.remove_file(file_name)?;
                self.db.execute(
                    "DELETE FROM backup_metadata WHERE workspace=?1 AND backup_id=?2",
                    params![id, entry.id],
                )?;
                freed_bytes = freed_bytes.saturating_add(before_metadata.len());
                matched_entries.push(entry.clone());
            }
        }
        Ok(PruneOutcome {
            entries: matched_entries,
            freed_bytes,
            dry_run,
        })
    }
    pub fn due_targets(&self, id: &str, automatic: bool) -> Result<(Policy, Vec<String>, i64)> {
        let config = self.configuration(id)?;
        let now = Utc::now().timestamp();
        if automatic && !config.policy.enabled {
            return Ok((config.policy, vec![], now));
        }
        let mut due = vec![];
        for target in config.targets {
            if automatic {
                let last: Option<(i64, Option<i64>)> = self
                    .db
                    .query_row(
                        "SELECT attempted,succeeded FROM runs WHERE workspace=?1 AND target=?2",
                        params![id, target],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if last.is_some_and(|(attempt, success)| {
                    now.saturating_sub(attempt) < 300
                        || success.is_some_and(|s| {
                            now.saturating_sub(s) < i64::from(config.policy.interval_minutes) * 60
                        })
                }) {
                    continue;
                }
            }
            due.push(target);
        }
        Ok((config.policy, due, now))
    }
    pub fn record_attempt(&self, id: &str, target: &str, now: i64) -> Result<()> {
        self.db.execute(
            "INSERT INTO runs VALUES(?1,?2,?3,NULL) ON CONFLICT(workspace,target) DO UPDATE SET attempted=excluded.attempted",
            params![id, target, now],
        )?;
        Ok(())
    }
    pub fn prepare_target(
        id: &str,
        target: &str,
        policy: &Policy,
        now: i64,
    ) -> Result<PreparedTarget> {
        let directory = managed_directory(Path::new(target), id, true)?;
        let output = directory.join(format!("backup-{}.repeaty-workspace", uuid::Uuid::new_v4()));
        Ok(PreparedTarget {
            target: target.into(),
            directory,
            output,
            policy: policy.clone(),
            attempted_at: now,
        })
    }
    pub fn finalize_target(
        &self,
        id: &str,
        prepared: &PreparedTarget,
        created: &Summary,
        cancel: &AtomicBool,
    ) -> TargetResult {
        let mut result = TargetResult {
            target: prepared.target.clone(),
            backup: None,
            error: None,
            pruned: 0,
        };
        let outcome = (|| -> Result<()> {
            // A failed or interrupted write must never license deletion of older copies.
            let verified = Sessions::inspect_backup_with_cancel(&prepared.output, cancel)?;
            if verified.sha256 != created.sha256 || verified.source_workspace_id != id {
                return Err(Error::invalid());
            }
            result.backup = Some(verified);
            self.db.execute(
                "UPDATE runs SET succeeded=?3 WHERE workspace=?1 AND target=?2",
                params![id, prepared.target, prepared.attempted_at],
            )?;
            if !cancel.load(Ordering::Acquire) {
                let entries = scan(&prepared.directory, id)?;
                let metadata = self.all_metadata(id)?;
                let times = entries
                    .iter()
                    .map(|e| {
                        DateTime::parse_from_rfc3339(&e.created_at)
                            .map(|d| d.with_timezone(&Utc))
                            .map_err(|_| Error::invalid())
                    })
                    .collect::<Result<Vec<_>>>()?;
                let pinned: Vec<bool> = entries
                    .iter()
                    .map(|e| metadata.get(&e.id).is_some_and(|(_, p)| *p))
                    .collect();
                let keep = retained_with_pins(&times, &pinned, &prepared.policy, Utc::now());
                // Header-only metadata cannot make a damaged representative
                // displace a healthy older copy in the same retention tier.
                // Verify every kept representative before deleting any candidate.
                for index in &keep {
                    let entry = &entries[*index];
                    let checked = Sessions::inspect_backup_with_cancel(
                        Path::new(&entry.archive_path),
                        cancel,
                    )?;
                    if !checked.verified
                        || checked.manifest_sha256 != entry.manifest_sha256
                        || checked.source_workspace_id != id
                    {
                        return Err(Error("working-file-changed"));
                    }
                }
                for (index, entry) in entries.iter().enumerate() {
                    if keep.contains(&index)
                        || entry.archive_path == prepared.output.to_string_lossy()
                        || cancel.load(Ordering::Acquire)
                    {
                        continue;
                    }
                    let dir_path = checked_directory(&prepared.directory)?;
                    if dir_path != prepared.directory {
                        return Err(Error("working-file-changed"));
                    }
                    let dir = cap_std::fs::Dir::open_ambient_dir(
                        &dir_path,
                        cap_std::ambient_authority(),
                    )?;
                    let dir_identity =
                        same_file::Handle::from_file(dir.try_clone()?.into_std_file())?;
                    let path = Path::new(&entry.archive_path);
                    let file_name = path.file_name().ok_or(Error("invalid-path"))?;
                    // Listing reads headers only. A candidate must pass a complete
                    // inspection before deletion, and must still be the same file.
                    let before = crate::files::open_cap_file(&dir, Path::new(file_name))?;
                    let before_metadata = before.metadata()?;
                    let identity = same_file::Handle::from_file(before)?;
                    let verified = Sessions::inspect_backup_with_cancel(path, cancel)?;
                    let after = crate::files::open_cap_file(&dir, Path::new(file_name))?;
                    let after_metadata = after.metadata()?;
                    if checked_directory(&prepared.directory)? != prepared.directory
                        || same_file::Handle::from_path(&prepared.directory)? != dir_identity
                        || !verified.verified
                        || verified.manifest_sha256 != entry.manifest_sha256
                        || verified.source_workspace_id != id
                        || same_file::Handle::from_file(after)? != identity
                        || before_metadata.len() != after_metadata.len()
                        || before_metadata.modified().ok() != after_metadata.modified().ok()
                    {
                        return Err(Error("working-file-changed"));
                    }
                    if cancel.load(Ordering::Acquire) {
                        return Err(Error("backup-cancelled"));
                    }
                    dir.remove_file(file_name)?;
                    self.db.execute(
                        "DELETE FROM backup_metadata WHERE workspace=?1 AND backup_id=?2",
                        params![id, entry.id],
                    )?;
                    result.pruned += 1;
                }
            }
            Ok(())
        })();
        if let Err(error) = outcome {
            result.error = Some(error.0.into());
        }
        result
    }
    pub fn run(
        &self,
        sessions: &Sessions,
        token: &str,
        id: &str,
        automatic: bool,
        cancel: &AtomicBool,
    ) -> Result<Vec<TargetResult>> {
        let (policy, targets, now) = self.due_targets(id, automatic)?;
        let mut results = vec![];
        for target in targets {
            if cancel.load(Ordering::Acquire) {
                return Err(Error("backup-cancelled"));
            }
            self.record_attempt(id, &target, now)?;
            let prepared = match Self::prepare_target(id, &target, &policy, now) {
                Ok(prepared) => prepared,
                Err(error) => {
                    results.push(TargetResult {
                        target,
                        backup: None,
                        error: Some(error.0.into()),
                        pruned: 0,
                    });
                    continue;
                }
            };
            let created = match sessions.backup_with_cancel(token, &prepared.output, cancel) {
                Ok(created) => created,
                Err(error) => {
                    results.push(TargetResult {
                        target,
                        backup: None,
                        error: Some(error.0.into()),
                        pruned: 0,
                    });
                    continue;
                }
            };
            results.push(self.finalize_target(id, &prepared, &created, cancel));
        }
        Ok(results)
    }
}

fn checked_directory(path: &Path) -> Result<PathBuf> {
    let meta = std::fs::symlink_metadata(path)?;
    if !meta.is_dir() || crate::files::is_reparse_or_symlink(&meta) {
        return Err(Error("unsafe-file"));
    }
    Ok(std::fs::canonicalize(path)?)
}
fn managed_directory(root: &Path, id: &str, create: bool) -> Result<PathBuf> {
    uuid::Uuid::parse_str(id).map_err(|_| Error::invalid())?;
    let root = checked_directory(root)?;
    let directory = root.join(format!("repeaty-{id}"));
    if create {
        match crate::files::create_private_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
    }
    if !create && !directory.try_exists()? {
        return Ok(directory);
    }
    checked_directory(&directory)
}
fn scan(directory: &Path, id: &str) -> Result<Vec<Summary>> {
    let mut found = vec![];
    if !directory.try_exists()? {
        return Ok(found);
    }
    for (count, entry) in std::fs::read_dir(directory)?.enumerate() {
        if count >= 10000 {
            return Err(Error("workspace-limit"));
        }
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(uuid) = name
            .strip_prefix("backup-")
            .and_then(|s| s.strip_suffix(".repeaty-workspace"))
        else {
            continue;
        };
        if uuid::Uuid::parse_str(uuid).is_err() {
            continue;
        }
        if found.len() >= 2000 {
            return Err(Error("workspace-limit"));
        }
        // Headers are enough for a directory listing and retention selection. Payload
        // verification belongs to explicit inspection and each deletion candidate.
        let summary = Sessions::list_backup_summary(&entry.path())?;
        if summary.source_workspace_id != id {
            return Err(Error::invalid());
        }
        found.push(summary);
    }
    Ok(found)
}

/// Union of newest N distinct UTC hour/day/ISO-week/month buckets. Always keep newest.
pub fn retained(times: &[DateTime<Utc>], policy: &Policy, now: DateTime<Utc>) -> HashSet<usize> {
    let pinned = vec![false; times.len()];
    retained_with_pins(times, &pinned, policy, now)
}

/// Retention union that always preserves pinned backups in addition to newest and time buckets.
pub fn retained_with_pins(
    times: &[DateTime<Utc>],
    pinned: &[bool],
    policy: &Policy,
    now: DateTime<Utc>,
) -> HashSet<usize> {
    let mut order: Vec<_> = (0..times.len()).collect();
    order.sort_by_key(|i| std::cmp::Reverse(times[*i]));
    let mut keep = HashSet::new();
    let mut buckets = [
        HashSet::new(),
        HashSet::new(),
        HashSet::new(),
        HashSet::new(),
    ];
    for (position, index) in order.into_iter().enumerate() {
        if pinned.get(index).copied().unwrap_or(false) {
            keep.insert(index);
            continue;
        }
        let time = times[index];
        if position == 0 || time > now {
            keep.insert(index);
        }
        if time > now {
            continue;
        }
        let week = time.iso_week();
        let keys = [
            format!("{}-{}", time.date_naive(), time.hour()),
            time.date_naive().to_string(),
            format!("{}-{}", week.year(), week.week()),
            format!("{}-{}", time.year(), time.month()),
        ];
        for ((bucket, limit), key) in buckets
            .iter_mut()
            .zip([policy.hourly, policy.daily, policy.weekly, policy.monthly])
            .zip(keys)
        {
            if bucket.len() < limit && bucket.insert(key) {
                keep.insert(index);
            }
        }
    }
    keep
}

#[cfg(test)]
mod tests {
    use super::*;
    fn dt(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }
    #[test]
    fn retention_union_uses_utc_and_keeps_latest_even_with_zero_buckets() {
        let times = [
            dt("2026-10-29T08:20:00+08:00"),
            dt("2026-10-29T00:10:00Z"),
            dt("2026-10-28T23:20:00Z"),
            dt("2026-09-01T00:00:00Z"),
        ];
        let policy = Policy {
            hourly: 1,
            daily: 2,
            weekly: 0,
            monthly: 2,
            ..Policy::default()
        };
        assert_eq!(
            retained(&times, &policy, dt("2026-10-30T00:00:00Z")),
            HashSet::from([0, 2, 3])
        );
        assert_eq!(
            retained(
                &times,
                &Policy {
                    hourly: 0,
                    daily: 0,
                    weekly: 0,
                    monthly: 0,
                    ..policy
                },
                dt("2026-10-30T00:00:00Z")
            ),
            HashSet::from([0])
        );
    }
    #[test]
    fn policy_and_destinations_persist_per_workspace() {
        let tmp = tempfile::tempdir().unwrap();
        let library = tmp.path().join("library");
        std::fs::create_dir(&library).unwrap();
        let target = tmp.path().join("copies");
        std::fs::create_dir(&target).unwrap();
        let catalog = Catalog::open(tmp.path()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        assert!(catalog.target(&id, &library, 0, Some(&library)).is_err());
        catalog.target(&id, &library, 0, Some(&target)).unwrap();
        catalog
            .set_policy(
                &id,
                Policy {
                    enabled: true,
                    ..Policy::default()
                },
            )
            .unwrap();
        drop(catalog);
        let catalog = Catalog::open(tmp.path()).unwrap();
        assert!(catalog.configuration(&id).unwrap().policy.enabled);
        assert!(
            catalog
                .configuration(&uuid::Uuid::new_v4().to_string())
                .unwrap()
                .targets
                .is_empty()
        );
    }
    #[test]
    fn managed_directory_ignores_already_exists_and_list_sorts_by_utc_timestamp() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path().join("state");
        let library = tmp.path().join("library");
        let target = tmp.path().join("target");
        for dir in [&state, &library, &target] {
            std::fs::create_dir(dir).unwrap();
        }
        let mut sessions = Sessions::open(&state).unwrap();
        let epoch = sessions.status().unwrap()["epoch"]
            .as_str()
            .unwrap()
            .to_owned();
        let opened = sessions.choose(&epoch, &library, true).unwrap();
        let id = opened["active"]["id"].as_str().unwrap().to_owned();
        let token = opened["active"]["token"].as_str().unwrap().to_owned();

        // Calling managed_directory(create: true) twice is idempotent.
        let first_dir = managed_directory(&target, &id, true).unwrap();
        let second_dir = managed_directory(&target, &id, true).unwrap();
        assert_eq!(first_dir, second_dir);

        let catalog = Catalog::open(&state).unwrap();
        catalog.target(&id, &library, 0, Some(&target)).unwrap();
        let cancel = AtomicBool::new(false);
        let run1 = catalog.run(&sessions, &token, &id, false, &cancel).unwrap();
        let older_path = run1[0].backup.as_ref().unwrap().archive_path.clone();
        // Retime run1 to a different day so run2 keeps both copies under retention.
        let set_time = |path: &str, ts: &str| {
            let bytes = std::fs::read(path).unwrap();
            let len = u64::from_le_bytes(bytes[16..24].try_into().unwrap()) as usize;
            let mut manifest: serde_json::Value =
                serde_json::from_slice(&bytes[24..24 + len]).unwrap();
            manifest["createdAt"] = serde_json::json!(ts);
            let raw = serde_json::to_vec(&manifest).unwrap();
            let mut out = bytes[..16].to_vec();
            out.extend((raw.len() as u64).to_le_bytes());
            out.extend(raw);
            out.extend(&bytes[24 + len..]);
            std::fs::write(path, out).unwrap();
        };
        // 2026-10-29T07:00:00+08:00 == 2026-10-28T23:00:00Z (OLDER than 2026-10-29T00:00:00Z,
        // even though lexicographically "2026-10-29T07..." > "2026-10-29T00...").
        set_time(&older_path, "2026-10-29T07:00:00+08:00");
        let run2 = catalog.run(&sessions, &token, &id, false, &cancel).unwrap();
        let newer_path = run2[0].backup.as_ref().unwrap().archive_path.clone();
        set_time(&newer_path, "2026-10-29T00:00:00Z");

        let (entries, errors) = catalog.list(&id).unwrap();
        assert!(errors.is_empty());
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].created_at, "2026-10-29T00:00:00Z");
        assert_eq!(entries[1].created_at, "2026-10-29T07:00:00+08:00");
    }

    #[test]
    fn label_pin_prune_delete_and_path_safety_work_end_to_end() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path().join("state");
        let library = tmp.path().join("library");
        let target0 = tmp.path().join("target0");
        let outside = tmp.path().join("outside");
        for dir in [&state, &library, &target0, &outside] {
            std::fs::create_dir(dir).unwrap();
        }
        let mut sessions = Sessions::open(&state).unwrap();
        let epoch = sessions.status().unwrap()["epoch"]
            .as_str()
            .unwrap()
            .to_owned();
        let opened = sessions.choose(&epoch, &library, true).unwrap();
        let id = opened["active"]["id"].as_str().unwrap().to_owned();
        let token = opened["active"]["token"].as_str().unwrap().to_owned();

        let catalog = Catalog::open(&state).unwrap();
        catalog.target(&id, &library, 0, Some(&target0)).unwrap();
        let cancel = AtomicBool::new(false);

        // Create 3 genuinely verified backups: pin b1 and temporarily pin b2 so #3 keeps all 3,
        // then unpin b2 so b1 is pinned, b2 is unpinned older, and b3 is newest.
        let r1 = catalog.run(&sessions, &token, &id, false, &cancel).unwrap();
        let b1 = r1[0].backup.clone().unwrap();
        let (lbl, pin) = catalog
            .set_label(&id, &b1, Some("Before migration".into()))
            .unwrap();
        assert_eq!(lbl.as_deref(), Some("Before migration"));
        assert!(!pin);
        let (lbl, pin) = catalog.set_pinned(&id, &b1, true).unwrap();
        assert_eq!(lbl.as_deref(), Some("Before migration"));
        assert!(pin);

        let r2 = catalog.run(&sessions, &token, &id, false, &cancel).unwrap();
        let b2 = r2[0].backup.clone().unwrap();
        catalog.set_pinned(&id, &b2, true).unwrap();

        let r3 = catalog.run(&sessions, &token, &id, false, &cancel).unwrap();
        let b3 = r3[0].backup.clone().unwrap();
        // Verify pinned b1 & b2 were BOTH skipped by r3's automatic retention pruning!
        assert_eq!(r3[0].pruned, 0);
        catalog.set_pinned(&id, &b2, false).unwrap();
        drop(catalog);

        let catalog = Catalog::open(&state).unwrap();
        let (enriched, errors) = catalog.list_enriched(&id).unwrap();
        assert!(errors.is_empty());
        assert_eq!(enriched.len(), 3);
        let found_b1 = enriched.iter().find(|e| e.summary.id == b1.id).unwrap();
        assert_eq!(found_b1.target_index, 0);
        assert!(found_b1.pinned);
        assert_eq!(found_b1.label.as_deref(), Some("Before migration"));
        assert_eq!(found_b1.counts.notes, 0);

        // Tighten policy to 0 buckets (only newest + pinned should survive!).
        catalog
            .set_policy(
                &id,
                Policy {
                    enabled: false,
                    interval_minutes: 60,
                    hourly: 0,
                    daily: 0,
                    weekly: 0,
                    monthly: 0,
                },
            )
            .unwrap();

        // Dry-run prune must identify ONLY b2 (not pinned b1, not newest b3) without deleting.
        let preview = catalog.prune(&id, Some(0), true, &cancel).unwrap();
        assert!(preview.dry_run);
        assert_eq!(preview.entries.len(), 1);
        assert_eq!(preview.entries[0].id, b2.id);
        assert!(preview.freed_bytes > 0);
        assert!(Path::new(&b2.archive_path).exists());

        // Real prune deletes b2 while keeping pinned b1 and newest b3!
        let executed = catalog.prune(&id, Some(0), false, &cancel).unwrap();
        assert!(!executed.dry_run);
        assert_eq!(executed.entries.len(), 1);
        assert_eq!(executed.entries[0].id, b2.id);
        assert_eq!(executed.freed_bytes, preview.freed_bytes);
        assert!(!Path::new(&b2.archive_path).exists());
        assert!(Path::new(&b1.archive_path).exists());
        assert!(Path::new(&b3.archive_path).exists());

        // Path safety: outside archive is rejected by resolve_managed_backup and delete_backup.
        let outside_archive = outside.join(format!("backup-{}.repeaty-workspace", uuid::Uuid::new_v4()));
        std::fs::copy(&b3.archive_path, &outside_archive).unwrap();
        let mut fake_summary = b3.clone();
        fake_summary.archive_path = outside_archive.to_string_lossy().into_owned();
        assert!(catalog.resolve_managed_backup(&id, &outside_archive).is_err());
        assert!(catalog.delete_backup(&id, &fake_summary).is_err());
        assert!(outside_archive.exists());

        // Deleting managed b1 removes file + metadata and returns exact freed bytes.
        let freed = catalog.delete_backup(&id, &b1).unwrap();
        assert!(freed > 0);
        assert!(!Path::new(&b1.archive_path).exists());
        assert_eq!(catalog.metadata(&id, &b1.id).unwrap(), (None, false));

        // Progress callbacks emit ordered stages and reach 100%.
        let mut stages = Vec::new();
        let progress_out = outside.join("progress.repeaty-workspace");
        let summary = sessions
            .backup_with_progress(&token, &progress_out, &cancel, &mut |p| {
                stages.push((p.stage, p.percent));
            })
            .unwrap();
        assert!(stages.iter().any(|(s, _)| s == "streaming"));
        assert_eq!(stages.last().map(|(_, pct)| *pct), Some(100));

        let mut inspect_stages = Vec::new();
        let inspected = Sessions::inspect_backup_with_progress(
            &progress_out,
            &cancel,
            &mut |p| inspect_stages.push((p.stage, p.percent)),
        )
        .unwrap();
        assert_eq!(inspected.sha256, summary.sha256);
        assert_eq!(inspect_stages.last().map(|(_, pct)| *pct), Some(100));

        let mut restore_stages = Vec::new();
        let restore_dest = outside.join("restored-lib");
        let _ = sessions
            .restore_backup_with_progress(
                opened["epoch"].as_str().unwrap(),
                &progress_out,
                &restore_dest,
                &inspected.sha256,
                &cancel,
                &mut |p| restore_stages.push((p.stage, p.percent)),
            )
            .unwrap();
        assert!(restore_stages.iter().any(|(s, _)| s == "unpacking"));
        assert_eq!(restore_stages.last().map(|(_, pct)| *pct), Some(100));
    }
}
