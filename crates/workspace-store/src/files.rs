use cap_std::fs::{Dir, OpenOptions as CapOpenOptions};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, Write},
    path::{Component, Path},
};

pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_MEDIA: usize = 10 * 1024 * 1024;
pub const MAX_DOCUMENT: usize = 64 * 1024 * 1024;
const STREAM_BUFFER_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy)]
struct MediaFormat {
    mime: &'static str,
    extension: &'static str,
    aliases: &'static [&'static str],
    working_media: bool,
    document_limit: bool,
}

const MEDIA_FORMATS: &[MediaFormat] = &[
    MediaFormat {
        mime: "image/png",
        extension: "png",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "image/jpeg",
        extension: "jpg",
        aliases: &["jpeg"],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "image/webp",
        extension: "webp",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "image/gif",
        extension: "gif",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/mpeg",
        extension: "mp3",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/wav",
        extension: "wav",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/x-wav",
        extension: "wav",
        aliases: &[],
        working_media: false,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/ogg",
        extension: "ogg",
        aliases: &["oga"],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/mp4",
        extension: "m4a",
        aliases: &["mp4"],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/webm",
        extension: "webm",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/flac",
        extension: "flac",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "audio/aac",
        extension: "aac",
        aliases: &[],
        working_media: true,
        document_limit: false,
    },
    MediaFormat {
        mime: "text/plain",
        extension: "txt",
        aliases: &[],
        working_media: false,
        document_limit: false,
    },
    MediaFormat {
        mime: "text/markdown",
        extension: "md",
        aliases: &[],
        working_media: false,
        document_limit: false,
    },
    MediaFormat {
        mime: "text/html",
        extension: "html",
        aliases: &[],
        working_media: false,
        document_limit: true,
    },
    MediaFormat {
        mime: "application/pdf",
        extension: "pdf",
        aliases: &[],
        working_media: false,
        document_limit: true,
    },
    MediaFormat {
        mime: "application/epub+zip",
        extension: "epub",
        aliases: &[],
        working_media: false,
        document_limit: true,
    },
    MediaFormat {
        mime: "application/json",
        extension: "json",
        aliases: &[],
        working_media: false,
        document_limit: false,
    },
    MediaFormat {
        mime: "application/octet-stream",
        extension: "bin",
        aliases: &[],
        working_media: false,
        document_limit: true,
    },
];

impl MediaFormat {
    fn matches_extension(&self, ext: &str) -> bool {
        self.extension.eq_ignore_ascii_case(ext)
            || self
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(ext))
    }
}

pub fn media_limit(mime: &str) -> usize {
    if MEDIA_FORMATS
        .iter()
        .any(|format| format.document_limit && format.mime == mime)
    {
        MAX_DOCUMENT
    } else {
        MAX_MEDIA
    }
}

pub(crate) fn extension_for_mime(mime: &str) -> Option<&'static str> {
    MEDIA_FORMATS
        .iter()
        .find(|format| format.mime == mime)
        .map(|format| format.extension)
}

pub(crate) fn working_media_mime_for_path(path: &str) -> Option<&'static str> {
    let ext = Path::new(path).extension()?.to_str()?;
    MEDIA_FORMATS
        .iter()
        .find(|format| format.working_media && format.matches_extension(ext))
        .map(|format| format.mime)
}

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn is_sha256_hex(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn media_size_limit_for_path(path: &str) -> u64 {
    let is_doc = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            MEDIA_FORMATS
                .iter()
                .any(|format| format.document_limit && format.matches_extension(ext))
        });
    if is_doc {
        MAX_DOCUMENT as u64
    } else {
        MAX_MEDIA as u64
    }
}

