use crate::{
    library::Library,
    records::{Commit, Patch},
};
use serde_json::{Value, json};

const DATE: &str = "2026-10-30T00:00:00.000Z";
fn patch(store: &str, value: Value, position: i64) -> Patch {
    Patch {
        store: store.into(),
        id: value["id"].as_str().unwrap().into(),
        value: Some(value),
        position: Some(position),
        position_only: false,
    }
}
fn commit(expected_revision: i64, patches: Vec<Patch>) -> Commit {
    Commit {
        expected_revision,
        patches,
        reason: None,
        operation_history: None,
        retired: None,
    }
}
fn source(id: &str, media: &str, text: &str) -> Value {
    json!({"id":id,"title":id,"url":"","format":"plain","mediaId":media,"characters":text.len(),"createdAt":DATE})
}
fn media(id: &str, text: &str) -> Value {
    json!({"id":id,"name":id,"type":"text/plain","size":text.len(),"createdAt":DATE})
}
fn note() -> Value {
    json!({"id":"note","deckId":"deck","type":"basic","front":"question","back":"answer","format":"plain","tags":[],"frontMedia":[],"backMedia":[],"createdAt":DATE,"updatedAt":DATE,
        "excerpt":{"sourceId":"book","start":0,"end":4,"quote":"same"}})
}
fn card() -> Value {
    json!({"id":"card","noteId":"note","variant":"forward","schedule":{"due":DATE,"stability":12,"difficulty":4,"elapsed_days":3,"scheduled_days":7,"learning_steps":0,"reps":5,"lapses":1,"state":2},"suspended":false,"leech":false,"createdAt":DATE,"updatedAt":DATE})
}
fn retired() -> Value {
    json!({"revision":0,"note":note(),"document":null,"cards":[card()],"reviews":[],"practices":[],"attempts":[],"media":[]})
}
fn setup(kind: &str) -> (tempfile::TempDir, Library, Value) {
    let directory = tempfile::tempdir().unwrap();
    let mut library = Library::create(directory.path()).unwrap();
    let mut current = source("book", "latest", "same latest text");
    current["versions"] = json!([
        {"title":"book","url":"","format":"plain","mediaId":"first","characters":15,"acceptedAt":DATE},
        {"title":"book","url":"","format":"plain","mediaId":"middle","characters":16,"acceptedAt":DATE}
    ]);
    let mut patches = Vec::new();
    for (position, (id, body)) in [
        ("first", "same first text"),
        ("middle", "same middle text"),
        ("latest", "same latest text"),
        ("excerpt", "same"),
    ]
    .into_iter()
    .enumerate()
    {
        library
            .db
            .put_media(id, "text/plain", body.as_bytes())
            .unwrap();
        patches.push(patch("media", media(id, body), position as i64));
    }
    patches.push(patch("sources", current.clone(), 0));
    let retired = if kind == "retired" {
        Some(vec![retired()])
    } else {
        if kind == "note" {
            patches.push(patch("decks", json!({"id":"deck","name":"Deck","description":"","color":"sage","createdAt":DATE,"newLimit":20,"reviewLimit":200,"burySiblings":true,"leechThreshold":8,"desiredRetention":0.9}), 0));
            patches.push(patch("notes", note(), 0));
            patches.push(patch("cards", card(), 0));
        } else {
            let mut excerpt = source("child", "excerpt", "same");
            excerpt["kind"] = json!("excerpt");
            excerpt["origin"] = json!({"sourceId":"book","start":0,"end":4});
            patches.push(patch("sources", excerpt, 1));
        }
        None
    };
    let mut initial = commit(0, patches);
    initial.retired = retired;
    library.db.commit(initial).unwrap();
    (directory, library, current)
}

#[test]
fn unversioned_references_cannot_rebind_when_the_first_snapshot_is_removed_or_reordered() {
    for kind in ["note", "source", "retired"] {
        let (_directory, mut library, current) = setup(kind);
        for reorder in [false, true] {
            let mut changed = current.clone();
            if reorder {
                changed["versions"].as_array_mut().unwrap().reverse();
            } else {
                changed["versions"].as_array_mut().unwrap().remove(0);
            }
            assert!(
                library
                    .db
                    .commit(commit(1, vec![patch("sources", changed, 0)]))
                    .is_err(),
                "{kind} silently rebound its first snapshot, reorder={reorder}"
            );
            let saved = library.db.load().unwrap();
            assert_eq!(saved["revision"], 1);
            assert_eq!(saved["library"]["sources"][0], current);
        }
    }
}

