use super::*;
use crate::atomic;
use rusqlite::params;
use serde_json::json;

#[test]
fn plugin_values_are_namespaced_and_survive_reopen_without_changing_legacy_values() {
    let root = tempfile::tempdir().unwrap();
    let mut library = Library::create(root.path()).unwrap();
    for ns in [
        "leetcode",
        "settings",
        "plugin:sample-plugin",
        "plugin:other",
    ] {
        library
            .write(json!({"type":"value","namespace":ns,"id":"draft","value":{"owner":ns}}))
            .unwrap();
    }
    for ns in [
        "plugin:",
        "plugin:../escape",
        "plugin:Upper",
        "plugin:1bad",
        "foreign",
    ] {
        assert!(
            library
                .write(json!({"type":"value","namespace":ns,"id":"draft","value":1}))
                .is_err()
        );
    }
    drop(library);
    let mut library = Library::open(root.path()).unwrap();
    for ns in [
        "leetcode",
        "settings",
        "plugin:sample-plugin",
        "plugin:other",
    ] {
        assert_eq!(
            library
                .read(json!({"type":"value","namespace":ns,"id":"draft"}))
                .unwrap(),
            json!({"owner":ns})
        );
    }
    library
        .write(json!({"type":"value","namespace":"plugin:sample-plugin","id":"draft","value":null}))
        .unwrap();
    assert_eq!(
        library
            .read(json!({"type":"value","namespace":"plugin:other","id":"draft"}))
            .unwrap(),
        json!({"owner":"plugin:other"})
    );
}

fn fixture(
    old: &str,
    next: Option<&str>,
) -> (tempfile::TempDir, Library, PathBuf, PathBuf, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let library = Library::create(root.path()).unwrap();
    let path = "notes/test.md";
    let target = root.path().join(path);
    files::write_new(&target, old.as_bytes()).unwrap();
    let operation = Uuid::new_v4().to_string();
    let hash = next.map(|raw| library.store_object(raw).unwrap());
    library
        .db
        .connection
        .execute(
            "INSERT INTO publications(operation,path,hash,expected) VALUES(?1,?2,?3,?4)",
            params![operation, path, hash, files::digest(old.as_bytes())],
        )
        .unwrap();
    let slot = format!("{operation}-{}", files::digest(path.as_bytes()));
    let candidate = root.path().join(".repeaty/staging").join(&slot);
    let retained = root
        .path()
        .join(".repeaty/retained")
        .join(format!("{slot}.md"));
    (root, library, target, candidate, retained)
}

#[test]
fn restart_after_exchange_prunes_non_conflict_and_retains_conflict_displaced_inode() {
    // Non-conflict exchange completes cleanly and prunes done retained residue.
    let (root, library, target, candidate, retained) =
        fixture("editor original", Some("accepted next"));
    files::write_new(&candidate, b"accepted next").unwrap();
    atomic::replace_preserving(&target, &candidate, &retained).unwrap();
    drop(library);
    let mut reopened = Library::open(root.path()).unwrap();
    reopened.recover().unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"accepted next");
    assert!(!candidate.exists());
    assert!(!retained.exists());
    assert_eq!(reopened.attention().unwrap(), json!([]));

    // Conflict exchange (editor edited target just before exchange) preserves displaced inode.
    let (root, library, target, candidate, retained) =
        fixture("editor original", Some("accepted next"));
    fs::write(&target, b"last moment editor edit").unwrap();
    files::write_new(&candidate, b"accepted next").unwrap();
    atomic::replace_preserving(&target, &candidate, &retained).unwrap();
    drop(library);
    let reopened = Library::open(root.path()).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"accepted next");
    assert_eq!(fs::read(&retained).unwrap(), b"last moment editor edit");
    assert_eq!(reopened.attention().unwrap()[0]["status"], "conflict");
}

#[test]
fn recovery_does_not_replace_a_later_external_edit() {
    let (root, library, target, candidate, retained) = fixture("original", Some("accepted"));
    files::write_new(&candidate, b"accepted").unwrap();
    atomic::replace_preserving(&target, &candidate, &retained).unwrap();
    fs::write(&target, b"edited after publication").unwrap();
    drop(library);
    let reopened = Library::open(root.path()).unwrap();
    assert_eq!(fs::read(target).unwrap(), b"edited after publication");
    assert_eq!(fs::read(retained).unwrap(), b"original");
    assert_eq!(reopened.attention().unwrap()[0]["status"], "conflict");
}

#[test]
fn interrupted_candidate_and_deletion_resume_once() {
    let (root, library, target, candidate, retained) = fixture("original", Some("next"));
    files::write_new(&candidate, b"next").unwrap();
    drop(library);
    let mut reopened = Library::open(root.path()).unwrap();
    reopened.recover().unwrap();
    assert_eq!(fs::read(target).unwrap(), b"next");
    assert!(!retained.exists());
    assert!(!candidate.exists());
    let (root, library, target, _, retained) = fixture("delete original", None);
    atomic::publish_new(&target, &retained).unwrap();
    drop(library);
    let reopened = Library::open(root.path()).unwrap();
    assert!(!target.exists());
    assert!(!retained.exists());
    assert_eq!(reopened.attention().unwrap(), json!([]));
}

