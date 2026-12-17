use crate::{
    main_window,
    workspaces::{self, Workspaces},
};
use repeaty_workspace::{
    backup::{Progress, Summary},
    error::{Error, Result as StoreResult},
    recovery_catalog::{BackupCounts, Catalog, Policy, TargetResult},
    sessions::Sessions,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Emitter, State};
use tauri_plugin_dialog::DialogExt;

const MAX_PREVIEW_KEYS: usize = 4000;

struct PreviewEntry {
    scope: String,
    summary: Summary,
    order: u64,
}
#[derive(Default)]
struct PreviewCache {
    next_order: u64,
    entries: HashMap<String, PreviewEntry>,
}
impl PreviewCache {
    fn clear(&mut self) {
        self.entries.clear();
    }
    fn get(&self, key: &str, scope: &str) -> Result<Summary, &'static str> {
        let entry = self.entries.get(key).ok_or("not-found")?;
        if entry.scope != scope {
            return Err("stale-workspace-session");
        }
        Ok(entry.summary.clone())
    }
    fn remove_by_path(&mut self, scope: &str, archive_path: &str) -> Vec<String> {
        let keys: Vec<String> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.scope == scope && entry.summary.archive_path == archive_path)
            .map(|(key, _)| key.clone())
            .collect();
        for key in &keys {
            self.entries.remove(key);
        }
        keys
    }
    fn insert(&mut self, scope: String, summary: Summary) -> String {
        self.insert_with_limit(scope, summary, MAX_PREVIEW_KEYS)
    }
    fn insert_with_limit(&mut self, scope: String, summary: Summary, limit: usize) -> String {
        self.entries.retain(|_, entry| entry.scope == scope);
        self.next_order = self.next_order.saturating_add(1);
        let order = self.next_order;
        if let Some((existing_key, existing)) = self.entries.iter_mut().find(|(_, entry)| {
            entry.scope == scope
                && entry.summary.archive_path == summary.archive_path
                && entry.summary.verified == summary.verified
                && entry.summary.sha256 == summary.sha256
        }) {
            existing.summary = summary;
            existing.order = order;
            return existing_key.clone();
        }
        while self.entries.len() >= limit {
            let victim = self
                .entries
                .iter()
                .filter(|(_, entry)| !entry.summary.verified)
                .min_by_key(|(_, entry)| entry.order)
                .or_else(|| self.entries.iter().min_by_key(|(_, entry)| entry.order))
                .map(|(key, _)| key.clone());
            let Some(victim) = victim else {
                break;
            };
            self.entries.remove(&victim);
        }
        let key = uuid::Uuid::new_v4().to_string();
        self.entries.insert(
            key.clone(),
            PreviewEntry {
                scope,
                summary,
                order,
            },
        );
        key
    }
}