pub(crate) fn is_reparse_or_symlink(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        meta.file_type().is_symlink() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

pub(crate) fn is_cap_reparse_or_symlink(meta: &cap_std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        meta.file_type().is_symlink() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

pub(crate) fn is_unsafe_open_error(error: &io::Error) -> bool {
    #[cfg(unix)]
    if matches!(
        error.raw_os_error(),
        Some(libc::ELOOP | libc::ENOTDIR | libc::EISDIR)
    ) {
        return true;
    }
    #[cfg(windows)]
    if matches!(error.raw_os_error(), Some(1920 | 1921)) {
        return true;
    }
    matches!(
        error.kind(),
        io::ErrorKind::InvalidInput | io::ErrorKind::NotADirectory | io::ErrorKind::IsADirectory
    )
}

pub(crate) fn verify_regular_handle(file: &File) -> io::Result<()> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || is_reparse_or_symlink(&metadata) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a regular file",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "hard-linked file",
            ));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        // SAFETY: a live file handle and zero-initialized output structure are supplied.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.nNumberOfLinks != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "hard-linked file",
            ));
        }
    }
    Ok(())
}

/// Opens a regular file without following symlinks, reparse points, or hard links.
pub fn regular_file(path: &Path) -> io::Result<File> {
    open_regular(path, false)
}

// FlushFileBuffers requires a writable handle on Windows, unlike Unix fsync.
pub fn sync_regular_file(path: &Path) -> io::Result<()> {
    open_regular(path, true)?.sync_all()
}

fn open_regular(path: &Path, writable: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(writable);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    verify_regular_handle(&file)?;
    Ok(file)
}

/// Opens or creates a lock file without following symlinks, reparse points, or hard links.
pub(crate) fn open_lock_file(path: &Path) -> io::Result<File> {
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
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    verify_regular_handle(&file)?;
    Ok(file)
}

pub(crate) fn open_cap_dir(parent: &Dir, name: &Path) -> io::Result<Dir> {
    let held = parent.try_clone()?.into_std_file();
    let file = cap_primitives::fs::open_dir_nofollow(&held, name)?;
    let meta = file.metadata()?;
    if !meta.is_dir() || is_reparse_or_symlink(&meta) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "unsafe directory",
        ));
    }
    Ok(Dir::from_std_file(file))
}

pub(crate) fn open_cap_dir_path(root: &Dir, path: &str) -> io::Result<Dir> {
    let mut dir = root.try_clone()?;
    for part in Path::new(path).components() {
        let Component::Normal(name) = part else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid path"));
        };
        dir = open_cap_dir(&dir, Path::new(name))?;
    }
    Ok(dir)
}

pub(crate) fn open_cap_file(dir: &Dir, name: &Path) -> io::Result<File> {
    let mut options = CapOpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = dir.open_with(name, &options)?.into_std();
    verify_regular_handle(&file)?;
    Ok(file)
}

pub(crate) fn open_cap_regular(root: &Dir, path: &str) -> io::Result<File> {
    let mut parts = Path::new(path).components().peekable();
    let mut parent = root.try_clone()?;
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid path"));
        };
        if parts.peek().is_none() {
            return open_cap_file(&parent, Path::new(name));
        }
        parent = open_cap_dir(&parent, Path::new(name))?;
    }
    Err(io::Error::new(io::ErrorKind::InvalidInput, "empty path"))
}

pub fn read_stable(path: &Path) -> io::Result<Vec<u8>> {
    read_stable_with_limit(path, MAX_TEXT_BYTES)
}

pub fn read_stable_with_limit(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    read_stable_file(regular_file(path)?, limit)
}

fn stream_hash_limited(file: &mut File, limit: u64) -> io::Result<([u8; 32], u64)> {
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = [0u8; STREAM_BUFFER_BYTES];
    let mut reader = file.take(limit.saturating_add(1));
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        total += read as u64;
    }
    Ok((hasher.finalize().into(), total))
}

