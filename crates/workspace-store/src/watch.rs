//! OS notifications are hints. Only stable, capability-relative reads decide
//! what changed, and accepting or removing content remains an explicit action.
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const QUIET: Duration = Duration::from_millis(300);
const MAX_WAIT: Duration = Duration::from_secs(2);
const MAX_PATHS: usize = 512;
const WATCH_FOLDERS: [&str; 3] = ["notes", "sources", "assets"];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub paths: Vec<String>,
    pub full: bool,
    pub available: bool,
}
#[derive(Default)]
struct Pending {
    paths: BTreeSet<String>,
    reattach: BTreeSet<&'static str>,
    full: bool,
    first: Option<Instant>,
    last: Option<Instant>,
}
impl Pending {
    fn add(&mut self, event: notify::Result<Event>, root: &Path, now: Instant) {
        let event = match event {
            Ok(event) => event,
            Err(_) => {
                self.full = true;
                self.touch(now);
                return;
            }
        };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        if event.need_rescan() {
            self.full = true;
            self.touch(now);
        }
        let structural = matches!(
            event.kind,
            EventKind::Create(_)
                | EventKind::Remove(_)
                | EventKind::Modify(notify::event::ModifyKind::Name(_))
                | EventKind::Any
        );
        for path in event.paths {
            let Ok(path) = path.strip_prefix(root) else {
                continue;
            };
            if path.as_os_str().is_empty() {
                if structural {
                    for folder in WATCH_FOLDERS {
                        self.reattach.insert(folder);
                    }
                }
                self.full = true;
                self.touch(now);
                continue;
            }
            let mut parts = Vec::new();
            let mut safe = true;
            for part in path.components() {
                let Component::Normal(part) = part else {
                    safe = false;
                    break;
                };
                let Some(part) = part.to_str() else {
                    self.full = true;
                    self.touch(now);
                    safe = false;
                    break;
                };
                if part.starts_with('.') {
                    safe = false;
                    break;
                }
                parts.push(part);
            }
            let Some(&top) = parts.first() else {
                continue;
            };
            let Some(&folder) = WATCH_FOLDERS.iter().find(|&&folder| folder == top) else {
                continue;
            };
            if !safe {
                continue;
            }
            if parts.len() == 1 && structural {
                self.reattach.insert(folder);
                self.full = true;
                self.touch(now);
                continue;
            }
            let name = parts.last().copied().unwrap_or("");
            let lower = name.to_ascii_lowercase();
            if lower.ends_with('~')
                || [".tmp", ".swp", ".swx", ".bak", ".part"]
                    .iter()
                    .any(|suffix| lower.ends_with(suffix))
            {
                continue;
            }
            if !self.full {
                self.paths.insert(parts.join("/"));
            }
            if self.paths.len() > MAX_PATHS {
                self.paths.clear();
                self.full = true;
            }
            self.touch(now);
        }
    }
    fn touch(&mut self, now: Instant) {
        self.first.get_or_insert(now);
        self.last = Some(now);
    }
    fn take(&mut self, now: Instant, available: bool) -> Option<Changes> {
        let (Some(first), Some(last)) = (self.first, self.last) else {
            return None;
        };
        if now.duration_since(last) < QUIET && now.duration_since(first) < MAX_WAIT {
            return None;
        }
        let result = Changes {
            paths: std::mem::take(&mut self.paths).into_iter().collect(),
            full: self.full,
            available,
        };
        self.full = false;
        self.first = None;
        self.last = None;
        Some(result)
    }
}
struct WatchState {
    watcher: RecommendedWatcher,
    root: PathBuf,
    watched: BTreeSet<&'static str>,
}
pub struct DirectoryWatch {
    pending: Arc<Mutex<Pending>>,
    watcher: Option<Mutex<WatchState>>,
}
impl DirectoryWatch {
    pub fn new(root: &Path) -> Self {
        let root = root.canonicalize().unwrap_or_else(|_| root.to_owned());
        let pending = Arc::new(Mutex::new(Pending::default()));
        let events = pending.clone();
        let directory = root.clone();
        let watcher = RecommendedWatcher::new(
            move |event| {
                if let Ok(mut queue) = events.lock() {
                    queue.add(event, &directory, Instant::now());
                }
            },
            Config::default().with_follow_symlinks(false),
        )
        .ok()
        .and_then(|mut watcher| {
            let root_watched = watcher.watch(&root, RecursiveMode::NonRecursive).is_ok();
            let mut watched = BTreeSet::new();
            let mut missing = Vec::new();
            for folder in WATCH_FOLDERS {
                let path = root.join(folder);
                if watcher.watch(&path, RecursiveMode::Recursive).is_ok() {
                    watched.insert(folder);
                } else {
                    missing.push(folder);
                }
            }
            if !root_watched && watched.is_empty() {
                return None;
            }
            if !missing.is_empty()
                && let Ok(mut queue) = pending.lock()
            {
                for folder in missing {
                    queue.reattach.insert(folder);
                }
                queue.full = true;
                queue.touch(Instant::now());
            }
            Some(Mutex::new(WatchState {
                watcher,
                root,
                watched,
            }))
        });
        if watcher.is_none()
            && let Ok(mut queue) = pending.lock()
        {
            queue.full = true;
            queue.touch(Instant::now());
        }
        Self { pending, watcher }
    }
    fn process_reattach(&self, folders: BTreeSet<&'static str>) {
        let Some(state_lock) = &self.watcher else {
            return;
        };
        let Ok(mut state) = state_lock.lock() else {
            return;
        };
        for folder in folders {
            let path = state.root.join(folder);
            let valid_dir = std::fs::symlink_metadata(&path)
                .ok()
                .is_some_and(|meta| meta.is_dir() && !crate::files::is_reparse_or_symlink(&meta));
            if state.watched.remove(folder) {
                let _ = state.watcher.unwatch(&path);
            }
            if valid_dir && state.watcher.watch(&path, RecursiveMode::Recursive).is_ok() {
                state.watched.insert(folder);
            }
        }
    }
    pub fn take(&self) -> Option<Changes> {
        let reattach = {
            let mut queue = self.pending.lock().ok()?;
            std::mem::take(&mut queue.reattach)
        };
        if !reattach.is_empty() {
            self.process_reattach(reattach);
        }
        self.pending
            .lock()
            .ok()?
            .take(Instant::now(), self.watcher.is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, DataChange, ModifyKind};
    fn changed(path: &Path) -> notify::Result<Event> {
        Ok(
            Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content)))
                .add_path(path.to_owned()),
        )
    }

    #[test]
    fn coalesces_saves_ignores_reads_private_files_and_editor_temporaries() {
        let root = Path::new("/workspace");
        let start = Instant::now();
        let mut queue = Pending::default();
        for path in [
            ".repeaty/state.sqlite3-wal",
            "notes/.swap.md",
            "notes/card.md~",
            "notes/tmp.swp",
            "notes/UPPER.TMP",
            "notes/UPPER.BAK",
            "assets/FILE.PART",
            "assets/file.part",
        ] {
            queue.add(changed(&root.join(path)), root, start);
        }
        queue.add(
            Ok(Event::new(EventKind::Access(AccessKind::Read))
                .add_path(root.join("notes/card.md"))),
            root,
            start,
        );
        assert!(queue.take(start + Duration::from_secs(3), true).is_none());
        queue.add(changed(&root.join("notes/中文.md")), root, start);
        queue.add(
            changed(&root.join("notes/中文.md")),
            root,
            start + Duration::from_millis(100),
        );
        queue.add(
            changed(&root.join("assets/audio.wav")),
            root,
            start + Duration::from_millis(200),
        );
        assert!(
            queue
                .take(start + Duration::from_millis(300), true)
                .is_none()
        );
        let batch = queue
            .take(start + Duration::from_millis(500), true)
            .unwrap();
        assert_eq!(batch.paths, vec!["assets/audio.wav", "notes/中文.md"]);
        assert!(!batch.full);
        assert!(queue.take(start + Duration::from_secs(3), true).is_none());
    }
    #[test]
    fn bounded_overflow_errors_and_a_continuous_burst_request_reconciliation() {
        let root = Path::new("/workspace");
        let now = Instant::now();
        let mut queue = Pending::default();
        for i in 0..=MAX_PATHS {
            queue.add(changed(&root.join(format!("notes/{i}.md"))), root, now);
        }
        let batch = queue.take(now + QUIET, true).unwrap();
        assert!(batch.full);
        assert!(batch.paths.is_empty());
        queue.add(Err(notify::Error::generic("overflow")), root, now);
        assert!(queue.take(now + QUIET, true).unwrap().full);
        for i in 0..20 {
            queue.add(
                changed(&root.join("notes/live.md")),
                root,
                now + Duration::from_millis(i * 100),
            );
        }
        assert!(queue.take(now + MAX_WAIT, true).is_some());
    }
    #[test]
    fn real_notifications_are_available_without_loading_or_modifying_learning_data() {
        let temp = tempfile::tempdir().unwrap();
        for folder in ["notes", "sources", "assets"] {
            std::fs::create_dir(temp.path().join(folder)).unwrap();
        }
        let watcher = DirectoryWatch::new(temp.path());
        assert!(watcher.watcher.is_some());
        std::fs::write(temp.path().join("notes/中文.md"), "external save").unwrap();
        let deadline = Instant::now() + Duration::from_secs(6);
        loop {
            if let Some(batch) = watcher.take() {
                assert!(batch.available);
                assert!(batch.full || batch.paths.contains(&"notes/中文.md".into()));
                break;
            }
            assert!(Instant::now() < deadline, "missing OS notification");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    #[test]
    fn resilient_per_folder_attach_and_reattach_on_recreation() {
        let temp = tempfile::tempdir().unwrap();
        // Start with only `notes` and `assets`; `sources` is missing initially.
        std::fs::create_dir(temp.path().join("notes")).unwrap();
        std::fs::create_dir(temp.path().join("assets")).unwrap();
        let watcher = DirectoryWatch::new(temp.path());
        assert!(watcher.watcher.is_some());

        // Drain initial full reconciliation request caused by missing `sources`.
        let deadline = Instant::now() + Duration::from_secs(3);
        while watcher.take().is_none() {
            assert!(Instant::now() < deadline, "expected initial full hint");
            std::thread::sleep(Duration::from_millis(20));
        }

        // Now create `sources`, let watcher re-attach, and write a file inside `sources`.
        std::fs::create_dir(temp.path().join("sources")).unwrap();
        let attach_deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let _ = watcher.take();
            if watcher
                .watcher
                .as_ref()
                .unwrap()
                .lock()
                .unwrap()
                .watched
                .contains("sources")
            {
                break;
            }
            assert!(Instant::now() < attach_deadline, "sources failed to attach");
            std::thread::sleep(Duration::from_millis(20));
        }
        // Drain any pending batch from directory creation.
        let quiet_end = Instant::now() + QUIET + Duration::from_millis(100);
        while Instant::now() < quiet_end {
            let _ = watcher.take();
            std::thread::sleep(Duration::from_millis(20));
        }
        std::fs::write(temp.path().join("sources/new.md"), "source text").unwrap();
        let deadline = Instant::now() + Duration::from_secs(6);
        loop {
            if let Some(batch) = watcher.take() {
                assert!(batch.available);
                assert!(batch.full || batch.paths.contains(&"sources/new.md".into()));
                break;
            }
            assert!(
                Instant::now() < deadline,
                "missing notification after re-attach"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