pub struct Backups {
    directory: PathBuf,
    previews: Arc<Mutex<PreviewCache>>,
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}
struct RunningJob {
    id: String,
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}
impl Drop for RunningJob {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(&self.id);
        }
    }
}
impl Backups {
    pub fn new(directory: &Path) -> Self {
        Self {
            directory: directory.into(),
            previews: Default::default(),
            jobs: Default::default(),
        }
    }
    pub fn cancel_all(&self) {
        if let Ok(jobs) = self.jobs.lock() {
            for cancel in jobs.values() {
                cancel.store(true, Ordering::Release);
            }
        }
        if let Ok(mut previews) = self.previews.lock() {
            previews.clear();
        }
    }
    fn begin(&self, id: &str) -> Result<(RunningJob, Arc<AtomicBool>), String> {
        uuid::Uuid::parse_str(id).map_err(|_| "invalid-data")?;
        let cancel = Arc::new(AtomicBool::new(false));
        let mut jobs = self.jobs.lock().map_err(|_| "storage-error")?;
        if !jobs.is_empty() {
            return Err("backup-busy".into());
        }
        jobs.insert(id.into(), cancel.clone());
        Ok((
            RunningJob {
                id: id.into(),
                jobs: self.jobs.clone(),
            },
            cancel,
        ))
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Configuration,
    Target {
        slot: usize,
        clear: bool,
    },
    Policy {
        policy: Policy,
    },
    List,
    Run {
        automatic: bool,
        job: String,
    },
    Inspect {
        key: Option<String>,
        job: String,
    },
    Search {
        key: String,
        query: String,
        job: String,
    },
    Restore {
        key: String,
        paths: Option<Vec<String>>,
        job: String,
    },
    Delete {
        key: String,
    },
    Prune {
        #[serde(default, rename = "targetIndex")]
        target_index: Option<usize>,
        #[serde(default, rename = "dryRun")]
        dry_run: bool,
        #[serde(default)]
        job: Option<String>,
    },
    Reveal {
        key: String,
    },
    Label {
        key: String,
        label: Option<String>,
    },
    Pin {
        key: String,
        pinned: bool,
    },
    Maintenance {
        vacuum: bool,
    },
}

struct InspectedBackup {
    summary: Summary,
    target_index: Option<usize>,
    label: Option<String>,
    pinned: bool,
}

fn emit_progress(
    window: &tauri::WebviewWindow,
    job: &str,
    operation: &str,
    progress: &Progress,
    target_index: Option<usize>,
    target_count: Option<usize>,
) {
    let _ = window.emit(
        "repeaty-backup-progress",
        json!({
            "job": job,
            "operation": operation,
            "stage": progress.stage,
            "completedBytes": progress.completed_bytes,
            "totalBytes": progress.total_bytes,
            "percent": progress.percent,
            "targetIndex": target_index,
            "targetCount": target_count,
        }),
    );
}

fn active(
    sessions: &mut Sessions,
    token: &str,
    expected_epoch: Option<&str>,
) -> StoreResult<(String, PathBuf, String)> {
    let status = sessions.status()?;
    let active = &status["active"];
    if token.is_empty() && active.is_null() && expected_epoch == status["epoch"].as_str() {
        return Ok((
            String::new(),
            PathBuf::new(),
            status["epoch"].as_str().ok_or(Error::invalid())?.into(),
        ));
    }
    if active["token"].as_str() != Some(token) {
        return Err(Error("stale-workspace-session"));
    }
    Ok((
        active["id"].as_str().ok_or(Error::invalid())?.into(),
        PathBuf::from(active["path"].as_str().ok_or(Error::invalid())?),
        status["epoch"].as_str().ok_or(Error::invalid())?.into(),
    ))
}
#[tauri::command]
pub fn workspace_backup_cancel(
    window: tauri::WebviewWindow,
    state: State<'_, Backups>,
    job: String,
) -> Result<(), String> {
    main_window(&window)?;
    if let Some(cancel) = state.jobs.lock().map_err(|_| "storage-error")?.get(&job) {
        cancel.store(true, Ordering::Release);
    }
    Ok(())
}
#[tauri::command]
pub async fn workspace_backups(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    workspaces: State<'_, Workspaces>,
    state: State<'_, Backups>,
    token: String,
    epoch: Option<String>,
    request: Request,
) -> Result<Value, String> {
    main_window(&window)?;
    // Register before the first await, including time spent queued or in a native picker.
    // Dropping the guard releases the slot on cancellation, picker dismissal and every error.
    let (_job, cancel) = match &request {
        Request::Run { job, .. }
        | Request::Restore { job, .. }
        | Request::Inspect { job, .. }
        | Request::Search { job, .. } => {
            let (guard, cancel) = state.begin(job)?;
            (Some(guard), cancel)
        }
        Request::Prune {
            job: Some(job),
            dry_run: false,
            ..
        } => {
            let (guard, cancel) = state.begin(job)?;
            (Some(guard), cancel)
        }
        _ => (None, Arc::new(AtomicBool::new(false))),
    };
    // Validate scope before opening a native dialog; validate again after it closes.
    if token.is_empty()
        && !matches!(
            request,
            Request::Inspect { .. } | Request::Search { .. } | Request::Restore { .. }
        )
    {
        return Err("workspace-not-open".into());
    }
    let expected = token.clone();
    let expected_epoch = epoch.clone();
    let (_, _, scope_epoch) = workspaces::run(&workspaces, move |s| {
        active(s, &expected, expected_epoch.as_deref())
    })
    .await?;
    let scope = if token.is_empty() {
        format!("closed:{scope_epoch}")
    } else {
        token.clone()
    };
    if cancel.load(Ordering::Acquire) {
        return Err("backup-cancelled".into());
    }
    let pick_folder = matches!(
        request,
        Request::Target { clear: false, .. } | Request::Restore { .. }
    );
    let pick_file = matches!(request, Request::Inspect { key: None, .. });
    let selected = if pick_folder || pick_file {
        let selected = tauri::async_runtime::spawn_blocking(move || {
            if pick_folder {
                app.dialog().file().blocking_pick_folder()
            } else {
                app.dialog()
                    .file()
                    .add_filter("Repeaty workspace", &["repeaty-workspace"])
                    .blocking_pick_file()
            }
        })
        .await
        .map_err(|_| "storage-error")?;
        let Some(file) = selected else {
            return Ok(Value::Null);
        };
        Some(file.into_path().map_err(|_| "invalid-data")?)
    } else {
        None
    };
    let previews = state.previews.clone();
    let directory = state.directory.clone();
    let expected = token.clone();
    let expected_epoch = epoch.clone();
    let (active_id, active_root, active_epoch) = workspaces::run(&workspaces, move |s| {
        active(s, &expected, expected_epoch.as_deref())
    })
    .await?;
    let active_scope = if token.is_empty() {
        format!("closed:{active_epoch}")
    } else {
        token.clone()
    };
    // Hold the workspace write mutex only for the snapshot write itself; keep backup catalog
    // checks, full SHA-256 verification, and retention pruning off-lock so normal learning never stalls.
    if let Request::Run { automatic, job } = request {
        let dir_plan = directory.clone();
        let id_plan = active_id.clone();
        let (policy, targets, now) =
            tauri::async_runtime::spawn_blocking(move || -> StoreResult<_> {
                let catalog = Catalog::open(&dir_plan)?;
                catalog.due_targets(&id_plan, automatic)
            })
            .await
            .map_err(|_| "storage-error")?
            .map_err(|e| e.0.to_owned())?;
        let target_count = targets.len();
        let mut results = Vec::with_capacity(target_count);
        for (target_index, target) in targets.into_iter().enumerate() {
            if cancel.load(Ordering::Acquire) {
                return Err("backup-cancelled".into());
            }
            let dir_begin = directory.clone();
            let id_begin = active_id.clone();
            let target_begin = target.clone();
            let policy_begin = policy.clone();
            let prepared = tauri::async_runtime::spawn_blocking(move || -> StoreResult<_> {
                let catalog = Catalog::open(&dir_begin)?;
                catalog.record_attempt(&id_begin, &target_begin, now)?;
                Ok(Catalog::prepare_target(
                    &id_begin,
                    &target_begin,
                    &policy_begin,
                    now,
                ))
            })
            .await
            .map_err(|_| "storage-error")?
            .map_err(|e| e.0.to_owned())?;
            let prepared = match prepared {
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
            let token_snap = token.clone();
            let epoch_snap = epoch.clone();
            let id_snap = active_id.clone();
            let output_snap = prepared.output.clone();
            let cancel_snap = cancel.clone();
            let window_snap = window.clone();
            let job_snap = job.clone();
            let created = workspaces::run(&workspaces, move |sessions| {
                if cancel_snap.load(Ordering::Acquire) {
                    return Err(Error("backup-cancelled"));
                }
                let (current_id, _, _) = active(sessions, &token_snap, epoch_snap.as_deref())?;
                if current_id != id_snap {
                    return Err(Error("stale-workspace-session"));
                }
                sessions.backup_with_progress(
                    &token_snap,
                    &output_snap,
                    &cancel_snap,
                    &mut |progress| {
                        let scaled = Progress {
                            stage: progress.stage,
                            completed_bytes: progress.completed_bytes,
                            total_bytes: progress.total_bytes,
                            percent: ((u16::from(progress.percent) * 85) / 100) as u8,
                        };
                        emit_progress(
                            &window_snap,
                            &job_snap,
                            "run",
                            &scaled,
                            Some(target_index),
                            Some(target_count),
                        );
                    },
                )
            })
            .await;
            let created = match created {
                Ok(summary) => summary,
                Err(error) if error == "backup-cancelled" || error == "stale-workspace-session" => {
                    return Err(error);
                }
                Err(error) => {
                    results.push(TargetResult {
                        target,
                        backup: None,
                        error: Some(error),
                        pruned: 0,
                    });
                    continue;
                }
            };
            emit_progress(
                &window,
                &job,
                "run",
                &Progress {
                    stage: "verifying".into(),
                    completed_bytes: created.total_bytes,
                    total_bytes: created.total_bytes,
                    percent: 90,
                },
                Some(target_index),
                Some(target_count),
            );
            let dir_fin = directory.clone();
            let id_fin = active_id.clone();
            let cancel_fin = cancel.clone();
            let total_bytes = created.total_bytes;
            let target_result = tauri::async_runtime::spawn_blocking(move || -> StoreResult<_> {
                let catalog = Catalog::open(&dir_fin)?;
                Ok(catalog.finalize_target(&id_fin, &prepared, &created, &cancel_fin))
            })
            .await
            .map_err(|_| "storage-error")?
            .map_err(|e| e.0.to_owned())?;
            emit_progress(
                &window,
                &job,
                "run",
                &Progress {
                    stage: "finalizing".into(),
                    completed_bytes: total_bytes,
                    total_bytes,
                    percent: 100,
                },
                Some(target_index),
                Some(target_count),
            );
            results.push(target_result);
        }
        return serde_json::to_value(results).map_err(|_| "storage-error".into());
    }
    if let Request::Delete { key } = request {
        let summary = {
            let saved = previews.lock().map_err(|_| "storage-error")?;
            saved.get(&key, &active_scope).map_err(str::to_owned)?
        };
        let dir_del = directory.clone();
        let id_del = active_id.clone();
        let summary_del = summary.clone();
        let freed_bytes = tauri::async_runtime::spawn_blocking(move || -> StoreResult<u64> {
            let catalog = Catalog::open(&dir_del)?;
            catalog.delete_backup(&id_del, &summary_del)
        })
        .await
        .map_err(|_| "storage-error")?
        .map_err(|e| e.0.to_owned())?;
        let mut saved = previews.lock().map_err(|_| "storage-error")?;
        saved.remove_by_path(&active_scope, &summary.archive_path);
        return Ok(json!({ "deleted": true, "freedBytes": freed_bytes }));
    }
    if let Request::Reveal { key } = request {
        let summary = {
            let saved = previews.lock().map_err(|_| "storage-error")?;
            saved.get(&key, &active_scope).map_err(str::to_owned)?
        };
        let dir_rev = directory.clone();
        let id_rev = active_id.clone();
        let archive_path = PathBuf::from(&summary.archive_path);
        let managed_dir = tauri::async_runtime::spawn_blocking(move || -> StoreResult<PathBuf> {
            let catalog = Catalog::open(&dir_rev)?;
            let (_, managed_dir, _) = catalog.resolve_managed_backup(&id_rev, &archive_path)?;
            open::that_detached(&managed_dir).map_err(|_| Error::internal())?;
            Ok(managed_dir)
        })
        .await
        .map_err(|_| "storage-error")?
        .map_err(|e| e.0.to_owned())?;
        return Ok(json!({
            "revealed": true,
            "directory": managed_dir.to_string_lossy(),
        }));
    }
    if let Request::Label { key, label } = request {
        let summary = {
            let saved = previews.lock().map_err(|_| "storage-error")?;
            saved.get(&key, &active_scope).map_err(str::to_owned)?
        };
        let dir_lbl = directory.clone();
        let id_lbl = active_id.clone();
        let summary_lbl = summary.clone();
        let (saved_label, pinned) =
            tauri::async_runtime::spawn_blocking(move || -> StoreResult<_> {
                let catalog = Catalog::open(&dir_lbl)?;
                catalog.set_label(&id_lbl, &summary_lbl, label)
            })
            .await
            .map_err(|_| "storage-error")?
            .map_err(|e| e.0.to_owned())?;
        return Ok(json!({
            "id": summary.id,
            "label": saved_label,
            "pinned": pinned,
        }));
    }
    if let Request::Pin { key, pinned } = request {
        let summary = {
            let saved = previews.lock().map_err(|_| "storage-error")?;
            saved.get(&key, &active_scope).map_err(str::to_owned)?
        };
        let dir_pin = directory.clone();
        let id_pin = active_id.clone();
        let summary_pin = summary.clone();
        let (label, saved_pinned) =
            tauri::async_runtime::spawn_blocking(move || -> StoreResult<_> {
                let catalog = Catalog::open(&dir_pin)?;
                catalog.set_pinned(&id_pin, &summary_pin, pinned)
            })
            .await
            .map_err(|_| "storage-error")?
            .map_err(|e| e.0.to_owned())?;
        return Ok(json!({
            "id": summary.id,
            "label": label,
            "pinned": saved_pinned,
        }));
    }
    if let Request::Prune {
        target_index,
        dry_run,
        ..
    } = request
    {
        let dir_prune = directory.clone();
        let id_prune = active_id.clone();
        let cancel_prune = cancel.clone();
        let outcome = tauri::async_runtime::spawn_blocking(move || -> StoreResult<_> {
            let catalog = Catalog::open(&dir_prune)?;
            catalog.prune(&id_prune, target_index, dry_run, &cancel_prune)
        })
        .await
        .map_err(|_| "storage-error")?
        .map_err(|e| e.0.to_owned())?;
        let expected = token.clone();
        let expected_epoch = epoch.clone();
        workspaces::run(&workspaces, move |s| {
            active(s, &expected, expected_epoch.as_deref())
        })
        .await?;
        let mut saved = previews.lock().map_err(|_| "storage-error")?;
        let mut keys = Vec::with_capacity(outcome.entries.len());
        if outcome.dry_run {
            for entry in &outcome.entries {
                keys.push(saved.insert(active_scope.clone(), entry.clone()));
            }
        } else {
            for entry in &outcome.entries {
                let removed = saved.remove_by_path(&active_scope, &entry.archive_path);
                if let Some(first) = removed.into_iter().next() {
                    keys.push(first);
                } else {
                    keys.push(entry.id.clone());
                }
            }
        }
        return Ok(json!({
            "keys": keys,
            "deleted": outcome.entries.len(),
            "freedBytes": outcome.freed_bytes,
            "dryRun": outcome.dry_run,
        }));
    }
    // Full read-only validation can take minutes. Keep it off the workspace write mutex.
    if matches!(request, Request::Inspect { .. } | Request::Search { .. }) {
        let summary = match &request {
            Request::Inspect { key: Some(key), .. } | Request::Search { key, .. } => {
                let saved = previews.lock().map_err(|_| "storage-error")?;
                Some(saved.get(key, &active_scope).map_err(str::to_owned)?)
            }
            _ => None,
        };
        let cancelled = cancel.clone();
        let window_read = window.clone();
        let dir_read = directory.clone();
        let id_read = active_id.clone();
        let read = tauri::async_runtime::spawn_blocking(
            move || -> StoreResult<(Value, Option<InspectedBackup>)> {
                if cancelled.load(Ordering::Acquire) {
                    return Err(Error("backup-cancelled"));
                }
                match request {
                    Request::Inspect { job, .. } => {
                        let path = summary
                            .map(|s| PathBuf::from(s.archive_path))
                            .or(selected)
                            .ok_or(Error::invalid())?;
                        let verified = Sessions::inspect_backup_with_progress(
                            &path,
                            &cancelled,
                            &mut |progress| {
                                emit_progress(&window_read, &job, "inspect", &progress, None, None);
                            },
                        )?;
                        let (target_index, label, pinned) = if !id_read.is_empty() {
                            let catalog = Catalog::open(&dir_read)?;
                            let target_index = catalog
                                .resolve_managed_backup(&id_read, Path::new(&verified.archive_path))
                                .ok()
                                .map(|(index, _, _)| index);
                            let (label, pinned) = catalog.metadata(&id_read, &verified.id)?;
                            (target_index, label, pinned)
                        } else {
                            (None, None, false)
                        };
                        Ok((
                            Value::Null,
                            Some(InspectedBackup {
                                summary: verified,
                                target_index,
                                label,
                                pinned,
                            }),
                        ))
                    }
                    Request::Search { query, .. } => {
                        if query.chars().count() > 200 {
                            return Err(Error::invalid());
                        }
                        let summary = summary.ok_or(Error::missing())?;
                        if !summary.verified {
                            return Err(Error("backup-confirmation-required"));
                        }
                        Ok((
                            serde_json::to_value(Sessions::search_backup_checked_with_cancel(
                                Path::new(&summary.archive_path),
                                &query,
                                100,
                                &summary.sha256,
                                &cancelled,
                            )?)?,
                            None,
                        ))
                    }
                    _ => unreachable!(),
                }
            },
        )
        .await
        .map_err(|_| "storage-error")?
        .map_err(|e| e.0.to_owned())?;
        let expected = token.clone();
        let expected_epoch = epoch.clone();
        workspaces::run(&workspaces, move |s| {
            active(s, &expected, expected_epoch.as_deref())
        })
        .await?;
        if cancel.load(Ordering::Acquire) {
            return Err("backup-cancelled".into());
        }
        if let Some(inspected) = read.1 {
            let mut saved = previews.lock().map_err(|_| "storage-error")?;
            let counts = BackupCounts::from_map(&inspected.summary.counts);
            let key = saved.insert(active_scope, inspected.summary.clone());
            return Ok(json!({
                "key": key,
                "summary": inspected.summary,
                "targetIndex": inspected.target_index,
                "pinned": inspected.pinned,
                "label": inspected.label,
                "counts": counts,
            }));
        }
        return Ok(read.0);
    }
    // Selective item restore writes only to a new user-chosen folder outside the workspace;
    // keep archive verification and extraction off the global Workspaces mutex.
    if let Request::Restore {
        key,
        paths: Some(paths),
        job,
    } = request
    {
        if cancel.load(Ordering::Acquire) {
            return Err("backup-cancelled".into());
        }
        if paths.is_empty() || paths.len() > 100 {
            return Err("invalid-data".into());
        }
        let summary = {
            let saved = previews.lock().map_err(|_| "storage-error")?;
            saved.get(&key, &active_scope).map_err(str::to_owned)?
        };
        if !summary.verified {
            return Err("backup-confirmation-required".into());
        }
        let parent = selected.ok_or("invalid-data")?;
        let cancelled = cancel.clone();
        let window_restore = window.clone();
        let (target, result) =
            tauri::async_runtime::spawn_blocking(move || -> StoreResult<(PathBuf, _)> {
                if cancelled.load(Ordering::Acquire) {
                    return Err(Error("backup-cancelled"));
                }
                if !active_root.as_os_str().is_empty()
                    && std::fs::canonicalize(&parent)?.starts_with(&active_root)
                {
                    return Err(Error("backup-target-in-workspace"));
                }
                let target = parent.join(format!("Repeaty-restored-{}", uuid::Uuid::new_v4()));
                let result = Sessions::restore_backup_items_with_progress(
                    Path::new(&summary.archive_path),
                    &target,
                    &summary.sha256,
                    &paths,
                    &cancelled,
                    &mut |progress| {
                        emit_progress(&window_restore, &job, "restore", &progress, None, None);
                    },
                )?;
                Ok((target, result))
            })
            .await
            .map_err(|_| "storage-error")?
            .map_err(|e| e.0.to_owned())?;
        let expected = token.clone();
        let expected_epoch = epoch.clone();
        workspaces::run(&workspaces, move |s| {
            active(s, &expected, expected_epoch.as_deref())
        })
        .await?;
        if cancel.load(Ordering::Acquire) {
            return Err("backup-cancelled".into());
        }
        return Ok(json!({"path":target.to_string_lossy(),"result":result}));
    }
    let _ = scope;
    let window_sync = window.clone();
    workspaces::run(&workspaces, move |sessions| {
        if cancel.load(Ordering::Acquire) {
            return Err(Error("backup-cancelled"));
        }
        let (id, root, epoch) = active(sessions, &token, epoch.as_deref())?;
        let catalog = Catalog::open(&directory)?;
        let preview = |key: &str| -> StoreResult<Summary> {
            let previews = previews.lock().map_err(|_| Error::internal())?;
            let expected_scope = if token.is_empty() {
                format!("closed:{epoch}")
            } else {
                token.clone()
            };
            // Summary is an opaque capability: callers cannot supply arbitrary paths to search/restore.
            previews.get(key, &expected_scope).map_err(Error)
        };
        match request {
            Request::Configuration => {
                let config = catalog.configuration(&id)?;
                let runs = catalog.runs(&id)?;
                Ok(json!({
                    "policy": config.policy,
                    "targets": config.targets,
                    "runs": runs,
                }))
            }
            Request::Target { slot, clear } => Ok(serde_json::to_value(catalog.target(
                &id,
                &root,
                slot,
                if clear { None } else { selected.as_deref() },
            )?)?),
            Request::Policy { policy } => {
                Ok(serde_json::to_value(catalog.set_policy(&id, policy)?)?)
            }
            Request::List => {
                let (items, errors) = catalog.list_enriched(&id)?;
                let mut saved = previews.lock().map_err(|_| Error::internal())?;
                let entries = items
                    .into_iter()
                    .map(|item| {
                        let key = saved.insert(token.clone(), item.summary.clone());
                        json!({
                            "key": key,
                            "summary": item.summary,
                            "targetIndex": item.target_index,
                            "target": item.target,
                            "pinned": item.pinned,
                            "label": item.label,
                            "counts": item.counts,
                        })
                    })
                    .collect::<Vec<_>>();
                Ok(json!({"entries":entries,"errors":errors}))
            }
            Request::Run { .. }
            | Request::Inspect { .. }
            | Request::Search { .. }
            | Request::Delete { .. }
            | Request::Prune { .. }
            | Request::Reveal { .. }
            | Request::Label { .. }
            | Request::Pin { .. } => {
                unreachable!()
            }
            Request::Restore {
                key,
                paths: None,
                job,
            } => {
                let summary = preview(&key)?;
                if !summary.verified {
                    return Err(Error("backup-confirmation-required"));
                }
                let parent = selected.ok_or(Error::invalid())?;
                if !root.as_os_str().is_empty()
                    && std::fs::canonicalize(&parent)?.starts_with(&root)
                {
                    return Err(Error("backup-target-in-workspace"));
                }
                let target = parent.join(format!("Repeaty-restored-{}", uuid::Uuid::new_v4()));
                let result = sessions.restore_backup_with_progress(
                    &epoch,
                    Path::new(&summary.archive_path),
                    &target,
                    &summary.sha256,
                    &cancel,
                    &mut |progress| {
                        emit_progress(&window_sync, &job, "restore", &progress, None, None);
                    },
                )?;
                Ok(json!({"path":target.to_string_lossy(),"result":result}))
            }
            Request::Restore { paths: Some(_), .. } => unreachable!(),
            Request::Maintenance { vacuum } => sessions.maintenance(&token, vacuum),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pending_picker_and_queued_jobs_remain_cancellable_and_release_on_early_return() {
        let state = Backups::new(Path::new("unused"));
        let id = uuid::Uuid::new_v4().to_string();
        let (guard, cancel) = state.begin(&id).unwrap();
        assert!(state.begin(&uuid::Uuid::new_v4().to_string()).is_err());
        state.cancel_all();
        assert!(cancel.load(Ordering::Acquire));
        drop(guard);
        assert!(state.jobs.lock().unwrap().is_empty());
        assert!(state.begin(&uuid::Uuid::new_v4().to_string()).is_ok());
    }
    #[test]
    fn closed_workspace_access_requires_current_epoch_and_expires_after_open_close() {
        let directory = tempfile::tempdir().unwrap();
        let mut sessions = Sessions::open(&directory.path().join("device")).unwrap();
        let status = sessions.status().unwrap();
        let initial = status["epoch"].as_str().unwrap();
        assert!(active(&mut sessions, "", Some(initial)).is_ok());
        assert!(active(&mut sessions, "", None).is_err());
        assert!(active(&mut sessions, "", Some("stale")).is_err());
        let library = directory.path().join("library");
        std::fs::create_dir(&library).unwrap();
        let opened = sessions.choose(initial, &library, true).unwrap();
        assert!(active(&mut sessions, "", Some(initial)).is_err());
        let closed = sessions.close(opened["epoch"].as_str().unwrap()).unwrap();
        assert!(active(&mut sessions, "", Some(initial)).is_err());
        assert!(active(&mut sessions, "", closed["epoch"].as_str()).is_ok());
    }
    #[test]
    fn preview_cache_deduplicates_capabilities_and_evicts_oldest_unverified_first() {
        let mut cache = PreviewCache::default();
        let make = |path: &str, verified: bool, sha256: &str| Summary {
            id: format!("id-{path}"),
            archive_path: path.into(),
            source_workspace_id: "ws-1".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            revision: 1,
            file_count: 1,
            total_bytes: 100,
            sha256: sha256.into(),
            verified,
            manifest_sha256: format!("manifest-{sha256}"),
            counts: std::collections::BTreeMap::new(),
        };
        let verified_key = cache.insert_with_limit("s".into(), make("/a.bak", true, "sha-a"), 3);
        // Re-inserting identical capability returns the same key instead of allocating duplicates.
        assert_eq!(
            cache.insert_with_limit("s".into(), make("/a.bak", true, "sha-a"), 3),
            verified_key
        );
        let unverified_old = cache.insert_with_limit("s".into(), make("/b.bak", false, "sha-b"), 3);
        let unverified_new = cache.insert_with_limit("s".into(), make("/c.bak", false, "sha-c"), 3);
        // Reaching capacity evicts the oldest unverified key while keeping the verified key intact.
        let added = cache.insert_with_limit("s".into(), make("/d.bak", false, "sha-d"), 3);
        assert!(cache.get(&verified_key, "s").is_ok());
        assert_eq!(cache.get(&unverified_old, "s").unwrap_err(), "not-found");
        assert!(cache.get(&unverified_new, "s").is_ok());
        assert!(cache.get(&added, "s").is_ok());
    }
    #[test]
    fn request_deserializes_new_complete_backup_management_variants() {
        let del: Request = serde_json::from_value(json!({"type": "delete", "key": "k1"})).unwrap();
        assert!(matches!(del, Request::Delete { key } if key == "k1"));
        let prune: Request =
            serde_json::from_value(json!({"type": "prune", "targetIndex": 1, "dryRun": true}))
                .unwrap();
        assert!(matches!(
            prune,
            Request::Prune {
                target_index: Some(1),
                dry_run: true,
                job: None
            }
        ));
        let reveal: Request =
            serde_json::from_value(json!({"type": "reveal", "key": "k2"})).unwrap();
        assert!(matches!(reveal, Request::Reveal { key } if key == "k2"));
        let label: Request =
            serde_json::from_value(json!({"type": "label", "key": "k3", "label": "Before exam"}))
                .unwrap();
        assert!(matches!(
            label,
            Request::Label {
                key,
                label: Some(ref text)
            } if key == "k3" && text == "Before exam"
        ));
        let pin: Request =
            serde_json::from_value(json!({"type": "pin", "key": "k4", "pinned": true})).unwrap();
        assert!(matches!(
            pin,
            Request::Pin {
                key,
                pinned: true
            } if key == "k4"
        ));
    }
}
