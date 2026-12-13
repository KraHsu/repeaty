//! Immutable transaction journal. Receiving does not modify the accepted learning projection.
use crate::{
    db_util,
    error::{Error, Result},
    records::STORES,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const EVENT_SPLIT_TARGET_BYTES: usize = 4 * 1024 * 1024;
const MAX_EVENT_PLAINTEXT_BYTES: usize = 10 * 1024 * 1024;
const MAX_LIST_BATCH_BYTES: usize = 8 * 1024 * 1024;
const MAX_CHANGES_PER_EVENT: usize = 10_000;

pub type Clock = BTreeMap<String, u64>;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Apply {
    pub expected_clock: Clock,
    pub clock: Clock,
    pub applied_ids: Vec<String>,
    pub values: Value,
    pub resolutions: Vec<Value>,
    pub retired_media: BTreeMap<String, Value>,
}
fn fail(code: &'static str) -> Error {
    Error(code)
}
pub fn schema(db: &Connection) -> Result<()> {
    db.execute_batch("SAVEPOINT sync_schema;")?;
    let res = (|| -> Result<()> {
        crate::sync_objects::schema(db)?;
        for (table, create_sql) in [
            (
                "sync_state",
                "CREATE TABLE sync_state(id INTEGER PRIMARY KEY CHECK(id=1),group_id TEXT NOT NULL,clock TEXT NOT NULL);",
            ),
            (
                "sync_events",
                "CREATE TABLE sync_events(cursor INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,device TEXT NOT NULL,sequence INTEGER NOT NULL,data TEXT NOT NULL,UNIQUE(device,sequence));",
            ),
            (
                "sync_archives",
                "CREATE TABLE sync_archives(group_id TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(group_id,id));",
            ),
            (
                "sync_changes",
                "CREATE TABLE sync_changes(store TEXT NOT NULL,id TEXT NOT NULL,before TEXT,after TEXT,position INTEGER,before_position INTEGER,PRIMARY KEY(store,id));",
            ),
        ] {
            if !db_util::table_exists(db, table)? {
                db.execute_batch(create_sql)?;
            }
        }
        if !db
            .prepare(
                "SELECT name FROM pragma_table_info('sync_changes') WHERE name='before_position'",
            )?
            .exists([])?
        {
            db.execute_batch("ALTER TABLE sync_changes ADD COLUMN before_position INTEGER;")?;
        }
        for store in STORES {
            trigger(
                db,
                store,
                &format!("'{store}'"),
                "id",
                "data",
                "position",
                "1",
            )?;
        }
        for (table, store, data, position) in [
            ("retired_notes", "'retired:notes'", "data", "0"),
            ("retired_cards", "'retired:cards'", "data", "0"),
            ("retired_records", "'retired:'||$store", "data", "position"),
            ("retired_media", "'retired:media'", "data", "0"),
            (
                "retired_documents",
                "'retired:documents'",
                "json_object('id',$id,'kind','note','path',$path,'hash',$hash)",
                "0",
            ),
            ("values_store", "'values:'||$namespace", "data", "0"),
        ] {
            if db_util::table_exists(db, table)? {
                trigger(
                    db,
                    table,
                    store,
                    "id",
                    data,
                    position,
                    if table == "values_store" {
                        "($namespace LIKE 'plugin:%' OR ($namespace='settings' AND $id LIKE 'plugin:%'))"
                    } else {
                        "1"
                    },
                )?;
            }
        }
        Ok(())
    })();
    match res {
        Ok(()) => {
            db.execute_batch("RELEASE SAVEPOINT sync_schema;")?;
            Ok(())
        }
        Err(err) => {
            let _ = db
                .execute_batch("ROLLBACK TO SAVEPOINT sync_schema; RELEASE SAVEPOINT sync_schema;");
            Err(err)
        }
    }
}
fn expression(raw: &str, prefix: &str) -> String {
    if raw.contains('$') {
        raw.replace('$', &format!("{prefix}."))
    } else if matches!(raw, "id" | "data" | "position") {
        format!("{prefix}.{raw}")
    } else {
        raw.into()
    }
}
fn trigger(
    db: &Connection,
    table: &str,
    store: &str,
    id: &str,
    data: &str,
    position: &str,
    filter: &str,
) -> Result<()> {
    for action in ["INSERT", "UPDATE", "DELETE"] {
        let name = format!("{table}_sync_{action}");
        let prefix = if action == "DELETE" { "OLD" } else { "NEW" };
        let before = if action == "INSERT" {
            "NULL".into()
        } else {
            expression(data, "OLD")
        };
        let after = if action == "DELETE" {
            "NULL".into()
        } else {
            expression(data, "NEW")
        };
        let pos = if action == "DELETE" {
            "NULL".into()
        } else {
            expression(position, "NEW")
        };
        let before_pos = if action == "INSERT" {
            "NULL".into()
        } else {
            expression(position, "OLD")
        };
        let create_sql = format!(
            "CREATE TRIGGER {name} AFTER {action} ON {table}
            WHEN EXISTS(SELECT 1 FROM sync_state) AND {} BEGIN
            INSERT INTO sync_changes(store,id,before,after,position,before_position) VALUES({},{},{before},{after},{pos},{before_pos})
            ON CONFLICT(store,id) DO UPDATE SET after=excluded.after,position=excluded.position; END",
            expression(filter, prefix),
            expression(store, prefix),
            expression(id, prefix)
        );
        let existing = db_util::schema_object_sql(db, "trigger", &name)?;
        if existing.as_deref() == Some(create_sql.as_str()) {
            continue;
        }
        db.execute_batch(&format!("DROP TRIGGER IF EXISTS {name}; {create_sql};"))?;
    }
    Ok(())
}
pub fn status(db: &Connection) -> Result<Value> {
    let state: Option<(String, String)> = db
        .query_row(
            "SELECT group_id,clock FROM sync_state WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match state {
        None => Ok(json!({"groupId":null,"clock":{},"pending":0})),
        Some((group, raw)) => {
            let clock: Clock = serde_json::from_str(&raw)?;
            let pending: i64=db.query_row("SELECT count(*) FROM sync_events WHERE sequence>COALESCE((SELECT value FROM json_each(?1) WHERE key=device),0)",[&raw],|r|r.get(0))?;
            Ok(json!({"groupId":group,"clock":clock,"pending":pending}))
        }
    }
}
pub fn snapshot(db: &Connection) -> Result<Value> {
    let mut result = json!({"records":{},"values":{},"retired":{}});
    for store in STORES {
        let mut stmt = db.prepare(&format!(
            "SELECT id,position,data FROM {store} ORDER BY position,id"
        ))?;
        result["records"][store] = json!({});
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })? {
            let (id, position, raw) = row?;
            result["records"][store][id] =
                json!({"position":position,"value":serde_json::from_str::<Value>(&raw)?});
        }
    }
    let mut stmt=db.prepare("SELECT namespace,id,data FROM values_store WHERE namespace LIKE 'plugin:%' OR (namespace='settings' AND id LIKE 'plugin:%')")?;
    for row in stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })? {
        let (ns, id, raw) = row?;
        if result["values"].get(&ns).is_none() {
            result["values"][&ns] = json!({});
        }
        result["values"][ns][id] =
            json!({"position":0,"value":serde_json::from_str::<Value>(&raw)?});
    }
    for (table, store, data, pos) in [
        ("retired_notes", "'notes'", "data", "0"),
        ("retired_cards", "'cards'", "data", "0"),
        ("retired_records", "store", "data", "position"),
        ("retired_media", "'media'", "data", "0"),
        (
            "retired_documents",
            "'documents'",
            "json_object('id',id,'kind','note','path',path,'hash',hash)",
            "0",
        ),
    ] {
        let mut stmt = db.prepare(&format!("SELECT {store},id,{pos},{data} FROM {table}"))?;
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })? {
            let (store, id, position, raw) = row?;
            if result["retired"].get(&store).is_none() {
                result["retired"][&store] = json!({});
            }
            result["retired"][store][id] =
                json!({"position":position,"value":serde_json::from_str::<Value>(&raw)?});
        }
    }
    Ok(result)
}
fn valid_device(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && !["__proto__", "constructor", "prototype"].contains(&value)
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn valid_plugin_id(s: &str) -> bool {
    let bytes = s.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_lowercase()
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}
fn valid_change(change: &Value) -> bool {
    let Some(fields) = change.as_object() else {
        return false;
    };
    if fields
        .keys()
        .any(|key| !["store", "id", "before", "after", "position"].contains(&key.as_str()))
        || !fields.contains_key("before")
        || !fields.contains_key("after")
    {
        return false;
    }
    let Some(store) = change["store"].as_str() else {
        return false;
    };
    let Some(id) = change["id"].as_str() else {
        return false;
    };
    if id.is_empty() || id.len() > 2048 || change["before"].is_null() && change["after"].is_null() {
        return false;
    }
    let valid_store = STORES.contains(&store)
        || store.strip_prefix("retired:").is_some_and(|s| {
            [
                "notes",
                "cards",
                "reviews",
                "practices",
                "attempts",
                "media",
                "documents",
            ]
            .contains(&s)
        })
        || store
            .strip_prefix("values:plugin:")
            .is_some_and(valid_plugin_id)
        || (store == "values:settings" && id.starts_with("plugin:"));
    valid_store
        && (change.get("position").is_none()
            || !change["after"].is_null()
                && change["position"].as_u64().is_some_and(|n| n <= 1_600_000))
}
fn is_pristine_starter_db(tx: &Transaction<'_>) -> Result<bool> {
    let deck_count: i64 = tx.query_row("SELECT COUNT(*) FROM decks", [], |r| r.get(0))?;
    if deck_count != 1 {
        return Ok(false);
    }
    for table in [
        "reviews",
        "practices",
        "attempts",
        "sources",
        "savedSearches",
        "materialFolders",
        "materialCollections",
        "sourceConnections",
        "sourceCandidates",
        "materialReceipts",
        "automationReceipts",
        "fsrsModels",
        "retired_notes",
        "retired_cards",
        "retired_records",
        "retired_media",
        "retired_documents",
    ] {
        if db_util::table_exists(tx, table)? {
            let count: i64 =
                tx.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            if count != 0 {
                return Ok(false);
            }
        }
    }
    let (deck_id, deck_raw): (String, String) =
        tx.query_row("SELECT id,data FROM decks LIMIT 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    let deck: Value = serde_json::from_str(&deck_raw)?;
    let name = deck["name"].as_str().unwrap_or("");
    if !matches!(
        name,
        "从这里开始：FSRS 与 Repeaty" | "Start here: FSRS & Repeaty"
    ) {
        return Ok(false);
    }
    if deck["color"].as_str() != Some("sage")
        || deck["newLimit"].as_i64() != Some(30)
        || deck["reviewLimit"].as_i64() != Some(200)
        || deck["burySiblings"].as_bool() != Some(true)
        || deck["leechThreshold"].as_i64() != Some(8)
        || deck.get("studyPriority").is_some_and(|v| !v.is_null())
    {
        return Ok(false);
    }
    let note_count: i64 = tx.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
    if note_count != 24 {
        return Ok(false);
    }
    let invalid_notes: i64 = tx.query_row(
        "SELECT COUNT(*) FROM notes WHERE json_extract(data,'$.deckId')!=?1 \
         OR json_extract(data,'$.createdAt')!=json_extract(data,'$.updatedAt') \
         OR json_extract(data,'$.tags[0]')!='starter' \
         OR json_extract(data,'$.studyPriority') IS NOT NULL \
         OR json_extract(data,'$.excerpt') IS NOT NULL",
        [&deck_id],
        |r| r.get(0),
    )?;
    if invalid_notes != 0 {
        return Ok(false);
    }
    let card_count: i64 = tx.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get(0))?;
    if card_count == 0 {
        return Ok(false);
    }
    let touched_cards: i64 = tx.query_row(
        "SELECT COUNT(*) FROM cards WHERE COALESCE(json_extract(data,'$.schedule.reps'),0)!=0 \
         OR COALESCE(json_extract(data,'$.schedule.lapses'),0)!=0 \
         OR COALESCE(json_extract(data,'$.schedule.state'),0)!=0 \
         OR COALESCE(json_extract(data,'$.suspended'),0)!=0 \
         OR COALESCE(json_extract(data,'$.leech'),0)!=0",
        [],
        |r| r.get(0),
    )?;
    if touched_cards != 0 {
        return Ok(false);
    }
    let foreign_media: i64 = tx.query_row(
        "SELECT COUNT(*) FROM media WHERE COALESCE(json_extract(data,'$.name'),'') NOT IN ('recall-curves.png','ascending-tones.wav')",
        [],
        |r| r.get(0),
    )?;
    if foreign_media != 0 {
        return Ok(false);
    }
    let custom_settings: i64 = tx.query_row(
        "SELECT COUNT(*) FROM studySettings WHERE \
         COALESCE(json_extract(data,'$.dayStartHour'),0)!=0 \
         OR COALESCE(json_extract(data,'$.maxIntervalDays'),36500)!=36500 \
         OR COALESCE(json_extract(data,'$.enableShortTerm'),1)!=1 \
         OR COALESCE(json_extract(data,'$.cardsPerReading'),3)!=3 \
         OR COALESCE(json_extract(data,'$.readingsPerCycle'),1)!=1 \
         OR COALESCE(json_extract(data,'$.priorityMode'),'legacy')!='legacy' \
         OR COALESCE(json_extract(data,'$.defaultPriority'),5)!=5 \
         OR COALESCE(json_extract(data,'$.priorityRatio'),5)!=5 \
         OR COALESCE(json_extract(data,'$.readingMode'),'legacy')!='legacy' \
         OR COALESCE(json_extract(data,'$.readingInitialDays'),1)!=1 \
         OR COALESCE(json_extract(data,'$.readingMaxDays'),365)!=365 \
         OR COALESCE(json_extract(data,'$.newCardWindowDays'),7)!=7 \
         OR json_extract(data,'$.activeFsrsModelId') IS NOT NULL \
         OR json_extract(data,'$.statisticsSince') IS NOT NULL",
        [],
        |r| r.get(0),
    )?;
    Ok(custom_settings == 0)
}

fn clear_pristine_starter_in_tx(tx: &Transaction<'_>) -> Result<(Vec<String>, Vec<String>)> {
    let doc_paths = if db_util::table_exists(tx, "documents")? {
        let mut stmt = tx.prepare("SELECT path FROM documents")?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    let asset_paths = if db_util::table_exists(tx, "assets")? {
        let mut stmt = tx.prepare("SELECT path FROM assets")?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?
    } else {
        Vec::new()
    };
    for table in [
        "cards",
        "notes",
        "decks",
        "media",
        "assets",
        "documents",
        "studySettings",
        "studyActivity",
        "studyEvents",
        "checkpoints",
        "history",
        "operation_history",
    ] {
        if db_util::table_exists(tx, table)? {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }
    }
    tx.execute("UPDATE workspace SET revision=revision+1 WHERE id=1", [])?;
    Ok((doc_paths, asset_paths))
}

pub fn start(db: &mut Connection, group: &str, device: &str) -> Result<Value> {
    start_with_options(db, group, device, false).map(|(status, _, _)| status)
}

fn start_with_options(
    db: &mut Connection,
    group: &str,
    device: &str,
    clear_pristine_starter: bool,
) -> Result<(Value, Vec<String>, Vec<String>)> {
    if uuid::Uuid::parse_str(group).is_err() || !valid_device(device) {
        return Err(Error::invalid());
    }
    let current = status(db)?;
    if let Some(existing) = current["groupId"].as_str() {
        return if existing == group {
            Ok((current, Vec::new(), Vec::new()))
        } else {
            Err(fail("sync-already-grouped"))
        };
    }
    let tx = db.transaction()?;
    let (doc_paths, asset_paths) = if clear_pristine_starter && is_pristine_starter_db(&tx)? {
        clear_pristine_starter_in_tx(&tx)?
    } else {
        (Vec::new(), Vec::new())
    };
    let state = snapshot(&tx)?;
    tx.execute("INSERT INTO sync_state VALUES(1,?1,'{}')", [group])?;
    let mut changes = Vec::new();
    for section in ["records", "values", "retired"] {
        for (store, rows) in state[section].as_object().ok_or_else(Error::invalid)? {
            for (id, row) in rows.as_object().ok_or_else(Error::invalid)? {
                changes.push(json!({"store":if section=="records" {store.clone()} else {format!("{section}:{store}")},"id":id,"before":null,"after":row["value"],"position":row["position"]}));
            }
        }
    }
    // Baselines are split by complete records within the same transaction.
    append_chunked(&tx, device, changes)?;
    tx.pragma_update(None, "user_version", 18)?;
    tx.commit()?;
    Ok((status(db)?, doc_paths, asset_paths))
}
fn append_chunked(tx: &Transaction<'_>, device: &str, changes: Vec<Value>) -> Result<()> {
    let mut chunk = Vec::new();
    let mut bytes = 0usize;
    for change in changes {
        let size = change.to_string().len();
        if size > MAX_EVENT_PLAINTEXT_BYTES {
            return Err(fail("sync-event-limit"));
        }
        if !chunk.is_empty()
            && (bytes + size > EVENT_SPLIT_TARGET_BYTES || chunk.len() >= MAX_CHANGES_PER_EVENT)
        {
            append(tx, device, std::mem::take(&mut chunk))?;
            bytes = 0;
        }
        bytes += size;
        chunk.push(change);
    }
    if !chunk.is_empty() {
        append(tx, device, chunk)?;
    }
    Ok(())
}
fn append(tx: &Transaction<'_>, device: &str, changes: Vec<Value>) -> Result<()> {
    if changes.is_empty() {
        return Ok(());
    }
    if !valid_device(device) {
        return Err(fail("sync-device-required"));
    }
    if changes.len() > 100_000 || changes.iter().any(|change| !valid_change(change)) {
        return Err(fail("sync-invalid-event"));
    }
    let (group, raw): (String, String) = tx.query_row(
        "SELECT group_id,clock FROM sync_state WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut clock: Clock = serde_json::from_str(&raw)?;
    let sequence = clock
        .entry(device.into())
        .or_insert(0)
        .checked_add(1)
        .ok_or_else(Error::invalid)?;
    let id = format!("{device}:{sequence}");
    let event = json!({"protocol":1,"groupId":group,"id":id,"deviceId":device,"sequence":sequence,"clock":clock,"changes":changes});
    let serialized = event.to_string();
    if serialized.len() > MAX_EVENT_PLAINTEXT_BYTES {
        return Err(fail("sync-event-limit"));
    }
    tx.execute(
        "INSERT INTO sync_events(id,device,sequence,data) VALUES(?1,?2,?3,?4)",
        params![id, device, sequence as i64, serialized],
    )?;
    clock.insert(device.into(), sequence);
    tx.execute(
        "UPDATE sync_state SET clock=?1 WHERE id=1",
        [serde_json::to_string(&clock)?],
    )?;
    Ok(())
}
pub fn flush(tx: &Transaction<'_>, device: Option<&str>) -> Result<()> {
    let mut changes = Vec::new();
    let mut stmt=tx.prepare("SELECT store,id,before,after,position FROM sync_changes WHERE before IS NOT after OR (after IS NOT NULL AND position IS NOT before_position) ORDER BY store,id")?;
    for row in stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<i64>>(4)?,
        ))
    })? {
        let (store, id, before, after, pos) = row?;
        let mut change = json!({"store":store,"id":id,"before":before.map(|raw|serde_json::from_str::<Value>(&raw)).transpose()?,"after":after.map(|raw|serde_json::from_str::<Value>(&raw)).transpose()?});
        if !change["after"].is_null() {
            change["position"] = json!(pos.unwrap_or(0));
        }
        changes.push(change);
    }
    drop(stmt);
    if !changes.is_empty() {
        append_chunked(tx, device.ok_or(fail("sync-device-required"))?, changes)?;
    }
    tx.execute("DELETE FROM sync_changes", [])?;
    Ok(())
}
pub fn list(db: &Connection, clock: &Clock, limit: usize) -> Result<Value> {
    if clock.len() > 128 || limit == 0 || limit > 256 {
        return Err(Error::invalid());
    }
    let mut stmt=db.prepare("SELECT data FROM sync_events WHERE sequence>COALESCE((SELECT value FROM json_each(?1) WHERE key=device),0) ORDER BY device,sequence LIMIT ?2")?;
    let rows = stmt.query_map(params![serde_json::to_string(clock)?, limit as i64], |r| {
        r.get::<_, String>(0)
    })?;
    let mut events = Vec::new();
    let mut bytes = 0;
    for row in rows {
        let raw = row?;
        if bytes + raw.len() > MAX_LIST_BATCH_BYTES && !events.is_empty() {
            break;
        }
        bytes += raw.len();
        events.push(serde_json::from_str::<Value>(&raw)?);
    }
    Ok(json!(events))
}
pub fn received_clock(db: &Connection) -> Result<Clock> {
    // Only contiguous sequences are acknowledged; out-of-order delivery cannot hide a gap.
    let mut clock = Clock::new();
    let mut stmt =
        db.prepare("SELECT device,sequence FROM sync_events ORDER BY device,sequence")?;
    for row in stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64))
    })? {
        let (device, seq) = row?;
        let value = clock.entry(device).or_default();
        if seq == *value + 1 {
            *value = seq;
        }
    }
    Ok(clock)
}
fn json_numbers_equal(left: &serde_json::Number, right: &serde_json::Number) -> bool {
    fn u64_eq_f64(u: u64, f: f64) -> bool {
        f.is_finite()
            && f >= 0.0
            && f.fract() == 0.0
            && f < 18_446_744_073_709_551_616.0
            && (f as u64) == u
    }
    fn i64_eq_f64(i: i64, f: f64) -> bool {
        f.is_finite()
            && f.fract() == 0.0
            && (-9_223_372_036_854_775_808.0..9_223_372_036_854_775_808.0).contains(&f)
            && (f as i64) == i
    }
    match (left.as_u64(), left.as_i64(), right.as_u64(), right.as_i64()) {
        (Some(a), _, Some(b), _) => a == b,
        (_, Some(a), _, Some(b)) => a == b,
        (Some(a), _, None, Some(b)) => b >= 0 && a == b as u64,
        (None, Some(a), Some(b), _) => a >= 0 && a as u64 == b,
        (Some(a), _, None, None) => right.as_f64().is_some_and(|b| u64_eq_f64(a, b)),
        (None, None, Some(b), _) => left.as_f64().is_some_and(|a| u64_eq_f64(b, a)),
        (None, Some(a), None, None) => right.as_f64().is_some_and(|b| i64_eq_f64(a, b)),
        (None, None, None, Some(b)) => left.as_f64().is_some_and(|a| i64_eq_f64(b, a)),
        (None, None, None, None) => match (left.as_f64(), right.as_f64()) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        },
    }
}

