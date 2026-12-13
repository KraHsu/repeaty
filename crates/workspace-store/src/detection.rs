//! Read-only file observations for the desktop monitor. Unchanged files and old
//! attempt bodies are never read here; a full reconciliation is explicit.
use crate::{
    error::{Error, Result},
    files,
    library::Library,
    working_media,
};
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashSet},
    io,
    path::{Component, Path},
};

fn inspect_anchor_metadata(
    root: &cap_std::fs::Dir,
    path: &str,
) -> Result<Option<cap_std::fs::Metadata>> {
    let mut parts = Path::new(path).components().peekable();
    let mut dir = root.try_clone()?;
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(Error::invalid());
        };
        if parts.peek().is_none() {
            return match dir.symlink_metadata(name) {
                Ok(meta) => Ok(Some(meta)),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(error) if files::is_unsafe_open_error(&error) => Err(Error("unsafe-file")),
                Err(error) => Err(error.into()),
            };
        }
        dir = match files::open_cap_dir(&dir, Path::new(name)) {
            Ok(next) => next,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) if files::is_unsafe_open_error(&error) => return Err(Error("unsafe-file")),
            Err(error) => return Err(error.into()),
        };
    }
    Err(Error::invalid())
}

fn safe_path(path: &str) -> bool {
    path.len() <= 1024
        && !path.contains('\\')
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        && ["notes", "sources", "assets"]
            .iter()
            .any(|folder| path == *folder || path.starts_with(&format!("{folder}/")))
        && !path.split('/').any(|part| part.starts_with('.'))
}
impl Library {
    pub(crate) fn bindings(&self, ids: Option<&[String]>) -> Result<Value> {
        let query = "SELECT d.kind,d.id,json_extract(r.data,'$.inlineMedia') FROM documents d JOIN (SELECT 'note' AS kind,id,data FROM notes UNION ALL SELECT 'source' AS kind,id,data FROM sources) r ON r.kind=d.kind AND r.id=d.id WHERE (?1 IS NULL OR d.id IN (SELECT value FROM json_each(?1))) AND json_array_length(json_extract(r.data,'$.inlineMedia'))>0";
        let mut statement = self.db.connection.prepare(query)?;
        let rows = statement
            .query_map([ids.map(serde_json::to_string).transpose()?], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut bindings = Vec::new();
        for (kind, id, raw) in rows {
            let media: Value = serde_json::from_str(&raw)?;
            bindings.push(json!({"kind":kind,"id":id,"media":media}));
        }
        Ok(json!(bindings))
    }
    pub(crate) fn observe(&self, request: &Value) -> Result<Value> {
        if request["full"].as_bool() == Some(true) {
            let mut scan = self.scan()?;
            scan["full"] = json!(true);
            scan["bindings"] = self.bindings(None)?;
            return Ok(scan);
        }
        let paths: Vec<String> = serde_json::from_value(request["paths"].clone())?;
        let known: Vec<String> = serde_json::from_value(request["known"].clone())?;
        if paths.len() > 512
            || known.len() > 8192
            || paths.iter().any(|path| !safe_path(path))
            || known
                .iter()
                .any(|id| id.is_empty() || id.encode_utf16().count() > 150)
        {
            return Err(Error::invalid());
        }
        let mut unique_paths = BTreeSet::new();
        let paths: Vec<_> = paths
            .into_iter()
            .filter(|path| path.starts_with("notes") || path.starts_with("sources"))
            .filter(|path| unique_paths.insert(path.clone()))
            .collect();
        let mut working = Vec::new();
        let mut seen_working = HashSet::new();
        let mut bytes = 0;
        for path in &paths {
            match inspect_anchor_metadata(&self.anchor, path) {
                Ok(Some(meta)) if files::is_cap_reparse_or_symlink(&meta) => {
                    if seen_working.insert(path.clone()) {
                        working.push(json!({"path":path,"error":"unsafe-file"}));
                    }
                }
                Ok(Some(meta)) if meta.is_dir() => {
                    let start = working.len();
                    self.walk(path, path.split('/').count() - 1, &mut working, &mut bytes)?;
                    let mut idx = start;
                    while idx < working.len() {
                        let duplicate = working[idx]["path"]
                            .as_str()
                            .is_some_and(|p| !seen_working.insert(p.to_owned()));
                        if duplicate {
                            working.remove(idx);
                        } else {
                            idx += 1;
                        }
                    }
                }
                Ok(Some(meta)) if path.ends_with(".md") => {
                    if !seen_working.insert(path.clone()) {
                        continue;
                    }
                    if !meta.is_file() {
                        working.push(json!({"path":path,"error":"unsafe-file"}));
                        continue;
                    }
                    match self.read_working(path) {
                        Ok(Some(raw)) => {
                            bytes += raw.len();
                            if bytes > 32 * 1024 * 1024 {
                                return Err(Error("workspace-limit"));
                            }
                            match String::from_utf8(raw) {
                                Ok(raw) => working.push(json!({"path":path,"hash":files::digest(raw.as_bytes()),"raw":raw})),
                                Err(_) => working.push(json!({"path":path,"error":"invalid-utf8"})),
                            }
                        }
                        Ok(None) => {}
                        Err(error) => working.push(json!({"path":path,"error":error.0})),
                    }
                }
                Err(Error("unsafe-file")) => {
                    if seen_working.insert(path.clone()) {
                        working.push(json!({"path":path,"error":"unsafe-file"}));
                    }
                }
                Err(error) => return Err(error),
                _ => {}
            }
        }
        let mut ids = BTreeSet::from_iter(known);
        let mut statement = self.db.connection.prepare("SELECT id,path FROM documents WHERE id IN (SELECT value FROM json_each(?1)) OR EXISTS(SELECT 1 FROM json_each(?2) p WHERE documents.path=p.value OR substr(documents.path,1,length(p.value)+1)=p.value||'/')")?;
        let current = statement
            .query_map(
                params![serde_json::to_string(&ids)?, serde_json::to_string(&paths)?],
                |row| row.get::<_, String>(0),
            )?
            .collect::<rusqlite::Result<BTreeSet<_>>>()?;
        let removed = ids.difference(&current).cloned().collect::<Vec<_>>();
        ids.extend(current);
        let ids: Vec<_> = ids.into_iter().collect();
        let retired = crate::retirement::listing(&self.db.connection, "", 0)?;
        Ok(
            json!({"full":false,"prefixes":paths,"working":working,"accepted":self.documents(Some(&ids))?,"removed":removed,"bindings":self.bindings(Some(&ids))?,"attention":self.attention()?,"retired":retired["notes"],"retiredCount":retired["total"]}),
        )
    }
    pub(crate) fn inspect_assets(&self, request: &Value) -> Result<Value> {
        let paths: Vec<String> = serde_json::from_value(request["paths"].clone())?;
        if paths.len() > 4
            || paths
                .iter()
                .any(|path| !safe_path(path) || !path.starts_with("assets/"))
        {
            return Err(Error::invalid());
        }
        let mut result = Vec::new();
        for path in paths {
            result.push(match working_media::read(&self.anchor, &path) {
                Ok(Some(bytes)) => json!({"path":path,"hash":files::digest(&bytes)}),
                Ok(None) => json!({"path":path,"hash":null,"error":"not-found"}),
                Err(error) => json!({"path":path,"hash":null,"error":error.0}),
            });
        }
        Ok(json!(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn observe_deduplicates_working_paths_and_reports_md_symlinks_as_unsafe() {
        let dir = tempfile::tempdir().unwrap();
        let mut library = Library::create(dir.path()).unwrap();
        fs::write(dir.path().join("notes/a.md"), b"hello").unwrap();

        let observed = library
            .read(json!({
                "type": "observe",
                "full": false,
                "paths": ["notes/a.md", "notes", "notes/a.md"],
                "known": []
            }))
            .unwrap();
        let working = observed["working"].as_array().unwrap();
        assert_eq!(working.len(), 1);
        assert_eq!(working[0]["path"], "notes/a.md");

        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            let secret = outside.path().join("secret.md");
            fs::write(&secret, b"secret").unwrap();
            std::os::unix::fs::symlink(&secret, dir.path().join("notes/link.md")).unwrap();
            std::os::unix::fs::symlink(outside.path(), dir.path().join("notes/linkdir")).unwrap();

            let observed = library
                .read(json!({
                    "type": "observe",
                    "full": false,
                    "paths": ["notes/link.md", "notes/linkdir/secret.md"],
                    "known": []
                }))
                .unwrap();
            let working = observed["working"].as_array().unwrap();
            assert_eq!(working.len(), 2);
            assert!(
                working
                    .iter()
                    .any(|item| item["path"] == "notes/link.md" && item["error"] == "unsafe-file")
            );
            assert!(
                working
                    .iter()
                    .any(|item| item["path"] == "notes/linkdir/secret.md"
                        && item["error"] == "unsafe-file")
            );
        }
    }
}
