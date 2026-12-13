// Exercise the native service independently of the Tauri application or a GUI session.
#[allow(dead_code)]
#[path = "../src/device_sync.rs"]
mod device_sync;
#[allow(dead_code)]
#[path = "../src/proxy.rs"]
mod proxy;
#[cfg(windows)]
#[allow(dead_code)]
#[path = "../src/windows_permissions.rs"]
mod windows_permissions;