fn json_values_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::String(a), Value::String(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => json_numbers_equal(a, b),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| json_values_equal(x, y))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(k, v)| b.get(k).is_some_and(|rv| json_values_equal(v, rv)))
        }
        _ => false,
    }
}

pub fn receive(db: &mut Connection, events: &[Value]) -> Result<Value> {
    if events.len() > 256 || serde_json::to_vec(events)?.len() > 64 * 1024 * 1024 {
        return Err(fail("sync-event-limit"));
    }
    let tx = db.transaction()?;
    let state = status(&tx)?;
    if state["groupId"].is_null() {
        return Err(fail("sync-not-enabled"));
    }
    for event in events {
        let device = event["deviceId"].as_str().ok_or_else(Error::invalid)?;
        let seq = event["sequence"]
            .as_u64()
            .filter(|n| *n > 0 && *n < 9_007_199_254_740_991)
            .ok_or_else(Error::invalid)?;
        let id = format!("{device}:{seq}");
        let clock: Clock = serde_json::from_value(event["clock"].clone())?;
        if !valid_device(device)
            || event["id"] != id
            || event["protocol"] != 1
            || event["groupId"] != state["groupId"]
            || clock.len() > 128
            || clock.get(device).copied() != Some(seq - 1)
            || clock
                .iter()
                .any(|(key, value)| !valid_device(key) || *value > 9_007_199_254_740_991)
            || event["changes"]
                .as_array()
                .is_none_or(|c| c.len() > 100_000 || c.iter().any(|change| !valid_change(change)))
            || event.as_object().is_none_or(|fields| fields.len() != 7)
        {
            return Err(fail("sync-invalid-event"));
        }
        let mut keys = std::collections::HashSet::new();
        if event["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| !keys.insert((change["store"].as_str(), change["id"].as_str())))
        {
            return Err(fail("sync-invalid-event"));
        }
        let raw = serde_json::to_string(event)?;
        let prior: Option<String> = tx
            .query_row("SELECT data FROM sync_events WHERE id=?1", [&id], |r| {
                r.get(0)
            })
            .optional()?;
        if let Some(prior) = prior {
            if !json_values_equal(&serde_json::from_str::<Value>(&prior)?, event) {
                return Err(fail("sync-event-identity-conflict"));
            }
        } else {
            tx.execute(
                "INSERT INTO sync_events(id,device,sequence,data) VALUES(?1,?2,?3,?4)",
                params![id, device, seq as i64, raw],
            )?;
        }
    }
    tx.commit()?;
    Ok(json!({"receivedClock":received_clock(db)?}))
}
pub fn apply(tx: &Transaction<'_>, request: &Apply, device: Option<&str>) -> Result<()> {
    let current: Clock = serde_json::from_value(status(tx)?["clock"].clone())?;
    if current != request.expected_clock {
        return Err(fail("sync-preview-stale"));
    }
    let mut next = current.clone();
    for id in &request.applied_ids {
        let raw: String = tx.query_row("SELECT data FROM sync_events WHERE id=?1", [id], |r| {
            r.get(0)
        })?;
        let event: Value = serde_json::from_str(&raw)?;
        let deps: Clock = serde_json::from_value(event["clock"].clone())?;
        if deps
            .iter()
            .any(|(device, seq)| next.get(device).copied().unwrap_or(0) < *seq)
        {
            return Err(fail("sync-missing-dependency"));
        }
        let device = event["deviceId"].as_str().ok_or_else(Error::invalid)?;
        let seq = event["sequence"].as_u64().ok_or_else(Error::invalid)?;
        if seq != next.get(device).copied().unwrap_or(0) + 1 {
            return Err(fail("sync-invalid-clock"));
        }
        next.insert(device.into(), seq);
    }
    if next != request.clock {
        return Err(fail("sync-invalid-clock"));
    }
    for (id, value) in &request.retired_media {
        if value["id"]!=*id || !tx.query_row("SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1 AND mime=json_extract(?2,'$.type') AND size=json_extract(?2,'$.size'))",params![id,value.to_string()],|r|r.get::<_,bool>(0))? {return Err(Error::invalid());}
        tx.execute("INSERT INTO retired_media VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",params![id,value.to_string()])?;
    }
    for (namespace, rows) in request.values.as_object().ok_or_else(Error::invalid)? {
        let valid_namespace = namespace == "settings"
            || namespace
                .strip_prefix("plugin:")
                .is_some_and(valid_plugin_id);
        if !valid_namespace {
            return Err(Error::invalid());
        }
        for (id, row) in rows.as_object().ok_or_else(Error::invalid)? {
            if id.is_empty()
                || id.len() > 512
                || (namespace == "settings" && !id.starts_with("plugin:"))
            {
                return Err(Error::invalid());
            }
            if row.is_null() {
                tx.execute(
                    "DELETE FROM values_store WHERE namespace=?1 AND id=?2",
                    params![namespace, id],
                )?;
            } else {
                let serialized = row.to_string();
                if serialized.len() > 2 * 1024 * 1024 {
                    return Err(Error::invalid());
                }
                tx.execute("INSERT INTO values_store VALUES(?1,?2,?3) ON CONFLICT(namespace,id) DO UPDATE SET data=excluded.data",params![namespace,id,serialized])?;
            }
        }
    }
    tx.execute(
        "UPDATE sync_state SET clock=?1 WHERE id=1",
        [serde_json::to_string(&next)?],
    )?;
    tx.execute("DELETE FROM sync_changes", [])?;
    // Imported projection writes are not new local edits. Only the explicit causal
    // resolution is authored here, including a no-op when the user chose the remote branch.
    if !request.resolutions.is_empty() {
        append_chunked(
            tx,
            device.ok_or(fail("sync-device-required"))?,
            request.resolutions.clone(),
        )?;
    }
    Ok(())
}

impl crate::library::Library {
    pub fn sync_bind_device(&mut self, device: &str) -> Result<()> {
        if !valid_device(device) {
            return Err(Error::invalid());
        }
        // A restored library has a new workspace identity. Two separate copies on
        // the same device must not author the same (writer, sequence) identities.
        let writer = crate::files::digest(
            format!("{device}\n{}\n{}", self.id, self.root.to_string_lossy()).as_bytes(),
        );
        self.db.sync_device = Some(writer);
        Ok(())
    }
    pub fn sync_request(&mut self, method: &str, payload: Value) -> Result<Value> {
        self.guard(&self.token.clone())?;
        match method {
            "leave" => {
                let tx = self.db.connection.transaction()?;
                tx.execute("INSERT INTO sync_archives SELECT s.group_id,e.id,e.data FROM sync_events e CROSS JOIN sync_state s WHERE 1 ON CONFLICT(group_id,id) DO NOTHING",[])?;
                tx.execute_batch(
                    "DELETE FROM sync_changes;DELETE FROM sync_events;DELETE FROM sync_state;DELETE FROM sync_object_documents;",
                )?;
                tx.commit()?;
                crate::sync_objects::sweep_sync_staging(&self.anchor)?;
                status(&self.db.connection)
            }
            "start" => {
                let clear_starter = payload["clearPristineStarter"].as_bool().unwrap_or(false);
                let (result, doc_paths, asset_paths) = start_with_options(
                    &mut self.db.connection,
                    payload["groupId"].as_str().ok_or_else(Error::invalid)?,
                    self.db
                        .sync_device
                        .as_deref()
                        .ok_or(fail("sync-device-required"))?,
                    clear_starter,
                )?;
                for path in doc_paths {
                    if path.starts_with("notes/")
                        && !path.contains("..")
                        && !path.contains('\\')
                    {
                        let _ = self.anchor.remove_file(&path);
                    }
                }
                for name in asset_paths {
                    if !name.is_empty()
                        && !name.contains('/')
                        && !name.contains('\\')
                        && !name.contains("..")
                    {
                        let _ = self.anchor.remove_file(format!(".repeaty/media/{name}"));
                    }
                }
                Ok(result)
            }
            "journal/status" => {
                let mut value = status(&self.db.connection)?;
                value["receivedClock"] = json!(received_clock(&self.db.connection)?);
                Ok(value)
            }
            "journal/list" => list(
                &self.db.connection,
                &serde_json::from_value(payload["clock"].clone())?,
                payload["limit"].as_u64().unwrap_or(128) as usize,
            ),
            "journal/receive" => receive(
                &mut self.db.connection,
                payload["events"].as_array().ok_or_else(Error::invalid)?,
            ),
            "objects/info" | "objects/read" | "objects/write" | "objects/finish" => {
                self.sync_object_request(method, payload)
            }
            "snapshot" => Ok(
                json!({"snapshot":snapshot(&self.db.connection)?,"status":status(&self.db.connection)?,"revision":self.db.connection.query_row("SELECT revision FROM workspace WHERE id=1",[],|r|r.get::<_,i64>(0))?}),
            ),
            _ => Err(Error::invalid()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        library::Library,
        records::{Commit, Patch},
    };
    fn library() -> (tempfile::TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let mut lib = Library::create(dir.path()).unwrap();
        lib.sync_bind_device("device-a").unwrap();
        (dir, lib)
    }
    fn begin(lib: &mut Library, group: &str) {
        lib.sync_request("start", json!({"groupId":group})).unwrap();
    }
    fn value(lib: &mut Library, id: &str, value: Value) {
        lib.write(json!({"type":"value","namespace":"plugin:sample","id":id,"value":value}))
            .unwrap();
    }
    #[test]
    fn durable_values_baseline_and_atomic_local_events_exclude_device_preferences() {
        let (dir, mut lib) = library();
        value(&mut lib, "entry", json!({"data":"before"}));
        lib.write(
            json!({"type":"value","namespace":"settings","id":"repeaty.plugins","value":"private"}),
        )
        .unwrap();
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);
        let writer = lib.db.sync_device.clone().unwrap();
        let initial = list(&lib.db.connection, &Clock::new(), 128).unwrap();
        assert_eq!(initial.as_array().unwrap().len(), 1);
        assert_eq!(initial[0]["changes"].as_array().unwrap().len(), 1);
        value(&mut lib, "entry", json!({"data":"after"}));
        let events = list(&lib.db.connection, &Clock::new(), 128).unwrap();
        assert_eq!(events[1]["clock"][&writer], 1);
        assert_eq!(events[1]["changes"][0]["before"]["data"], "before");
        assert_eq!(events[1]["changes"][0]["after"]["data"], "after");
        assert_eq!(status(&lib.db.connection).unwrap()["pending"], 0);
        drop(lib);
        let mut reopened = Library::open(dir.path()).unwrap();
        reopened.sync_bind_device("device-a").unwrap();
        assert_eq!(reopened.db.sync_device.as_ref(), Some(&writer));
        assert_eq!(
            list(&reopened.db.connection, &Clock::new(), 128).unwrap(),
            events
        );
    }
    #[test]
    fn receive_is_staging_idempotent_and_rejects_equivocation_and_wrong_group() {
        let (_dir, mut lib) = library();
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);
        let event = json!({"protocol":1,"groupId":group,"id":"remote:1","deviceId":"remote","sequence":1,"clock":{"remote":0},"changes":[{"store":"values:plugin:sample","id":"a","before":null,"after":"remote","position":0}]});
        receive(&mut lib.db.connection, std::slice::from_ref(&event)).unwrap();
        receive(&mut lib.db.connection, std::slice::from_ref(&event)).unwrap();
        assert_eq!(status(&lib.db.connection).unwrap()["pending"], 1);
        assert!(
            snapshot(&lib.db.connection).unwrap()["values"]
                .as_object()
                .unwrap()
                .is_empty()
        );
        assert!(
            status(&lib.db.connection).unwrap()["clock"]
                .as_object()
                .unwrap()
                .is_empty()
        );
        let mut bad = event.clone();
        bad["changes"][0]["after"] = json!("forged");
        assert_eq!(
            receive(&mut lib.db.connection, &[bad]).unwrap_err().0,
            "sync-event-identity-conflict"
        );
        let mut wrong = event;
        wrong["groupId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(receive(&mut lib.db.connection, &[wrong]).is_err());

        // Cross-client numeric normalization: PosInt(1) == Float(1.0), NegInt(-2) == Float(-2.0), 0 == -0.0
        let float_event = json!({"protocol":1,"groupId":group,"id":"remote:2","deviceId":"remote","sequence":2,"clock":{"remote":1},"changes":[{"store":"values:plugin:sample","id":"nums","before":null,"after":{"pos":1.0,"neg":-2.0,"zero":-0.0,"frac":0.5},"position":0}]});
        let int_event = json!({"protocol":1,"groupId":group,"id":"remote:2","deviceId":"remote","sequence":2,"clock":{"remote":1},"changes":[{"store":"values:plugin:sample","id":"nums","before":null,"after":{"pos":1,"neg":-2,"zero":0,"frac":0.5},"position":0}]});
        receive(&mut lib.db.connection, &[float_event]).unwrap();
        receive(&mut lib.db.connection, &[int_event]).unwrap();
        let diff_num = json!({"protocol":1,"groupId":group,"id":"remote:2","deviceId":"remote","sequence":2,"clock":{"remote":1},"changes":[{"store":"values:plugin:sample","id":"nums","before":null,"after":{"pos":2,"neg":-2,"zero":0,"frac":0.5},"position":0}]});
        assert_eq!(
            receive(&mut lib.db.connection, &[diff_num]).unwrap_err().0,
            "sync-event-identity-conflict"
        );
    }
    #[test]
    fn gaps_are_not_acknowledged_and_apply_is_causal_and_transactional() {
        let (_dir, mut lib) = library();
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);
        let event = |seq: u64| json!({"protocol":1,"groupId":group,"id":format!("remote:{seq}"),"deviceId":"remote","sequence":seq,"clock":{"remote":seq-1},"changes":[]});
        receive(&mut lib.db.connection, &[event(2)]).unwrap();
        assert_eq!(
            received_clock(&lib.db.connection).unwrap().get("remote"),
            Some(&0)
        );
        receive(&mut lib.db.connection, &[event(1)]).unwrap();
        assert_eq!(
            received_clock(&lib.db.connection).unwrap().get("remote"),
            Some(&2)
        );
        let mut request = Apply {
            expected_clock: Clock::new(),
            clock: Clock::from([("remote".into(), 2)]),
            applied_ids: vec!["remote:2".into(), "remote:1".into()],
            values: json!({"plugin:sample":{"a":"data"}}),
            resolutions: vec![],
            retired_media: BTreeMap::new(),
        };
        {
            let tx = lib.db.connection.transaction().unwrap();
            assert!(apply(&tx, &request, lib.db.sync_device.as_deref()).is_err());
        }
        assert_eq!(status(&lib.db.connection).unwrap()["pending"], 2);
        request.applied_ids.reverse();
        {
            let tx = lib.db.connection.transaction().unwrap();
            apply(&tx, &request, lib.db.sync_device.as_deref()).unwrap();
            flush(&tx, lib.db.sync_device.as_deref()).unwrap();
            tx.commit().unwrap();
        }
        assert_eq!(status(&lib.db.connection).unwrap()["pending"], 0);
        assert_eq!(
            snapshot(&lib.db.connection).unwrap()["values"]["plugin:sample"]["a"]["value"],
            "data"
        );
        assert_eq!(
            list(&lib.db.connection, &Clock::new(), 128)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }
    #[test]
    fn grading_journal_reads_only_changed_rows_and_failed_commit_rolls_back() {
        let (_dir, mut lib) = library();
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);
        let patch = Patch {
            store: "savedSearches".into(),
            id: "search".into(),
            position: Some(0),
            value: Some(
                json!({"id":"search","name":"Search","query":"tag:test","deckId":"","state":"all"}),
            ),
            position_only: false,
        };
        let commit = Commit {
            expected_revision: 0,
            patches: vec![patch],
            reason: None,
            operation_history: None,
            retired: None,
        };
        lib.db.commit(commit.clone()).unwrap();
        let prior = list(&lib.db.connection, &Clock::new(), 128).unwrap();
        assert!(lib.db.commit(commit).is_err());
        assert_eq!(list(&lib.db.connection, &Clock::new(), 128).unwrap(), prior);
        assert_eq!(
            lib.db
                .connection
                .query_row("SELECT count(*) FROM sync_changes", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn position_only_edits_are_logged_and_leaving_archives_events_without_deleting_data() {
        let (_dir, mut lib) = library();
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);
        let patches = ["a", "b"]
            .into_iter()
            .enumerate()
            .map(|(position, id)| Patch {
                store: "savedSearches".into(),
                id: id.into(),
                position: Some(position as i64),
                value: Some(json!({"id":id,"name":id,"query":"","deckId":"","state":"all"})),
                position_only: false,
            })
            .collect();
        lib.db
            .commit(Commit {
                expected_revision: 0,
                patches,
                reason: None,
                operation_history: None,
                retired: None,
            })
            .unwrap();
        let patches = ["b", "a"]
            .into_iter()
            .enumerate()
            .map(|(position, id)| Patch {
                store: "savedSearches".into(),
                id: id.into(),
                position: Some(position as i64),
                value: None,
                position_only: true,
            })
            .collect();
        lib.db
            .commit(Commit {
                expected_revision: 1,
                patches,
                reason: None,
                operation_history: None,
                retired: None,
            })
            .unwrap();
        let events = list(&lib.db.connection, &Clock::new(), 128).unwrap();
        assert_eq!(events[1]["changes"][0]["id"], "a");
        assert_eq!(events[1]["changes"][0]["position"], 1);
        assert_eq!(
            events[1]["changes"][0]["before"],
            events[1]["changes"][0]["after"]
        );
        let before = lib.db.load().unwrap();
        let left = lib.sync_request("leave", Value::Null).unwrap();
        assert!(left["groupId"].is_null());
        assert_eq!(lib.db.load().unwrap(), before);
        assert_eq!(
            lib.db
                .connection
                .query_row("SELECT count(*) FROM sync_archives", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
        begin(&mut lib, &uuid::Uuid::new_v4().to_string());
        assert_eq!(
            list(&lib.db.connection, &Clock::new(), 128)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn event_and_batch_limits_split_at_4mib_cap_at_10mib_and_list_at_8mib() {
        let (_dir, mut lib) = library();
        let big_payload = "x".repeat(1_500_000);
        // 4 baseline entries * 1.5 MiB = 6 MiB -> must split into 2 events under 4 MiB target
        for idx in 0..4 {
            value(&mut lib, &format!("base-{idx}"), json!(big_payload));
        }
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);
        let baseline_events = list(&lib.db.connection, &Clock::new(), 128)
            .unwrap()
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(baseline_events.len(), 2);
        for ev in &baseline_events {
            assert!(ev.to_string().len() <= EVENT_SPLIT_TARGET_BYTES + 4096);
        }

        // Single flush commit > 4 MiB also splits into chunks <= 4 MiB
        {
            let tx = lib.db.connection.transaction().unwrap();
            for idx in 0..4 {
                tx.execute(
                    "INSERT INTO values_store VALUES('plugin:sample',?1,?2)",
                    params![format!("flush-{idx}"), json!(big_payload).to_string()],
                )
                .unwrap();
            }
            flush(&tx, lib.db.sync_device.as_deref()).unwrap();
            tx.commit().unwrap();
        }
        // Now total 4 events (~3 MiB each = ~12 MiB total). list() must cap batch at 8 MiB -> 2 events!
        let first_page = list(&lib.db.connection, &Clock::new(), 128)
            .unwrap()
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(first_page.len(), 2);
        let writer = lib.db.sync_device.clone().unwrap();
        let second_page = list(&lib.db.connection, &Clock::from([(writer.clone(), 2)]), 128)
            .unwrap()
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(second_page.len(), 2);

        // Single event between 8 MiB and 10 MiB is allowed and always returned by list() (>= 1 event)
        let nine_mib = "y".repeat(9 * 1024 * 1024);
        {
            let tx = lib.db.connection.transaction().unwrap();
            append(
                &tx,
                &writer,
                vec![json!({"store":"values:plugin:sample","id":"large-ok","before":null,"after":nine_mib,"position":0})],
            )
            .unwrap();
            tx.commit().unwrap();
        }
        let large_page = list(&lib.db.connection, &Clock::from([(writer.clone(), 4)]), 128)
            .unwrap()
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(large_page.len(), 1);
        assert_eq!(large_page[0]["sequence"], 5);

        // Single event > 10 MiB is rejected with sync-event-limit
        let over_ten_mib = "z".repeat(MAX_EVENT_PLAINTEXT_BYTES + 1024);
        {
            let tx = lib.db.connection.transaction().unwrap();
            let err = append(
                &tx,
                &writer,
                vec![json!({"store":"values:plugin:sample","id":"too-big","before":null,"after":over_ten_mib,"position":0})],
            )
            .unwrap_err();
            assert_eq!(err.0, "sync-event-limit");
        }
    }

    #[test]
    fn leave_clears_staged_documents_and_staging_dir_and_schema_is_idempotent() {
        let (dir, mut lib) = library();
        let schema_v1: i64 = lib
            .db
            .connection
            .query_row("PRAGMA schema_version", [], |r| r.get(0))
            .unwrap();
        schema(&lib.db.connection).unwrap();
        let schema_v2: i64 = lib
            .db
            .connection
            .query_row("PRAGMA schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            schema_v1, schema_v2,
            "idempotent sync::schema must not recreate triggers"
        );

        let group_a = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group_a);
        // Stage a document object & partial transfer in Group A
        let body = b"# Group A secret";
        let hash = crate::files::digest(body);
        let doc = json!({"kind":"document","id":hash,"mime":"text/markdown","hash":hash,"size":body.len()});
        lib.sync_object_request(
            "objects/write",
            json!({"object":doc,"offset":0,"data":base64::Engine::encode(&base64::engine::general_purpose::STANDARD, body),"chunkHash":hash}),
        )
        .unwrap();
        lib.sync_object_request("objects/finish", json!({"object":doc}))
            .unwrap();
        let partial_body = b"partial bytes";
        let partial_hash = crate::files::digest(partial_body);
        let partial_obj = json!({"kind":"media","id":"partial-a","mime":"application/octet-stream","hash":partial_hash,"size":partial_body.len()});
        lib.sync_object_request(
            "objects/write",
            json!({"object":partial_obj,"offset":0,"data":base64::Engine::encode(&base64::engine::general_purpose::STANDARD, partial_body),"chunkHash":partial_hash}),
        )
        .unwrap();
        let partial_stage = dir
            .path()
            .join(".repeaty/staging")
            .join(format!("sync-media-{partial_hash}"));
        assert!(partial_stage.exists());
        assert_eq!(
            lib.db
                .connection
                .query_row("SELECT count(*) FROM sync_object_documents", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap(),
            1
        );

        lib.sync_request("leave", Value::Null).unwrap();
        assert_eq!(
            lib.db
                .connection
                .query_row("SELECT count(*) FROM sync_object_documents", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap(),
            0
        );
        assert!(!partial_stage.exists());
    }

    #[test]
    fn plugin_namespace_regex_and_apply_values_validation() {
        let (_dir, mut lib) = library();
        let group = uuid::Uuid::new_v4().to_string();
        begin(&mut lib, &group);

        // valid_change must reject invalid plugin IDs (leading digit, leading dash, uppercase, >64 chars)
        for bad_ns in [
            "values:plugin:123",
            "values:plugin:-bad",
            "values:plugin:BadCase",
            "values:plugin:bad_underscore",
            &format!("values:plugin:a{}", "b".repeat(64)),
        ] {
            let ev = json!({"protocol":1,"groupId":group,"id":"remote:1","deviceId":"remote","sequence":1,"clock":{"remote":0},"changes":[{"store":bad_ns,"id":"k","before":null,"after":"v","position":0}]});
            assert_eq!(
                receive(&mut lib.db.connection, &[ev]).unwrap_err().0,
                "sync-invalid-event",
                "expected {bad_ns} to be rejected"
            );
        }

        // Valid event so apply can be tested against values_store validation
        let ok_ev = json!({"protocol":1,"groupId":group,"id":"remote:1","deviceId":"remote","sequence":1,"clock":{"remote":0},"changes":[]});
        receive(&mut lib.db.connection, &[ok_ev]).unwrap();

        let bad_cases = vec![
            // Invalid namespace
            json!({"other": {"k": "v"}}),
            // Invalid plugin id in namespace
            json!({"plugin:123bad": {"k": "v"}}),
            // Non-plugin key in settings namespace
            json!({"settings": {"not-plugin": "v"}}),
            // Empty key
            json!({"plugin:valid-1": {"": "v"}}),
            // Key > 512 bytes
            json!({"plugin:valid-1": {"k".repeat(513): "v"}}),
            // Value > 2 MiB
            json!({"plugin:valid-1": {"big": "x".repeat(2 * 1024 * 1024 + 10)}}),
        ];
        for bad_values in bad_cases {
            let req = Apply {
                expected_clock: Clock::new(),
                clock: Clock::from([("remote".into(), 1)]),
                applied_ids: vec!["remote:1".into()],
                values: bad_values.clone(),
                resolutions: vec![],
                retired_media: BTreeMap::new(),
            };
            let tx = lib.db.connection.transaction().unwrap();
            assert!(
                apply(&tx, &req, lib.db.sync_device.as_deref()).is_err(),
                "expected apply to reject {bad_values}"
            );
        }
    }

    #[test]
    fn start_with_clear_pristine_starter_wipes_untouched_starter_without_baseline_or_retired_rows()
    {
        let (_dir, mut lib) = library();
        let deck_id = uuid::Uuid::new_v4().to_string();
        let ts = "2026-12-11T08:00:00.000Z";
        let mut patches = vec![Patch {
            store: "decks".into(),
            id: deck_id.clone(),
            position: Some(0),
            position_only: false,
            value: Some(json!({
                "id": deck_id,
                "name": "从这里开始：FSRS 与 Repeaty",
                "description": "starter",
                "color": "sage",
                "newLimit": 30,
                "reviewLimit": 200,
                "burySiblings": true,
                "leechThreshold": 8,
                "desiredRetention": 0.9,
                "createdAt": ts
            })),
        }];
        for i in 0..24 {
            let note_id = uuid::Uuid::new_v4().to_string();
            let card_id = uuid::Uuid::new_v4().to_string();
            patches.push(Patch {
                store: "notes".into(),
                id: note_id.clone(),
                position: Some(i),
                position_only: false,
                value: Some(json!({
                    "id": note_id,
                    "deckId": deck_id,
                    "type": "basic",
                    "format": "markdown",
                    "front": format!("Q{i}"),
                    "back": format!("A{i}"),
                    "tags": ["starter", "fsrs"],
                    "frontMedia": [],
                    "backMedia": [],
                    "createdAt": ts,
                    "updatedAt": ts
                })),
            });
            patches.push(Patch {
                store: "cards".into(),
                id: card_id.clone(),
                position: Some(i),
                position_only: false,
                value: Some(json!({
                    "id": card_id,
                    "noteId": note_id,
                    "variant": "forward",
                    "suspended": false,
                    "leech": false,
                    "createdAt": ts,
                    "updatedAt": ts,
                    "schedule": {"due": ts, "stability": 0, "difficulty": 0, "elapsed_days": 0, "scheduled_days": 0, "learning_steps": 0, "reps": 0, "lapses": 0, "state": 0}
                })),
            });
        }
        lib.db
            .commit(Commit {
                expected_revision: 0,
                patches,
                reason: None,
                operation_history: None,
                retired: None,
            })
            .unwrap();

        let group = uuid::Uuid::new_v4().to_string();
        lib.sync_request(
            "start",
            json!({ "groupId": group, "clearPristineStarter": true }),
        )
        .unwrap();

        let events = list(&lib.db.connection, &Clock::new(), 128).unwrap();
        assert!(
            events.as_array().unwrap().is_empty(),
            "cleared pristine starter must emit zero baseline events"
        );
        let deck_count: i64 = lib
            .db
            .connection
            .query_row("SELECT COUNT(*) FROM decks", [], |r| r.get(0))
            .unwrap();
        let retired_count: i64 = lib
            .db
            .connection
            .query_row("SELECT COUNT(*) FROM retired_notes", [], |r| r.get(0))
            .unwrap();
        let revision: i64 = lib
            .db
            .connection
            .query_row("SELECT revision FROM workspace WHERE id=1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(deck_count, 0);
        assert_eq!(retired_count, 0);
        assert_eq!(revision, 2);
    }

    #[test]
    fn start_with_clear_pristine_starter_preserves_edited_or_reviewed_libraries() {
        let (_dir, mut lib) = library();
        let deck_id = uuid::Uuid::new_v4().to_string();
        let note_id = uuid::Uuid::new_v4().to_string();
        let card_id = uuid::Uuid::new_v4().to_string();
        let ts = "2026-12-11T08:00:00.000Z";
        lib.db
            .commit(Commit {
                expected_revision: 0,
                patches: vec![
                    Patch {
                        store: "decks".into(),
                        id: deck_id.clone(),
                        position: Some(0),
                        position_only: false,
                        value: Some(json!({
                            "id": deck_id,
                            "name": "我的卡组",
                            "description": "",
                            "color": "sage",
                            "newLimit": 20,
                            "reviewLimit": 200,
                            "burySiblings": true,
                            "leechThreshold": 8,
                            "desiredRetention": 0.9,
                            "createdAt": ts
                        })),
                    },
                    Patch {
                        store: "notes".into(),
                        id: note_id.clone(),
                        position: Some(0),
                        position_only: false,
                        value: Some(json!({
                            "id": note_id,
                            "deckId": deck_id,
                            "type": "basic",
                            "format": "markdown",
                            "front": "自定义题目",
                            "back": "自定义答案",
                            "tags": [],
                            "frontMedia": [],
                            "backMedia": [],
                            "createdAt": ts,
                            "updatedAt": ts
                        })),
                    },
                    Patch {
                        store: "cards".into(),
                        id: card_id.clone(),
                        position: Some(0),
                        position_only: false,
                        value: Some(json!({
                            "id": card_id,
                            "noteId": note_id,
                            "variant": "forward",
                            "suspended": false,
                            "leech": false,
                            "createdAt": ts,
                            "updatedAt": ts,
                            "schedule": {"due": ts, "stability": 0, "difficulty": 0, "elapsed_days": 0, "scheduled_days": 0, "learning_steps": 0, "reps": 0, "lapses": 0, "state": 0}
                        })),
                    },
                ],
                reason: None,
                operation_history: None,
                retired: None,
            })
            .unwrap();

        let group = uuid::Uuid::new_v4().to_string();
        lib.sync_request(
            "start",
            json!({ "groupId": group, "clearPristineStarter": true }),
        )
        .unwrap();

        let deck_count: i64 = lib
            .db
            .connection
            .query_row("SELECT COUNT(*) FROM decks", [], |r| r.get(0))
            .unwrap();
        let events = list(&lib.db.connection, &Clock::new(), 128).unwrap();
        assert_eq!(deck_count, 1);
        assert_eq!(events.as_array().unwrap().len(), 1);
    }
}