#[test]
fn unversioned_references_allow_removing_an_unreferenced_snapshot_and_promoting_the_same_identity()
{
    for kind in ["note", "source", "retired"] {
        let (_directory, mut library, mut current) = setup(kind);
        current["versions"].as_array_mut().unwrap().remove(1);
        library
            .db
            .commit(commit(1, vec![patch("sources", current, 0)]))
            .unwrap();
        // The first identity can become current without changing where an old quote resolves.
        let promoted = source("book", "first", "same first text");
        library
            .db
            .commit(commit(2, vec![patch("sources", promoted.clone(), 0)]))
            .unwrap();
        let saved = library.db.load().unwrap();
        assert_eq!(saved["revision"], 3);
        assert_eq!(saved["library"]["sources"][0], promoted);
    }
}

#[test]
fn portable_replacement_can_rekey_unversioned_reference_snapshots_atomically() {
    for kind in ["note", "source", "retired"] {
        let (_directory, mut library, mut current) = setup(kind);
        let mut patches = Vec::new();
        for (position, (id, body)) in [
            ("restored-first", "same first text"),
            ("restored-middle", "same middle text"),
            ("restored-latest", "same latest text"),
        ]
        .into_iter()
        .enumerate()
        {
            library
                .db
                .put_media(id, "text/plain", body.as_bytes())
                .unwrap();
            patches.push(patch("media", media(id, body), position as i64 + 4));
        }
        current["mediaId"] = json!("restored-latest");
        current["versions"][0]["mediaId"] = json!("restored-first");
        current["versions"][1]["mediaId"] = json!("restored-middle");
        patches.push(patch("sources", current.clone(), 0));
        let mut restored = commit(1, patches);
        restored.retired = Some(if kind == "retired" {
            vec![retired()]
        } else {
            vec![]
        });
        library.db.commit(restored).unwrap();
        let saved = library.db.load().unwrap();
        assert_eq!(saved["revision"], 2);
        assert_eq!(saved["library"]["sources"][0], current);
    }
}

#[test]
fn plugin_note_with_empty_variant_locators_is_accepted_without_excerpt() {
    let directory = tempfile::tempdir().unwrap();
    let mut library = Library::create(directory.path()).unwrap();
    let deck = json!({
        "id": "deck-1",
        "name": "Deck",
        "description": "",
        "color": "sage",
        "createdAt": DATE,
        "newLimit": 20,
        "reviewLimit": 200,
        "burySiblings": true,
        "leechThreshold": 8,
        "desiredRetention": 0.9
    });
    let note = json!({
        "id": "note-plugin",
        "deckId": "deck-1",
        "type": "plugin",
        "format": "plain",
        "front": "Question",
        "back": "Answer",
        "tags": [],
        "frontMedia": [],
        "backMedia": [],
        "plugin": {
            "id": "demo-plugin",
            "version": 1,
            "data": {},
            "variants": ["a"],
            "variantLocators": {}
        },
        "createdAt": DATE,
        "updatedAt": DATE
    });
    library
        .db
        .commit(commit(
            0,
            vec![patch("decks", deck, 0), patch("notes", note.clone(), 0)],
        ))
        .unwrap();
    assert_eq!(library.db.load().unwrap()["library"]["notes"][0], note);
}

