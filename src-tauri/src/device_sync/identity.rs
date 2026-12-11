//! Device-local sync identity and E2EE relay group credentials.
//! Stored strictly in app_data_dir with owner-only permissions; never copied with a learning workspace.
use super::{Result, crypto};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    fs::{File, OpenOptions},
    path::Path,
};

#[cfg(windows)]
mod windows_permissions;

#[cfg(windows)]
pub(crate) fn restrict_owner_only(path: &Path) -> std::io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::{Foundation::GENERIC_READ, Storage::FileSystem::WRITE_DAC};
    let handle = OpenOptions::new()
        .read(true)
        .custom_flags(0x00200000)
        .access_mode(GENERIC_READ | WRITE_DAC)
        .open(path)?;
    windows_permissions::restrict(&handle)
}

#[derive(Clone)]
pub(super) struct Identity {
    pub id: String,
}

#[derive(Clone)]
pub(crate) struct RelayGroup {
    pub group_id: String,
    pub relay_url: String,
    pub group_key: [u8; 32],
    pub access_token: String,
}

impl std::fmt::Debug for RelayGroup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayGroup")
            .field("group_id", &self.group_id)
            .field("relay_url", &self.relay_url)
            .field("group_key", &"[REDACTED]")
            .field("has_access_token", &!self.access_token.is_empty())
            .finish()
    }
}

pub(super) struct Store(Connection);

fn disk<T>(_: T) -> String {
    "sync-storage-error".into()
}

fn protect(file: &File) -> Result<()> {
    let meta = file.metadata().map_err(disk)?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(disk(()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if meta.nlink() != 1 {
            return Err(disk(()));
        }
        file.set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(disk)?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        if meta.file_attributes() & 0x400 != 0 {
            return Err(disk(()));
        }
        // SAFETY: the handle is live and the initialized result buffer is writable.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
        {
            return Err(disk(()));
        }
        windows_permissions::restrict(file).map_err(disk)?;
    }
    Ok(())
}

impl Store {
    pub fn open(directory: &Path) -> Result<(Self, Identity)> {
        std::fs::create_dir_all(directory).map_err(disk)?;
        let directory = directory.join("device-sync");
        match std::fs::create_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(disk(error)),
        }
        let metadata = std::fs::symlink_metadata(&directory).map_err(disk)?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(disk(()));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let handle = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
                .open(&directory)
                .map_err(disk)?;
            handle
                .set_permissions(std::fs::Permissions::from_mode(0o700))
                .map_err(disk)?;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
            use windows_sys::Win32::{Foundation::GENERIC_READ, Storage::FileSystem::WRITE_DAC};
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(disk(()));
            }
            let handle = OpenOptions::new()
                .read(true)
                .custom_flags(0x02000000 | 0x00200000)
                .access_mode(GENERIC_READ | WRITE_DAC)
                .open(&directory)
                .map_err(disk)?;
            windows_permissions::restrict(&handle).map_err(disk)?;
        }
        let path = directory.join("device-sync.sqlite3");
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::{
                Foundation::{GENERIC_READ, GENERIC_WRITE},
                Storage::FileSystem::WRITE_DAC,
            };
            options
                .custom_flags(0x00200000)
                .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC);
        }
        let file = options.open(&path).map_err(disk)?;
        protect(&file)?;
        let mut connection = Connection::open(&path).map_err(disk)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(disk)?;
        // DELETE avoids a persistent WAL containing key material beside the protected database.
        connection
            .execute_batch(
                "PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
                DROP TABLE IF EXISTS peers;
                CREATE TABLE IF NOT EXISTS relay_identity(
                    slot INTEGER PRIMARY KEY CHECK(slot=1),
                    device_id TEXT NOT NULL,
                    name TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS relay_groups(
                    group_id TEXT PRIMARY KEY,
                    relay_url TEXT NOT NULL,
                    group_key BLOB NOT NULL,
                    access_token TEXT NOT NULL DEFAULT ''
                );",
            )
            .map_err(disk)?;
        let tx = connection.transaction().map_err(disk)?;
        let stored: Option<String> = tx
            .query_row(
                "SELECT device_id FROM relay_identity WHERE slot=1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(disk)?;
        let id = match stored {
            Some(id) => id,
            None => {
                let id = crypto::generate_device_id()?;
                let name = format!("Repeaty {}", &id[..8]);
                tx.execute(
                    "INSERT INTO relay_identity VALUES(1, ?1, ?2)",
                    params![id, name],
                )
                .map_err(disk)?;
                id
            }
        };
        tx.commit().map_err(disk)?;
        if id.len() < 16 || id.len() > 128 {
            return Err("sync-identity-error".into());
        }
        Ok((Self(connection), Identity { id }))
    }

    pub fn group(&self, group_id: &str) -> Result<Option<RelayGroup>> {
        let row: Option<(String, Vec<u8>, String)> = self
            .0
            .query_row(
                "SELECT relay_url, group_key, access_token FROM relay_groups WHERE group_id=?1",
                [group_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(disk)?;
        let Some((relay_url, key_bytes, access_token)) = row else {
            return Ok(None);
        };
        let group_key: [u8; 32] = key_bytes.try_into().map_err(|_| "sync-identity-error")?;
        Ok(Some(RelayGroup {
            group_id: group_id.to_owned(),
            relay_url,
            group_key,
            access_token,
        }))
    }

    pub fn save_group(&self, group: &RelayGroup) -> Result<()> {
        self.0
            .execute(
                "INSERT INTO relay_groups(group_id, relay_url, group_key, access_token)
                 VALUES(?1, ?2, ?3, ?4)
                 ON CONFLICT(group_id) DO UPDATE SET
                   relay_url=excluded.relay_url,
                   group_key=excluded.group_key,
                   access_token=excluded.access_token",
                params![
                    group.group_id,
                    group.relay_url,
                    group.group_key.as_slice(),
                    group.access_token
                ],
            )
            .map_err(disk)?;
        Ok(())
    }

    pub fn remove_group(&self, group_id: &str) -> Result<()> {
        self.0
            .execute("DELETE FROM relay_groups WHERE group_id=?1", [group_id])
            .map_err(disk)?;
        Ok(())
    }
}
