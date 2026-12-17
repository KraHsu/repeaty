use super::STORES;
use crate::{
    db_util,
    error::{Error, Result},
};
use rusqlite::{Connection, Transaction};
use std::collections::HashSet;
use std::time::Duration;

fn store_relation(store: &str) -> &'static str {
    match store {
        "notes" => {
            ", deck_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.deckId')) STORED REFERENCES decks(id) DEFERRABLE INITIALLY DEFERRED"
        }
        "cards" => {
            ", note_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.noteId')) STORED REFERENCES notes(id) DEFERRABLE INITIALLY DEFERRED"
        }
        "reviews" => {
            ", card_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.cardId')) STORED REFERENCES cards(id) DEFERRABLE INITIALLY DEFERRED"
        }
        "practices" => {
            ", card_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.cardId')) STORED REFERENCES cards(id) DEFERRABLE INITIALLY DEFERRED"
        }
        "attempts" => {
            ", practice_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.practiceId')) STORED REFERENCES practices(id) DEFERRABLE INITIALLY DEFERRED"
        }
        "sources" => {
            ", media_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.mediaId')) STORED REFERENCES media(id) DEFERRABLE INITIALLY DEFERRED"
        }
        "media" => ", FOREIGN KEY(id) REFERENCES assets(id) DEFERRABLE INITIALLY DEFERRED",
        _ => "",
    }
}

pub(super) fn initialize(connection: &mut Connection) -> Result<()> {
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    let version: u32 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > 18 {
        return Err(Error::invalid());
    }
    let tx = connection.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL); INSERT OR IGNORE INTO workspace VALUES(1,0);
            CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, mime TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS checkpoints (id TEXT PRIMARY KEY, revision INTEGER NOT NULL UNIQUE, created_at TEXT NOT NULL, reason TEXT NOT NULL, cards INTEGER NOT NULL, notes INTEGER NOT NULL, label TEXT, note TEXT, pinned INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'operation', sources INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS checkpoint_policy (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS history (revision INTEGER NOT NULL, store TEXT NOT NULL, id TEXT NOT NULL, position INTEGER, data TEXT, PRIMARY KEY(revision,store,id));
            CREATE TABLE IF NOT EXISTS operation_history (id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);",
    )?;
    let checkpoint_columns: HashSet<String> = {
        let mut stmt = tx.prepare("PRAGMA table_info(checkpoints)")?;
        stmt.query_map([], |row| row.get::<_, String>(1))?
            .collect::<std::result::Result<HashSet<_>, _>>()?
    };
    if !checkpoint_columns.contains("label") {
        tx.execute_batch("ALTER TABLE checkpoints ADD COLUMN label TEXT;")?;
    }
    if !checkpoint_columns.contains("note") {
        tx.execute_batch("ALTER TABLE checkpoints ADD COLUMN note TEXT;")?;
    }
    if !checkpoint_columns.contains("pinned") {
        tx.execute_batch("ALTER TABLE checkpoints ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;")?;
    }
    let added_kind = !checkpoint_columns.contains("kind");
    if added_kind {
        tx.execute_batch(
            "ALTER TABLE checkpoints ADD COLUMN kind TEXT NOT NULL DEFAULT 'operation';",
        )?;
    }
    if !checkpoint_columns.contains("sources") {
        tx.execute_batch("ALTER TABLE checkpoints ADD COLUMN sources INTEGER NOT NULL DEFAULT 0;")?;
    }
    if added_kind {
        tx.execute_batch(
            "UPDATE checkpoints SET kind = CASE
                WHEN reason = '手动快照' THEN 'manual'
                WHEN reason IN ('自动备份', '定时快照') THEN 'scheduled'
                WHEN reason IN ('恢复快照前', '恢复备份前', '升级前快照', '自动化修改前') THEN 'safety'
                ELSE 'operation'
            END;
            UPDATE checkpoints SET reason = '定时快照' WHERE reason = '自动备份';",
        )?;
    }
    let history_index_sql = db_util::schema_object_sql(&tx, "index", "history_store")?;
    if history_index_sql
        .as_deref()
        .is_some_and(|sql| !sql.contains("revision"))
    {
        tx.execute_batch("DROP INDEX history_store;")?;
    }
    tx.execute_batch("CREATE INDEX IF NOT EXISTS history_store ON history(store,revision);")?;
    for store in STORES {
        let relation = store_relation(store);
        tx.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS {store} (id TEXT PRIMARY KEY, position INTEGER NOT NULL CHECK(position>=0), data TEXT NOT NULL CHECK(json_valid(data)){relation}); CREATE INDEX IF NOT EXISTS {store}_position ON {store}(position);"
        ))?;
    }
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS source_drafts(id TEXT PRIMARY KEY,data TEXT NOT NULL);",
    )?;
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS notes_deck ON notes(deck_id);
             CREATE INDEX IF NOT EXISTS cards_note ON cards(note_id);
             CREATE INDEX IF NOT EXISTS reviews_card ON reviews(card_id);
             CREATE INDEX IF NOT EXISTS practices_card ON practices(card_id);
             CREATE INDEX IF NOT EXISTS attempts_practice ON attempts(practice_id);
             CREATE INDEX IF NOT EXISTS sources_media ON sources(media_id);
             CREATE INDEX IF NOT EXISTS reviews_practice ON reviews(json_extract(data,'$.practiceId'));
             CREATE INDEX IF NOT EXISTS practices_review ON practices(json_extract(data,'$.reviewId'));
             CREATE INDEX IF NOT EXISTS sources_origin ON sources(json_extract(data,'$.origin.sourceId'));
             CREATE INDEX IF NOT EXISTS sources_parent ON sources(json_extract(data,'$.parentSourceId'));
             CREATE INDEX IF NOT EXISTS sources_folder ON sources(json_extract(data,'$.folderId'));
             CREATE INDEX IF NOT EXISTS notes_excerpt_source ON notes(json_extract(data,'$.excerpt.sourceId'));
             CREATE INDEX IF NOT EXISTS material_folders_parent ON materialFolders(json_extract(data,'$.parentId'));
             CREATE INDEX IF NOT EXISTS material_receipts_op ON materialReceipts(json_extract(data,'$.pluginId'),json_extract(data,'$.kind'),json_extract(data,'$.operationId'));
             CREATE INDEX IF NOT EXISTS automation_receipts_req ON automationReceipts(json_extract(data,'$.actorId'),json_extract(data,'$.requestId'));",
    )?;
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS sources_connection ON sources(json_extract(data,'$.binding.connectionId'),json_extract(data,'$.binding.key')); CREATE INDEX IF NOT EXISTS candidates_connection ON sourceCandidates(json_extract(data,'$.connectionId'),json_extract(data,'$.key')); CREATE INDEX IF NOT EXISTS candidates_source ON sourceCandidates(json_extract(data,'$.sourceId'));",
    )?;
    tx.pragma_update(None, "user_version", version.max(10))?;
    tx.commit()?;
    Ok(())
}

pub(super) fn raise_user_version(tx: &Transaction<'_>, minimum: u32) -> Result<()> {
    let version: u32 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
    tx.pragma_update(None, "user_version", version.max(minimum))?;
    Ok(())
}