#[test]
fn database_sets_full_sync_upgrades_history_index_and_enforces_incremental_positions() {
    let directory = tempfile::tempdir().unwrap();
    let library = Library::create(directory.path()).unwrap();

    // PRAGMA synchronous = FULL (2).
    let sync_mode: i64 = library
        .db
        .connection
        .pragma_query_value(None, "synchronous", |r| r.get(0))
        .unwrap();
    assert_eq!(sync_mode, 2);

    // history_store index is (store, revision) and upgrades legacy (store, id).
    let index_sql: String = library
        .db
        .connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name='history_store'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(index_sql.contains("(store,revision)"));

    library
        .db
        .connection
        .execute_batch("DROP INDEX history_store; CREATE INDEX history_store ON history(store,id);")
        .unwrap();
    drop(library);
    let mut library = Library::open(directory.path()).unwrap();
    let upgraded_sql: String = library
        .db
        .connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name='history_store'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(upgraded_sql.contains("(store,revision)"));

    // Hot JSON foreign-key indexes exist.
    for index in [
        "reviews_practice",
        "practices_review",
        "sources_origin",
        "sources_parent",
        "sources_folder",
        "notes_excerpt_source",
        "material_folders_parent",
        "material_receipts_op",
        "automation_receipts_req",
        "sources_media",
    ] {
        let exists: bool = library
            .db
            .connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name=?1)",
                [index],
                |r| r.get(0),
            )
            .unwrap();
        assert!(exists, "missing index {index}");
    }

    // Incremental position contiguity: insert, swap, update in-place, delete+compact, reject gaps/dups.
    let deck = |id: &str| {
        json!({
            "id": id,
            "name": id,
            "description": "",
            "color": "sage",
            "createdAt": DATE,
            "newLimit": 20,
            "reviewLimit": 200,
            "burySiblings": true,
            "leechThreshold": 8,
            "desiredRetention": 0.9
        })
    };
    // Reject gap on insert (position 1 into empty store).
    assert!(
        library
            .db
            .commit(commit(0, vec![patch("decks", deck("d0"), 1)]))
            .is_err()
    );
    // Reject negative position.
    assert!(
        library
            .db
            .commit(commit(0, vec![patch("decks", deck("d0"), -1)]))
            .is_err()
    );
    // Reject position >= store_limit("decks") (1000).
    assert!(
        library
            .db
            .commit(commit(0, vec![patch("decks", deck("d0"), 1000)]))
            .is_err()
    );
    // Insert 3 decks at 0, 1, 2.
    library
        .db
        .commit(commit(
            0,
            vec![
                patch("decks", deck("d0"), 0),
                patch("decks", deck("d1"), 1),
                patch("decks", deck("d2"), 2),
            ],
        ))
        .unwrap();
    // Reject overwriting an occupied position without moving its occupant.
    assert!(
        library
            .db
            .commit(commit(1, vec![patch("decks", deck("d3"), 1)]))
            .is_err()
    );
    // Reject deleting position 0 without compacting remaining positions.
    assert!(
        library
            .db
            .commit(commit(
                1,
                vec![Patch {
                    store: "decks".into(),
                    id: "d0".into(),
                    position: None,
                    value: None,
                    position_only: false,
                }]
            ))
            .is_err()
    );
    // Swap d0 (0) and d2 (2) via position_only.
    library
        .db
        .commit(commit(
            1,
            vec![
                Patch {
                    store: "decks".into(),
                    id: "d0".into(),
                    position: Some(2),
                    value: None,
                    position_only: true,
                },
                Patch {
                    store: "decks".into(),
                    id: "d2".into(),
                    position: Some(0),
                    value: None,
                    position_only: true,
                },
            ],
        ))
        .unwrap();
    // In-place update keeping same position.
    let mut updated = deck("d1");
    updated["name"] = json!("Renamed");
    library
        .db
        .commit(commit(2, vec![patch("decks", updated, 1)]))
        .unwrap();
    // Delete d1 (pos 1) and shift d0 (pos 2 -> 1).
    library
        .db
        .commit(commit(
            3,
            vec![
                Patch {
                    store: "decks".into(),
                    id: "d1".into(),
                    position: None,
                    value: None,
                    position_only: false,
                },
                Patch {
                    store: "decks".into(),
                    id: "d0".into(),
                    position: Some(1),
                    value: None,
                    position_only: true,
                },
            ],
        ))
        .unwrap();
    let loaded = library.db.load().unwrap();
    assert_eq!(loaded["library"]["decks"][0]["id"], "d2");
    assert_eq!(loaded["library"]["decks"][1]["id"], "d0");

    // Verify aligned media store_limit allows positions beyond 500_000 (up to 1_599_999).
    assert_eq!(super::store_limit("media"), 1_600_000);
    assert_eq!(super::store_limit("decks"), 1_000);
}