/// Also used with files opened relative to a held directory capability.
pub(crate) fn read_stable_file(mut file: File, limit: u64) -> io::Result<Vec<u8>> {
    verify_regular_handle(&file)?;
    let before = file.metadata()?;
    if before.len() > limit {
        return Err(io::ErrorKind::FileTooLarge.into());
    }
    let mut first = Vec::new();
    (&mut file)
        .take(limit.saturating_add(1))
        .read_to_end(&mut first)?;
    if first.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "file changed while reading",
        ));
    }
    let first_hash: [u8; 32] = Sha256::digest(&first).into();
    file.rewind()?;
    let (second_hash, second_len) = stream_hash_limited(&mut file, limit)?;
    let after = file.metadata()?;
    if second_len != first.len() as u64
        || second_hash != first_hash
        || before.len() != after.len()
        || before.modified()? != after.modified()?
    {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "file changed while reading",
        ));
    }
    Ok(first)
}

/// Stably hashes a regular file using a 64 KiB streaming buffer without loading it into memory.
pub(crate) fn hash_stable_file(mut file: File, limit: u64) -> io::Result<(String, u64)> {
    verify_regular_handle(&file)?;
    let before = file.metadata()?;
    if before.len() > limit {
        return Err(io::ErrorKind::FileTooLarge.into());
    }
    let (first_hash, first_len) = stream_hash_limited(&mut file, limit)?;
    if first_len > limit {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "file changed while reading",
        ));
    }
    file.rewind()?;
    let (second_hash, second_len) = stream_hash_limited(&mut file, limit)?;
    let after = file.metadata()?;
    if first_len != second_len
        || first_hash != second_hash
        || before.len() != after.len()
        || before.modified()? != after.modified()?
    {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "file changed while reading",
        ));
    }
    let mut hex = String::with_capacity(64);
    for byte in first_hash {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    Ok((hex, first_len))
}

/// Atomically writes `bytes` via a unique temp file in `staging_dir` (0o600 on Unix),
/// syncs it, and publishes to `target` without overwriting. Cleans up the temp file on error.
/// When `verify_existing_limit` is `Some(limit)`, an `AlreadyExists` error verifies that
/// the existing target's content hash matches `bytes` (returning `Ok(())` idempotently or
/// `InvalidData` on mismatch).
pub(crate) fn write_atomic_new(
    staging_dir: &Path,
    target: &Path,
    prefix: &str,
    bytes: &[u8],
    verify_existing_limit: Option<u64>,
) -> io::Result<()> {
    let target_dir = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let tmp_path = staging_dir.join(format!(".{prefix}.{}.tmp", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = (|| -> io::Result<()> {
        let mut file = options.open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&tmp_path);
        return Err(error);
    }
    match crate::atomic::publish_new(&tmp_path, target) {
        Ok(()) => {
            sync_directory(target_dir)?;
            if staging_dir != target_dir {
                let _ = sync_directory(staging_dir);
            }
            Ok(())
        }
        Err(error) => {
            let _ = fs::remove_file(&tmp_path);
            let already_exists = error.kind() == io::ErrorKind::AlreadyExists
                || (cfg!(windows) && matches!(error.raw_os_error(), Some(80 | 183)));
            if already_exists && let Some(limit) = verify_existing_limit {
                let (existing_hash, _) = hash_stable_file(regular_file(target)?, limit)?;
                if existing_hash == digest(bytes) {
                    return Ok(());
                }
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "existing target content mismatch",
                ));
            }
            Err(error)
        }
    }
}

pub fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    sync_directory(path.parent().ok_or(io::ErrorKind::InvalidInput)?)
}