#[test]
fn corrupt_partial_staging_candidate_is_recreated_and_published() {
    let (root, library, target, candidate, retained) = fixture("original", Some("next"));
    // Simulate a partial/corrupt staging file from a crash before atomic staging.
    files::write_new(&candidate, b"trunc").unwrap();
    drop(library);
    let reopened = Library::open(root.path()).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"next");
    assert!(!candidate.exists());
    assert!(!retained.exists());
    assert_eq!(reopened.attention().unwrap(), json!([]));
}

#[test]
fn open_recovery_isolates_per_row_fs_errors_instead_of_bricking_workspace() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::create(root.path()).unwrap();
    let ok_hash = library.store_object("healthy body").unwrap();
    let bad_hash = library.store_object("bad body").unwrap();
    // Row 1: missing nested parent directory.
    library
        .db
        .connection
        .execute(
            "INSERT INTO publications(operation,path,hash,expected) VALUES(?1,?2,?3,?4)",
            params![
                Uuid::new_v4().to_string(),
                "notes/missing-dir/doc.md",
                bad_hash,
                Option::<String>::None
            ],
        )
        .unwrap();
    // Row 2: oversized working file (> MAX_TEXT_BYTES).
    let huge_path = root.path().join("notes/huge.md");
    let huge = fs::File::create(&huge_path).unwrap();
    huge.set_len(files::MAX_TEXT_BYTES + 10).unwrap();
    library
        .db
        .connection
        .execute(
            "INSERT INTO publications(operation,path,hash,expected) VALUES(?1,?2,?3,?4)",
            params![
                Uuid::new_v4().to_string(),
                "notes/huge.md",
                bad_hash,
                Option::<String>::None
            ],
        )
        .unwrap();
    // Row 3: symlink target (Unix).
    #[cfg(unix)]
    let _outside = {
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("outside.md");
        fs::write(&secret, b"outside").unwrap();
        std::os::unix::fs::symlink(&secret, root.path().join("notes/symlink.md")).unwrap();
        library
            .db
            .connection
            .execute(
                "INSERT INTO publications(operation,path,hash,expected) VALUES(?1,?2,?3,?4)",
                params![
                    Uuid::new_v4().to_string(),
                    "notes/symlink.md",
                    bad_hash,
                    Option::<String>::None
                ],
            )
            .unwrap();
        outside
    };
    // Row 4: healthy new publication should still succeed!
    library
        .db
        .connection
        .execute(
            "INSERT INTO publications(operation,path,hash,expected) VALUES(?1,?2,?3,?4)",
            params![
                Uuid::new_v4().to_string(),
                "notes/healthy.md",
                ok_hash,
                Option::<String>::None
            ],
        )
        .unwrap();
    drop(library);

    let reopened = Library::open(root.path()).unwrap();
    assert_eq!(
        fs::read(root.path().join("notes/healthy.md")).unwrap(),
        b"healthy body"
    );
    let attention = reopened.attention().unwrap();
    let entries = attention.as_array().unwrap();
    assert!(
        entries
            .iter()
            .any(|e| e["path"] == "notes/missing-dir/doc.md" && e["status"] == "conflict")
    );
    assert!(
        entries
            .iter()
            .any(|e| e["path"] == "notes/huge.md" && e["status"] == "conflict")
    );
    #[cfg(unix)]
    assert!(
        entries
            .iter()
            .any(|e| e["path"] == "notes/symlink.md" && e["status"] == "conflict")
    );
    assert!(!entries.iter().any(|e| e["path"] == "notes/healthy.md"));
}

#[test]
fn guard_rejects_replaced_managed_members() {
    for name in ["workspace.json", ".repeaty/state.sqlite3", "assets"] {
        let root = tempfile::tempdir().unwrap();
        let library = Library::create(root.path()).unwrap();
        let member = root.path().join(name);
        let moved = fs::rename(&member, root.path().join("old"));
        if cfg!(windows)
            && name == ".repeaty/state.sqlite3"
            && moved.as_ref().is_err_and(|error| {
                error.kind() == io::ErrorKind::PermissionDenied
                    || matches!(error.raw_os_error(), Some(32 | 33))
            })
        {
            // Open SQLite files can also report ERROR_SHARING_VIOLATION (32)
            // or ERROR_LOCK_VIOLATION (33), classified as Uncategorized by Rust.
            library.guard(&library.token).unwrap();
            continue;
        }
        moved.unwrap();
        if name == "assets" {
            fs::create_dir(&member).unwrap();
        } else {
            fs::write(&member, b"replacement").unwrap();
        }
        assert_eq!(
            library.guard(&library.token).unwrap_err().0,
            "workspace-identity-changed"
        );
    }
}

#[test]
fn guard_detects_unlinked_or_replaced_workspace_lock() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::create(root.path()).unwrap();
    let lock = root.path().join(".repeaty/workspace.lock");
    if fs::remove_file(&lock).is_ok() {
        assert_eq!(
            library.guard(&library.token).unwrap_err().0,
            "workspace-missing"
        );
        fs::write(&lock, b"").unwrap();
        assert_eq!(
            library.guard(&library.token).unwrap_err().0,
            "workspace-identity-changed"
        );
    }
}

#[cfg(unix)]
#[test]
fn open_rejects_symlinked_workspace_lock() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::create(root.path()).unwrap();
    drop(library);
    let lock = root.path().join(".repeaty/workspace.lock");
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("target.lock");
    fs::write(&target, b"").unwrap();
    fs::remove_file(&lock).unwrap();
    std::os::unix::fs::symlink(&target, &lock).unwrap();
    assert_eq!(Library::open(root.path()).err().unwrap().0, "unsafe-file");
}