#[test]
fn additive_checkpoint_schema_upgrade_preserves_existing_rows_and_backfills_kind() {
    use rusqlite::Connection;
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("state.sqlite3");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "PRAGMA user_version = 10;
         CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
         INSERT INTO workspace VALUES(1, 5);
         CREATE TABLE checkpoints (id TEXT PRIMARY KEY, revision INTEGER NOT NULL UNIQUE, created_at TEXT NOT NULL, reason TEXT NOT NULL, cards INTEGER NOT NULL, notes INTEGER NOT NULL);
         INSERT INTO checkpoints VALUES('c1', 1, '2026-10-01T00:00:00Z', '自动备份', 2, 1);
         INSERT INTO checkpoints VALUES('c2', 2, '2026-10-02T00:00:00Z', '手动快照', 2, 1);
         INSERT INTO checkpoints VALUES('c3', 3, '2026-10-03T00:00:00Z', '恢复快照前', 2, 1);
         INSERT INTO checkpoints VALUES('c4', 4, '2026-10-04T00:00:00Z', '编辑笔记前', 2, 1);",
    )
    .unwrap();
    drop(conn);

    let assets = Arc::new(
        cap_std::fs::Dir::open_ambient_dir(dir.path(), cap_std::ambient_authority()).unwrap(),
    );
    let db = crate::records::Database::open(&db_path, assets).unwrap();
    let list = db.checkpoint_list().unwrap();
    let cps = list["checkpoints"].as_array().unwrap();
    assert_eq!(cps.len(), 4);
    let by_id = |id: &str| cps.iter().find(|c| c["id"] == id).unwrap();
    assert_eq!(by_id("c1")["kind"], "scheduled");
    assert_eq!(by_id("c1")["reason"], "定时快照");
    assert_eq!(by_id("c2")["kind"], "manual");
    assert_eq!(by_id("c3")["kind"], "safety");
    assert_eq!(by_id("c4")["kind"], "operation");
    assert_eq!(by_id("c4")["sources"], 0);
    assert_eq!(by_id("c4")["pinned"], false);
}

