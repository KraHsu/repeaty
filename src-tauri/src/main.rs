#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod collection;
mod desktop_experience;
mod desktop_menu;
mod device_sync;
mod exports;
mod mcp;
mod plugins;
mod proxy;
mod sync_host;
mod window_frame;
#[cfg(windows)]
mod windows_permissions;
mod workspace_backups;
mod workspaces;
use plugins::Plugins;
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Mutex;

struct Desktop {
    plugins: Plugins,
    exports: Arc<Mutex<exports::Exporter>>,
    export_generation: Arc<AtomicU64>,
    mcp: Arc<mcp::Mcp>,
}
fn main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("library-unavailable".into())
    }
}
#[tauri::command]
async fn window_snap_epoch(window: tauri::WebviewWindow) -> Result<Option<u64>, String> {
    main_window(&window)?;
    window_frame::claim(window).await
}
#[tauri::command]
async fn window_snap_region(
    window: tauri::WebviewWindow,
    epoch: u64,
    rect: Option<window_frame::Region>,
) -> Result<bool, String> {
    main_window(&window)?;
    window_frame::update(window, epoch, rect).await
}
#[tauri::command]
fn mcp_attach(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    on_request: tauri::ipc::Channel<mcp::BridgeRequest>,
) -> Result<String, String> {
    main_window(&window)?;
    Ok(state.mcp.attach(Arc::new(move |request| {
        on_request.send(request).map_err(|_| ())
    })))
}
#[tauri::command]
fn mcp_workspace(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    attachment: String,
    workspace: mcp::Workspace,
) -> Result<(), String> {
    main_window(&window)?;
    state
        .mcp
        .workspace(&attachment, workspace)
        .map_err(str::to_owned)
}
#[tauri::command]
fn mcp_reply(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    id: String,
    scope: String,
    reply: mcp::Reply,
) -> Result<(), String> {
    main_window(&window)?;
    state.mcp.reply(&id, &scope, reply).map_err(str::to_owned)
}
#[tauri::command]
fn mcp_status(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
) -> Result<mcp::Status, String> {
    main_window(&window)?;
    Ok(state.mcp.status())
}
#[tauri::command]
async fn mcp_start(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
) -> Result<mcp::Status, String> {
    main_window(&window)?;
    state.mcp.start().await.map_err(str::to_owned)
}
#[tauri::command]
fn mcp_stop(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
) -> Result<mcp::Status, String> {
    main_window(&window)?;
    Ok(state.mcp.stop())
}
#[tauri::command]
fn mcp_client_configuration(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    client: mcp::Client,
) -> Result<String, String> {
    main_window(&window)?;
    let executable = std::env::current_exe().map_err(|_| "invalid-data")?;
    state
        .mcp
        .client_configuration(client, &executable)
        .map_err(str::to_owned)
}
#[tauri::command]
async fn plugin_host(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    workspaces: State<'_, workspaces::Workspaces>,
    token: String,
    id: String,
    operation: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    main_window(&window)?;
    state
        .plugins
        .call(&workspaces, token, id, operation, payload)
        .await
}
#[tauri::command]
async fn plugin_manage(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    workspaces: State<'_, workspaces::Workspaces>,
    token: String,
    id: String,
    operation: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    main_window(&window)?;
    state
        .plugins
        .manage(&workspaces, token, id, operation, payload)
        .await
}
fn parse_external(url: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "invalid-url")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("invalid-url".into());
    }
    Ok(parsed.into())
}
fn open_external_detached(url: &str) {
    if let Ok(parsed) = parse_external(url) {
        tauri::async_runtime::spawn_blocking(move || {
            let _ = open::that_detached(parsed);
        });
    }
}
#[tauri::command]
async fn open_external(window: tauri::WebviewWindow, url: String) -> Result<(), String> {
    main_window(&window)?;
    let parsed = parse_external(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        open::that_detached(parsed).map_err(|_| "open-failed".to_owned())
    })
    .await
    .map_err(|_| "open-failed".to_owned())?
}
#[tauri::command]
fn desktop_proxy_status(
    window: tauri::WebviewWindow,
    state: State<'_, Arc<proxy::ProxyManager>>,
) -> Result<proxy::ProxyStatus, String> {
    main_window(&window)?;
    state.status()
}
#[tauri::command]
async fn desktop_proxy_configure(
    window: tauri::WebviewWindow,
    state: State<'_, Arc<proxy::ProxyManager>>,
    configuration: proxy::ProxyConfigurationInput,
) -> Result<proxy::ProxyStatus, String> {
    main_window(&window)?;
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.configure(configuration))
        .await
        .map_err(|_| "desktop-proxy-unavailable".to_owned())?
}
#[tauri::command]
async fn desktop_proxy_test(
    window: tauri::WebviewWindow,
    state: State<'_, Arc<proxy::ProxyManager>>,
    input: Option<proxy::ProxyTestInput>,
) -> Result<proxy::ProxyTestResult, String> {
    main_window(&window)?;
    proxy::test_connection(&state, input).await
}
#[tauri::command]
async fn export_begin(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    filename: String,
) -> Result<Option<String>, String> {
    main_window(&window)?;
    if filename.len() > 128
        || !filename
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err("invalid-data".into());
    }
    let generation = state.export_generation.load(Ordering::Acquire);
    let mut exports = state
        .exports
        .clone()
        .try_lock_owned()
        .map_err(|_| "export-busy")?;
    exports.clear_before(generation);
    if exports.active() {
        return Err("export-busy".into());
    }
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_file_name(filename)
            .blocking_save_file()
    })
    .await
    .map_err(|_| "export-failed")?;
    if state.export_generation.load(Ordering::Acquire) != generation {
        return Err("export-failed".into());
    }
    let Some(file) = chosen else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|_| "invalid-path")?;
    tauri::async_runtime::spawn_blocking(move || exports.begin_for_generation(path, generation))
        .await
        .map_err(|_| "export-failed".to_owned())?
        .map(Some)
}
#[tauri::command]
async fn export_write(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    token: String,
    chunk: String,
) -> Result<(), String> {
    main_window(&window)?;
    let mut exports = state.exports.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || exports.write(&token, &chunk))
        .await
        .map_err(|_| "export-failed".to_owned())?
}
#[tauri::command]
async fn export_finish(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    token: String,
) -> Result<(), String> {
    main_window(&window)?;
    let mut exports = state.exports.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || exports.finish(&token))
        .await
        .map_err(|_| "export-failed".to_owned())?
}
#[tauri::command]
async fn export_cancel(
    window: tauri::WebviewWindow,
    state: State<'_, Desktop>,
    token: String,
) -> Result<(), String> {
    main_window(&window)?;
    let mut exports = state.exports.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || exports.cancel(&token))
        .await
        .map_err(|_| "export-failed".to_owned())?
}
fn main() {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--cli") {
        std::process::exit(mcp::cli::run(std::env::args_os().skip(2).collect()).into());
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--mcp-stdio")
    {
        if let Err(error) = mcp::stdio::run(std::env::args_os().skip(2).collect()) {
            eprintln!("Repeaty MCP: {error}");
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg| arg == "--background") {
                desktop_experience::show_main(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))?;
            }
            #[cfg(windows)]
            {
                windows_permissions::restrict_directory(&directory)?;
            }
            let proxy = proxy::ProxyManager::new(&directory);
            app.manage(proxy.clone());
            app.manage(Desktop {
                exports: Arc::new(Mutex::new(exports::Exporter::default())),
                export_generation: Arc::new(AtomicU64::new(0)),
                mcp: Arc::new(mcp::Mcp::with_connection_file(
                    directory.join("mcp.connection.json"),
                )),
                plugins: Plugins::new_with_proxy(&directory, proxy.clone())?,
            });
            app.manage(workspaces::Workspaces::new(&directory));
            let sync = device_sync::SyncService::new_with_proxy(&directory, proxy.clone())
                .map_err(std::io::Error::other)?;
            app.state::<workspaces::Workspaces>()
                .attach_sync(&sync)
                .map_err(std::io::Error::other)?;
            app.manage(sync);
            app.manage(workspace_backups::Backups::new(&directory));
            let collection = collection::Collection::new_with_proxy(&directory, proxy)?;
            collection.attach_workspace(app.state::<workspaces::Workspaces>().active_identity());
            app.manage(collection);
            app.manage(collection::Capture::new(&directory)?);
            app.manage(desktop_experience::Experience::new(&directory));
            // Failure here must not prevent opening a local learning library.
            let _ = app.handle().plugin(
                tauri_plugin_autostart::Builder::new()
                    .arg("--background")
                    .build(),
            );
            let _ = desktop_experience::install_tray(app.handle());
            // Some Wayland environments do not expose a global-hotkey backend. Collection
            // and the rest of the application must remain available there.
            let shortcut_available = app
                .handle()
                .plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(collection::capture_shortcut)
                        .build(),
                )
                .is_ok();
            app.state::<collection::Capture>()
                .set_shortcut_available(shortcut_available);
            let builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Repeaty")
                    .resizable(true)
                    .shadow(true)
                    .visible(!app.state::<desktop_experience::Experience>().start_hidden())
                    .inner_size(1280.0, 850.0)
                    .min_inner_size(500.0, 400.0);
            // macOS keeps the native frame so the system owns the traffic lights, fullscreen,
            // zoom, dragging and double-click behavior. The overlay title bar lets the web
            // toolbar share one row with them; the lights are centered in its 48px height.
            #[cfg(target_os = "macos")]
            let builder = builder
                .decorations(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(18.0, 17.0));
            // Windows and Linux draw their own titlebar controls (with the Windows 11 Snap
            // menu) in the webview.
            #[cfg(not(target_os = "macos"))]
            let builder = builder.decorations(false);
            let window = builder
                .on_navigation(|url| {
                    let bundled = matches!(
                        (url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                    );
                    let development = cfg!(debug_assertions)
                        && url.as_str().starts_with("http://localhost:4178/");
                    bundled || development
                })
                .on_new_window(|url, _| {
                    open_external_detached(url.as_str());
                    tauri::webview::NewWindowResponse::Deny
                })
                .on_page_load(|window, payload| {
                    if payload.event() == tauri::webview::PageLoadEvent::Started {
                        let experience = window.state::<desktop_experience::Experience>();
                        experience.cancel_transfer();
                        experience.reset_quit();
                        window_frame::page_started(&window);
                        let desktop = window.state::<Desktop>();
                        desktop.mcp.detach();
                        let generation =
                            desktop.export_generation.fetch_add(1, Ordering::AcqRel) + 1;
                        let exports = desktop.exports.clone();
                        tauri::async_runtime::spawn(async move {
                            let mut guard = exports.lock_owned().await;
                            let _ = tauri::async_runtime::spawn_blocking(move || {
                                guard.clear_before(generation);
                            })
                            .await;
                        });
                        window.state::<workspace_backups::Backups>().cancel_all();
                        window.state::<collection::Collection>().invalidate();
                        window.state::<collection::Capture>().invalidate();
                        window
                            .state::<workspaces::Workspaces>()
                            .invalidate_watches();
                    }
                })
                .build()?;
            window_frame::install(&window);
            // The application menu bar exists only on macOS. A menu failure must not prevent
            // opening the learning library; the toolbar and shortcuts remain available.
            #[cfg(target_os = "macos")]
            let _ = desktop_menu::install(app.handle());
            collection::start_capture(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sync_host::device_sync_request,
            mcp_attach,
            mcp_workspace,
            mcp_reply,
            mcp_status,
            mcp_start,
            mcp_stop,
            mcp_client_configuration,
            export_begin,
            export_write,
            export_finish,
            export_cancel,
            plugin_host,
            plugin_manage,
            window_snap_epoch,
            window_snap_region,
            desktop_experience::desktop_experience_status,
            desktop_experience::desktop_experience_configure,
            desktop_experience::desktop_autostart,
            desktop_experience::desktop_close_action,
            desktop_experience::desktop_cancel_quit,
            desktop_experience::desktop_update_check,
            desktop_experience::desktop_update_download,
            desktop_experience::desktop_update_cancel,
            desktop_experience::desktop_update_install,
            desktop_experience::desktop_diagnostics,
            desktop_proxy_status,
            desktop_proxy_configure,
            desktop_proxy_test,
            workspaces::workspace_status,
            workspaces::workspace_choose,
            workspaces::workspace_recent,
            workspaces::workspace_close,
            workspaces::workspace_restore,
            workspaces::workspace_read,
            workspaces::workspace_write,
            workspaces::workspace_open_folder,
            workspaces::workspace_watch,
            workspaces::workspace_unwatch,
            workspace_backups::workspace_backups,
            workspace_backups::workspace_backup_cancel,
            collection::collection_bind_scope,
            collection::collection_directories,
            collection::collection_directory_choose,
            collection::collection_directory_list,
            collection::collection_directory_read,
            collection::collection_directory_disconnect,
            collection::collection_directory_cancel,
            collection::collection_directory_index,
            collection::collection_directory_search,
            collection::collection_download,
            collection::collection_capture_status,
            collection::collection_capture_configure,
            collection::collection_capture_clipboard,
            collection::collection_capture_take,
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("Unable to start Repeaty");
}
