use super::{Database, STORES, now, revision};
use crate::error::{Error, Result};
use chrono::Utc;
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;

impl Database {
    pub(super) fn checkpoint(tx: &Transaction<'_>, reason: &str, force: bool) -> Result<()> {
        let rev = revision(tx)?;
        let notes: i64 = tx.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let sources: i64 = tx.query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0))?;
        if notes == 0 && sources == 0 && !force {
            return Ok(());
        }
        let latest: Option<String> = tx
            .query_row(
                "SELECT created_at FROM checkpoints ORDER BY revision DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if !force
            && latest
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
                .is_some_and(|time| (Utc::now() - time.with_timezone(&Utc)).num_minutes() < 30)
        {
            return Ok(());
        }
        tx.execute(
            "INSERT OR IGNORE INTO checkpoints SELECT ?1,?2,?3,?4,(SELECT COUNT(*) FROM cards),?5",
            params![uuid::Uuid::new_v4().to_string(), rev, now(), reason, notes],
        )?;
        tx.execute(
            "DELETE FROM checkpoints WHERE id IN (SELECT id FROM checkpoints ORDER BY revision DESC LIMIT -1 OFFSET 10)",
            [],
        )?;
        tx.execute(
            "DELETE FROM history WHERE revision <= (SELECT MIN(revision) FROM checkpoints)",
            [],
        )?;
        tx.execute(
            "DELETE FROM retired_history WHERE revision <= (SELECT MIN(revision) FROM checkpoints)",
            [],
        )?;
        Ok(())
    }

    pub fn backup_now(&mut self, force: bool) -> Result<()> {
        let tx = self.connection.transaction()?;
        Self::checkpoint(
            &tx,
            if force {
                "手动快照"
            } else {
                "自动备份"
            },
            force,
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn backups(&self) -> Result<Value> {
        let mut stmt = self.connection.prepare(
            "SELECT id,revision,created_at,reason,cards,notes FROM checkpoints ORDER BY revision DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?,
                    "revision": r.get::<_, i64>(1)?,
                    "createdAt": r.get::<_, String>(2)?,
                    "reason": r.get::<_, String>(3)?,
                    "cards": r.get::<_, i64>(4)?,
                    "notes": r.get::<_, i64>(5)?
                }))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(Value::Array(rows))
    }

    pub fn backup(&self, id: &str) -> Result<Value> {
        let tx = self.connection.unchecked_transaction()?;
        let target: i64 = tx
            .query_row("SELECT revision FROM checkpoints WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or_else(Error::missing)?;
        let mut library = json!({"version":19});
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
        tx.commit()?;
        Ok(library)
    }
}