#[test]
fn checkpoint_lifecycle_supports_source_only_accurate_space_accounting_diff_and_prune() {
    use crate::records::{
        CheckpointCreate, CheckpointPolicy, CheckpointPruneRules, CheckpointUpdate,
    };
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::create(dir.path()).unwrap();

    // Source-only library (0 cards, 0 notes, 1 source) can create a manual checkpoint.
    let body = "Source reading text";
    library
        .db
        .put_media("m-src", "text/plain", body.as_bytes())
        .unwrap();
    library
        .db
        .commit(commit(
            0,
            vec![
                patch("media", media("m-src", body), 0),
                patch("sources", source("s-1", "m-src", body), 0),
            ],
        ))
        .unwrap();
    let created = library
        .db
        .checkpoint_create(CheckpointCreate {
            label: Some("Source milestone".into()),
            note: Some("Before adding cards".into()),
            pinned: true,
        })
        .unwrap();
    assert_eq!(created["created"], true);
    assert_eq!(created["checkpoint"]["kind"], "manual");
    assert_eq!(created["checkpoint"]["sources"], 1);
    assert_eq!(created["checkpoint"]["notes"], 0);
    assert_eq!(created["checkpoint"]["cards"], 0);
    assert_eq!(created["checkpoint"]["label"], "Source milestone");
    assert_eq!(created["checkpoint"]["note"], "Before adding cards");
    assert_eq!(created["checkpoint"]["pinned"], true);
    let cp1_id = created["checkpoint"]["id"].as_str().unwrap().to_owned();

    // Creating again at the exact same revision returns created=false truthfully.
    let duplicate = library
        .db
        .checkpoint_create(CheckpointCreate {
            label: Some("Should not overwrite".into()),
            note: None,
            pinned: false,
        })
        .unwrap();
    assert_eq!(duplicate["created"], false);
    assert_eq!(duplicate["checkpoint"]["id"], cp1_id);
    assert_eq!(duplicate["checkpoint"]["label"], "Source milestone");
    assert_eq!(duplicate["checkpoint"]["pinned"], true);

    // Add deck + 3 notes across commits, generating reverse-delta history rows.
    let deck = json!({
        "id": "d1",
        "name": "Deck 1",
        "description": "",
        "color": "sage",
        "createdAt": DATE,
        "newLimit": 20,
        "reviewLimit": 200,
        "burySiblings": true,
        "leechThreshold": 8,
        "desiredRetention": 0.9
    });
    let make_note = |id: &str, front: &str, back: &str| {
        json!({
            "id": id,
            "deckId": "d1",
            "type": "basic",
            "format": "plain",
            "front": front,
            "back": back,
            "tags": [],
            "frontMedia": [],
            "backMedia": [],
            "createdAt": DATE,
            "updatedAt": DATE
        })
    };
    let n1 = make_note("n1", "Question 1", &"A".repeat(1500));
    let n2 = make_note("n2", "Question 2", &"B".repeat(2500));
    library
        .db
        .commit(Commit {
            expected_revision: 1,
            patches: vec![
                patch("decks", deck, 0),
                patch("notes", n1.clone(), 0),
                patch("notes", n2.clone(), 1),
            ],
            reason: Some("添加笔记前".into()),
            operation_history: None,
            retired: None,
        })
        .unwrap();

    // Commit rev 3: modify n1, remove n2, add n3.
    let n1_edited = make_note("n1", "Question 1 edited", &"C".repeat(3000));
    let n3 = make_note("n3", "Question 3", &"D".repeat(1000));
    library
        .db
        .commit(Commit {
            expected_revision: 2,
            patches: vec![
                patch("notes", n1_edited.clone(), 0),
                Patch {
                    store: "notes".into(),
                    id: "n2".into(),
                    position: None,
                    value: None,
                    position_only: false,
                },
                patch("notes", n3.clone(), 1),
            ],
            reason: Some("编辑笔记前".into()),
            operation_history: None,
            retired: None,
        })
        .unwrap();

    let cp3 = library
        .db
        .checkpoint_create(CheckpointCreate {
            label: Some("After edits".into()),
            note: None,
            pinned: false,
        })
        .unwrap();
    assert_eq!(cp3["created"], true);
    let cp3_id = cp3["checkpoint"]["id"].as_str().unwrap().to_owned();

    // List checkpoints: verify totalHistoryBytes and estimatedPinnedBytes on oldest pinned cp1.
    let list = library.db.checkpoint_list().unwrap();
    let total_history = list["totalHistoryBytes"].as_u64().unwrap();
    assert!(total_history > 4000);
    let cps = list["checkpoints"].as_array().unwrap();
    // We should have rev 1 (manual pinned), rev 2 (operation), rev 3 (manual unpinned).
    let cp_rev1 = cps.iter().find(|c| c["revision"] == 1).unwrap();
    let cp_rev2 = cps.iter().find(|c| c["revision"] == 2).unwrap();
    let cp_rev2_id = cp_rev2["id"].as_str().unwrap().to_owned();
    assert!(cp_rev1["estimatedPinnedBytes"].as_u64().unwrap() > 0);
    assert_eq!(cp_rev2["estimatedPinnedBytes"], 0);

    // Diff rev 2 (has n1, n2) vs current rev 3 (has n1_edited, n3):
    // 1 modified (n1), 1 added (n3), 1 removed (n2) => totalChanged = 3.
    let diff = library.db.checkpoint_diff(&cp_rev2_id, 0, 2).unwrap();
    assert_eq!(diff["snapshotCounts"]["notes"], 2);
    assert_eq!(diff["currentCounts"]["notes"], 2);
    assert_eq!(diff["totalChanged"], 3);
    assert_eq!(diff["hasMore"], true);
    let page2 = library.db.checkpoint_diff(&cp_rev2_id, 2, 2).unwrap();
    assert_eq!(page2["hasMore"], false);
    assert_eq!(page2["removedNotes"][0]["id"], "n2");
    assert_eq!(diff["modifiedNotes"][0]["id"], "n1");
    assert_eq!(diff["addedNotes"][0]["id"], "n3");

    // Deleting the MIDDLE checkpoint (rev 2) MUST NOT free history bytes (MIN(rev) is still 1)!
    let mid_preview = library
        .db
        .checkpoint_prune(
            &CheckpointPruneRules {
                unpinned_operations: true,
                older_than_days: None,
                keep_recent_scheduled: None,
            },
            true,
        )
        .unwrap();
    assert_eq!(mid_preview["ids"], json!([cp_rev2_id]));
    assert_eq!(mid_preview["deleted"], 1);
    let mid_freed_preview = mid_preview["freedBytes"].as_u64().unwrap();
    // Should be tiny (row metadata only, strictly < 500 bytes, NOT naively totalHistory / 3!).
    assert!(
        mid_freed_preview < 500,
        "unexpected mid freed: {mid_freed_preview}"
    );
    let mid_real = library
        .db
        .checkpoint_prune(
            &CheckpointPruneRules {
                unpinned_operations: true,
                older_than_days: None,
                keep_recent_scheduled: None,
            },
            false,
        )
        .unwrap();
    assert_eq!(mid_real["freedBytes"], mid_freed_preview);

    // Pinned rev 1 must still reconstruct cleanly and its estimatedPinnedBytes now covers all history!
    let list_after_mid = library.db.checkpoint_list().unwrap();
    let cp1_after = list_after_mid["checkpoints"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == cp1_id)
        .unwrap();
    assert_eq!(cp1_after["estimatedPinnedBytes"], total_history);
    assert_eq!(
        library.db.backup(&cp1_id).unwrap()["notes"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // Update metadata: rename & unpin cp1, then delete cp1 -> frees ALL history up to rev 3!
    let updated = library
        .db
        .checkpoint_update(CheckpointUpdate {
            id: cp1_id.clone(),
            label: Some(Some("Renamed".into())),
            note: Some(None),
            pinned: Some(false),
        })
        .unwrap();
    assert_eq!(updated["label"], "Renamed");
    assert!(updated["note"].is_null());
    assert_eq!(updated["pinned"], false);
    assert_eq!(updated["estimatedPinnedBytes"], 0);

    let del_oldest = library
        .db
        .checkpoint_delete(std::slice::from_ref(&cp1_id))
        .unwrap();
    assert_eq!(del_oldest["deleted"], 1);
    assert!(del_oldest["freedBytes"].as_u64().unwrap() >= total_history);
    assert_eq!(
        library.db.checkpoint_list().unwrap()["totalHistoryBytes"],
        0
    );

    // Delete remaining checkpoint cp3 -> clean empty state.
    let del_last = library.db.checkpoint_delete(&[cp3_id]).unwrap();
    assert_eq!(del_last["deleted"], 1);
    assert_eq!(library.db.backups().unwrap().as_array().unwrap().len(), 0);

    // Policy persistence & validation.
    let custom = CheckpointPolicy {
        scheduled_interval_minutes: 15,
        keep_operation_count: 10,
        keep_operation_days: 14,
        keep_scheduled_hourly_hours: 12,
        keep_scheduled_daily_days: 5,
    };
    library.db.checkpoint_policy_set(custom.clone()).unwrap();
    assert_eq!(
        serde_json::from_value::<CheckpointPolicy>(library.db.checkpoint_policy_get().unwrap())
            .unwrap(),
        custom
    );
    assert!(
        library
            .db
            .checkpoint_policy_set(CheckpointPolicy {
                scheduled_interval_minutes: 25,
                ..custom
            })
            .is_err()
    );

    // Storage breakdown reports accurate non-zero db & attachments bytes.
    let breakdown = library.db.storage_breakdown().unwrap();
    assert!(breakdown["dbBytes"].as_u64().unwrap() > 0);
    assert_eq!(breakdown["historyBytes"], 0);
    assert_eq!(breakdown["attachmentsBytes"], body.len() as u64);
    assert_eq!(breakdown["trashBytes"], 0);
}

#[test]
fn attachment_linkage_and_retired_purge_break_the_cleanup_deadlock() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::create(dir.path()).unwrap();

    // Put an image asset and create a note referencing it.
    let img_bytes = b"fake-png-binary-payload-for-deadlock-test";
    library
        .db
        .put_media("img-1", "image/png", img_bytes)
        .unwrap();
    let deck = json!({
        "id": "d1",
        "name": "Deck",
        "description": "",
        "color": "sage",
        "createdAt": DATE,
        "newLimit": 20,
        "reviewLimit": 200,
        "burySiblings": true,
        "leechThreshold": 8,
        "desiredRetention": 0.9
    });
    let img_meta = json!({
        "id": "img-1",
        "name": "diagram.png",
        "type": "image/png",
        "size": img_bytes.len(),
        "createdAt": DATE
    });
    let note_val = json!({
        "id": "n-img",
        "deckId": "d1",
        "type": "basic",
        "format": "plain",
        "front": "With image",
        "back": "Back",
        "tags": [],
        "frontMedia": ["img-1"],
        "backMedia": [],
        "createdAt": DATE,
        "updatedAt": DATE
    });
    library
        .db
        .commit(commit(
            0,
            vec![
                patch("decks", deck, 0),
                patch("media", img_meta, 0),
                patch("notes", note_val, 0),
            ],
        ))
        .unwrap();

    // Create a checkpoint before deleting the note & media.
    let cp_before = library
        .db
        .checkpoint_create(crate::records::CheckpointCreate::default())
        .unwrap();
    let cp_before_id = cp_before["checkpoint"]["id"].as_str().unwrap().to_owned();

    // Delete note & media, capturing into retired_* tables and history at rev 2.
    let delete_patches = vec![
        Patch {
            store: "notes".into(),
            id: "n-img".into(),
            position: None,
            value: None,
            position_only: false,
        },
        Patch {
            store: "media".into(),
            id: "img-1".into(),
            position: None,
            value: None,
            position_only: false,
        },
    ];
    let capture_meta = delete_patches.clone();
    library
        .db
        .commit_callbacks(
            Commit {
                expected_revision: 1,
                patches: delete_patches,
                reason: Some("删除笔记前".into()),
                operation_history: None,
                retired: None,
            },
            |tx| crate::retirement::capture(tx, &capture_meta),
            |_| Ok(()),
        )
        .unwrap();

    // Attachment inventory must report concrete blocking checkpointIds/checkpointRevisions & retiredNoteIds!
    let inv = library
        .read(json!({"type": "attachment-inventory"}))
        .unwrap();
    let entry = inv["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "img-1")
        .unwrap();
    assert_eq!(entry["state"], "referenced");
    let reasons = entry["reasons"].as_array().unwrap();
    assert!(reasons.iter().any(|r| r == "history"));
    assert!(reasons.iter().any(|r| r == "retired"));
    assert_eq!(entry["checkpointIds"], json!([cp_before_id]));
    assert_eq!(entry["checkpointRevisions"], json!([1]));
    assert_eq!(entry["retiredNoteIds"], json!(["n-img"]));

    // Storage breakdown reflects retiredBytes > 0 and historyBytes > 0.
    let breakdown_before = library.read(json!({"type": "storage-breakdown"})).unwrap();
    assert!(breakdown_before["retiredBytes"].as_u64().unwrap() > 0);
    assert!(breakdown_before["historyBytes"].as_u64().unwrap() > 0);

    // Step 1 to break deadlock: delete the blocking checkpoint.
    library
        .write(json!({"type": "checkpoint-delete", "ids": [cp_before_id]}))
        .unwrap();
    // Step 2 to break deadlock: permanently purge the retired note.
    let purged = library
        .write(json!({"type": "retired-purge", "ids": ["n-img"]}))
        .unwrap();
    assert_eq!(purged["purged"], 1);
    assert!(purged["freedBytes"].as_u64().unwrap() > 0);

    // Now the attachment MUST be completely unreferenced (state == "unused") and trashable/purgeable!
    let inv_after = library
        .read(json!({"type": "attachment-inventory"}))
        .unwrap();
    let entry_after = inv_after["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "img-1")
        .unwrap();
    assert_eq!(entry_after["state"], "unused");
    assert!(entry_after["checkpointIds"].as_array().unwrap().is_empty());
    assert!(entry_after["retiredNoteIds"].as_array().unwrap().is_empty());
}
