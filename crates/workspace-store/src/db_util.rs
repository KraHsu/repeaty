//! Shared SQLite schema-introspection helpers.
use crate::error::Result;
use rusqlite::{Connection, OptionalExtension};
use std::collections::HashSet;

/// Returns whether a table with the given name exists in `sqlite_master`.
pub(crate) fn table_exists(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |row| row.get(0),
    )?)
}

/// Returns the set of all table names currently defined in `sqlite_master`.
pub(crate) fn existing_tables(db: &Connection) -> Result<HashSet<String>> {
    let mut stmt = db.prepare("SELECT name FROM sqlite_master WHERE type='table'")?;
    Ok(stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<_, _>>()?)
}

/// Returns the DDL SQL of a named `sqlite_master` entry of the given `kind` (`"index"`, `"trigger"`, etc.).
pub(crate) fn schema_object_sql(db: &Connection, kind: &str, name: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type=?1 AND name=?2",
            [kind, name],
            |row| row.get(0),
        )
        .optional()?)
}
