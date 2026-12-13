use std::fmt;
#[derive(Debug)]
pub struct Error(pub &'static str);
pub type Result<T> = std::result::Result<T, Error>;
impl Error {
    pub fn invalid() -> Self {
        Self("invalid-data")
    }
    pub fn missing() -> Self {
        Self("not-found")
    }
    pub fn conflict() -> Self {
        Self("revision-conflict")
    }
    pub fn internal() -> Self {
        Self("storage-error")
    }
    pub fn disk_full() -> Self {
        Self("disk-full")
    }
    pub fn busy() -> Self {
        Self("workspace-busy")
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Error {}
impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        match error {
            rusqlite::Error::SqliteFailure(code, _) => match code.code {
                rusqlite::ErrorCode::ConstraintViolation => Self::invalid(),
                rusqlite::ErrorCode::DiskFull => Self::disk_full(),
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                    Self::busy()
                }
                _ => Self::internal(),
            },
            _ => Self::internal(),
        }
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::invalid()
    }
}
impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        if error.kind() == std::io::ErrorKind::StorageFull
            || (cfg!(windows) && matches!(error.raw_os_error(), Some(39 | 112)))
        {
            Self::disk_full()
        } else {
            Self::internal()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_sqlite_and_io_disk_full_and_busy_errors() {
        let full = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
            None,
        );
        assert_eq!(Error::from(full).0, "disk-full");

        let busy = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            None,
        );
        assert_eq!(Error::from(busy).0, "workspace-busy");

        let constraint = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
            None,
        );
        assert_eq!(Error::from(constraint).0, "invalid-data");

        assert_eq!(
            Error::from(std::io::Error::from(std::io::ErrorKind::StorageFull)).0,
            "disk-full"
        );
        assert_eq!(
            Error::from(std::io::Error::from(std::io::ErrorKind::Other)).0,
            "storage-error"
        );
    }
}