pub fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(path)?;
    sync_directory(path.parent().ok_or(io::ErrorKind::InvalidInput)?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncCoverage {
    FileAndDirectory,
    FileOnly,
}

pub const fn sync_coverage() -> SyncCoverage {
    if cfg!(unix) {
        SyncCoverage::FileAndDirectory
    } else {
        SyncCoverage::FileOnly
    }
}

pub fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        File::open(path)?.sync_all()
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    } // Explicit FileOnly coverage; no claim of Windows power-loss durability.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_lowercase_sha256_and_case_insensitive_media_limits() {
        let valid = digest(b"hello");
        assert!(is_sha256_hex(&valid));
        assert!(!is_sha256_hex(&valid.to_uppercase()));
        assert!(!is_sha256_hex("short"));

        assert_eq!(
            media_size_limit_for_path("assets/doc.PDF"),
            crate::records::MAX_DOCUMENT as u64
        );
        assert_eq!(
            media_size_limit_for_path("assets/book.Epub"),
            crate::records::MAX_DOCUMENT as u64
        );
        assert_eq!(
            media_size_limit_for_path("assets/page.HTML"),
            crate::records::MAX_DOCUMENT as u64
        );
        assert_eq!(
            media_size_limit_for_path("assets/blob.BIN"),
            crate::records::MAX_DOCUMENT as u64
        );
        assert_eq!(
            media_size_limit_for_path("assets/pdf"),
            crate::records::MAX_MEDIA as u64
        );
        assert_eq!(
            media_size_limit_for_path("assets/photo.PNG"),
            crate::records::MAX_MEDIA as u64
        );

        assert_eq!(extension_for_mime("image/jpeg"), Some("jpg"));
        assert_eq!(extension_for_mime("audio/x-wav"), Some("wav"));
        assert_eq!(extension_for_mime("application/epub+zip"), Some("epub"));
        assert_eq!(extension_for_mime("image/svg+xml"), None);

        assert_eq!(media_limit("application/pdf"), MAX_DOCUMENT);
        assert_eq!(media_limit("text/html"), MAX_DOCUMENT);
        assert_eq!(media_limit("image/png"), MAX_MEDIA);

        assert_eq!(
            working_media_mime_for_path("assets/photo.JPEG"),
            Some("image/jpeg")
        );
        assert_eq!(
            working_media_mime_for_path("assets/sound.oga"),
            Some("audio/ogg")
        );
        assert_eq!(
            working_media_mime_for_path("assets/clip.mp4"),
            Some("audio/mp4")
        );
        assert_eq!(
            working_media_mime_for_path("assets/voice.wav"),
            Some("audio/wav")
        );
        assert_eq!(working_media_mime_for_path("assets/doc.pdf"), None);
        assert_eq!(working_media_mime_for_path("assets/script.svg"), None);
    }

    #[test]
    fn hash_stable_file_and_write_atomic_new_work_and_clean_up_temp_files() {
        let temp = tempfile::tempdir().unwrap();
        let staging = temp.path().join("staging");
        let target_dir = temp.path().join("objects");
        fs::create_dir_all(&staging).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let payload = vec![0x5au8; 200_000];
        let target = target_dir.join(digest(&payload));
        write_atomic_new(&staging, &target, "obj", &payload, Some(MAX_TEXT_BYTES)).unwrap();
        assert_eq!(read_stable(&target).unwrap(), payload);
        assert_eq!(
            hash_stable_file(regular_file(&target).unwrap(), MAX_TEXT_BYTES).unwrap(),
            (digest(&payload), payload.len() as u64)
        );
        // Idempotent when identical bytes already exist.
        write_atomic_new(&staging, &target, "obj", &payload, Some(MAX_TEXT_BYTES)).unwrap();
        // Mismatch returns InvalidData and cleans up temp file.
        let err = write_atomic_new(&staging, &target, "obj", b"different", Some(MAX_TEXT_BYTES))
            .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(fs::read_dir(&staging).unwrap().next().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn open_lock_file_rejects_symlinks_and_hardlinks() {
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("real");
        fs::write(&real, b"data").unwrap();
        let sym = temp.path().join("sym.lock");
        std::os::unix::fs::symlink(&real, &sym).unwrap();
        assert!(open_lock_file(&sym).is_err());

        let hard = temp.path().join("hard.lock");
        fs::hard_link(&real, &hard).unwrap();
        assert!(open_lock_file(&hard).is_err());

        let ok = temp.path().join("ok.lock");
        assert!(open_lock_file(&ok).is_ok());
    }
}
