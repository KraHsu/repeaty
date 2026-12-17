//! Native macOS application menu.
//!
//! Only macOS attaches this menu; Windows and Linux keep the custom titlebar and have no
//! application menu bar. The builder still compiles on every platform so that `clippy` and
//! the unit tests cover it from Linux CI. Menu items never call learning-library code
//! directly: each one is forwarded to the main webview as a typed `desktop-menu-command`
//! event and runs through the same frontend command table as buttons and shortcuts.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Serialize;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, Runtime};

/// Event received by `src/desktop/desktop-menu.ts`.
pub const EVENT: &str = "desktop-menu-command";
const ID_PREFIX: &str = "repeaty-menu:";
const REPOSITORY_URL: &str = "https://github.com/KraHsu/repeaty";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MenuCommand {
    Settings,
    NewCard,
    NewDeck,
    OpenLibrary,
    ToggleSidebar,
    ToggleLogs,
    StartReview,
    Shortcuts,
    /// Opens the public repository natively; never forwarded to the webview.
    Repository,
    /// Requests the guarded frontend close flow; never forwarded to the webview.
    Quit,
}

impl MenuCommand {
    pub const ALL: [MenuCommand; 10] = [
        MenuCommand::Settings,
        MenuCommand::NewCard,
        MenuCommand::NewDeck,
        MenuCommand::OpenLibrary,
        MenuCommand::ToggleSidebar,
        MenuCommand::ToggleLogs,
        MenuCommand::StartReview,
        MenuCommand::Shortcuts,
        MenuCommand::Repository,
        MenuCommand::Quit,
    ];

    /// Stable native menu item identifier. The prefix keeps the tray menu's IDs separate.
    pub const fn id(self) -> &'static str {
        match self {
            MenuCommand::Settings => "repeaty-menu:settings",
            MenuCommand::NewCard => "repeaty-menu:new-card",
            MenuCommand::NewDeck => "repeaty-menu:new-deck",
            MenuCommand::OpenLibrary => "repeaty-menu:open-library",
            MenuCommand::ToggleSidebar => "repeaty-menu:toggle-sidebar",
            MenuCommand::ToggleLogs => "repeaty-menu:toggle-logs",
            MenuCommand::StartReview => "repeaty-menu:start-review",
            MenuCommand::Shortcuts => "repeaty-menu:shortcuts",
            MenuCommand::Repository => "repeaty-menu:repository",
            MenuCommand::Quit => "repeaty-menu:quit",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        if !id.starts_with(ID_PREFIX) {
            return None;
        }
        Self::ALL.into_iter().find(|command| command.id() == id)
    }

    /// macOS key equivalents. `CmdOrCtrl` resolves to ⌘ on macOS.
    pub const fn accelerator(self) -> Option<&'static str> {
        match self {
            MenuCommand::Settings => Some("CmdOrCtrl+,"),
            MenuCommand::NewCard => Some("CmdOrCtrl+N"),
            MenuCommand::NewDeck => Some("CmdOrCtrl+Shift+N"),
            MenuCommand::OpenLibrary => Some("CmdOrCtrl+O"),
            MenuCommand::ToggleSidebar => Some("Ctrl+Cmd+S"),
            MenuCommand::ToggleLogs => Some("CmdOrCtrl+J"),
            MenuCommand::StartReview => Some("CmdOrCtrl+R"),
            MenuCommand::Shortcuts => Some("CmdOrCtrl+/"),
            MenuCommand::Repository => None,
            MenuCommand::Quit => Some("CmdOrCtrl+Q"),
        }
    }

    /// Whether the frontend owns this command. Native-only commands are handled in Rust.
    pub const fn forwarded(self) -> bool {
        !matches!(self, MenuCommand::Repository | MenuCommand::Quit)
    }
}

/// Payload of [`EVENT`], e.g. `{ "command": "new-card" }`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct MenuPayload {
    pub command: MenuCommand,
}

fn item<R: Runtime, M: Manager<R>>(
    manager: &M,
    command: MenuCommand,
    label: &str,
) -> tauri::Result<MenuItem<R>> {
    // This menu is attached only on macOS; `muda` on Windows rejects `Cmd` (`Modifiers::META`)
    // when unit tests construct the menu there.
    let accelerator = if cfg!(target_os = "windows") && command == MenuCommand::ToggleSidebar {
        None
    } else {
        command.accelerator()
    };
    MenuItem::with_id(manager, command.id(), label, true, accelerator)
}

/// Builds the application menu without attaching it.
pub fn build<R: Runtime, M: Manager<R>>(manager: &M) -> tauri::Result<Menu<R>> {
    let separator = || PredefinedMenuItem::separator(manager);
    let about = PredefinedMenuItem::about(
        manager,
        Some("关于 Repeaty"),
        Some(AboutMetadata {
            name: Some("Repeaty".into()),
            version: Some(env!("CARGO_PKG_VERSION").into()),
            ..Default::default()
        }),
    )?;
    let application = Submenu::with_items(
        manager,
        "Repeaty",
        true,
        &[
            &about,
            &separator()?,
            &item(manager, MenuCommand::Settings, "设置…")?,
            &separator()?,
            &PredefinedMenuItem::services(manager, Some("服务"))?,
            &separator()?,
            &PredefinedMenuItem::hide(manager, Some("隐藏 Repeaty"))?,
            &PredefinedMenuItem::hide_others(manager, Some("隐藏其他"))?,
            &PredefinedMenuItem::show_all(manager, Some("全部显示"))?,
            &separator()?,
            &item(manager, MenuCommand::Quit, "退出 Repeaty")?,
        ],
    )?;
    let file = Submenu::with_items(
        manager,
        "文件",
        true,
        &[
            &item(manager, MenuCommand::NewCard, "新建卡片")?,
            &item(manager, MenuCommand::NewDeck, "新建卡组")?,
            &separator()?,
            &item(manager, MenuCommand::OpenLibrary, "打开学习库…")?,
            &separator()?,
            &PredefinedMenuItem::close_window(manager, Some("关闭窗口"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        manager,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(manager, Some("撤销"))?,
            &PredefinedMenuItem::redo(manager, Some("重做"))?,
            &separator()?,
            &PredefinedMenuItem::cut(manager, Some("剪切"))?,
            &PredefinedMenuItem::copy(manager, Some("拷贝"))?,
            &PredefinedMenuItem::paste(manager, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(manager, Some("全选"))?,
        ],
    )?;
    let view = Submenu::with_items(
        manager,
        "显示",
        true,
        &[
            &item(manager, MenuCommand::ToggleSidebar, "切换侧栏")?,
            &item(manager, MenuCommand::ToggleLogs, "输出日志")?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(manager, Some("进入全屏幕"))?,
        ],
    )?;
    let study = Submenu::with_items(
        manager,
        "学习",
        true,
        &[&item(manager, MenuCommand::StartReview, "开始复习")?],
    )?;
    let window = Submenu::with_items(
        manager,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(manager, Some("最小化"))?,
            &PredefinedMenuItem::maximize(manager, Some("缩放"))?,
            &separator()?,
            &PredefinedMenuItem::bring_all_to_front(manager, Some("前置全部窗口"))?,
        ],
    )?;
    let help = Submenu::with_items(
        manager,
        "帮助",
        true,
        &[
            &item(manager, MenuCommand::Shortcuts, "快捷键")?,
            &item(manager, MenuCommand::Repository, "GitHub 仓库")?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    Menu::with_items(
        manager,
        &[&application, &file, &edit, &view, &study, &window, &help],
    )
}

/// Runs one native menu selection. Unknown identifiers (for example tray items) are ignored.
pub fn dispatch(app: &tauri::AppHandle, id: &str) {
    let Some(command) = MenuCommand::from_id(id) else {
        return;
    };
    match command {
        MenuCommand::Repository => super::open_external_detached(REPOSITORY_URL),
        MenuCommand::Quit => super::desktop_experience::request_quit(app),
        command => {
            debug_assert!(command.forwarded());
            super::desktop_experience::show_main(app);
            let _ = app.emit_to("main", EVENT, MenuPayload { command });
        }
    }
}

/// Attaches the application menu. Called only on macOS.
pub fn install(app: &tauri::AppHandle) -> tauri::Result<()> {
    app.set_menu(build(app)?)?;
    app.on_menu_event(|app, event| dispatch(app, event.id().as_ref()));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn command_ids_are_unique_prefixed_and_round_trip() {
        let mut seen = HashSet::new();
        for command in MenuCommand::ALL {
            let id = command.id();
            assert!(id.starts_with(ID_PREFIX), "{id}");
            assert!(seen.insert(id), "duplicate {id}");
            assert_eq!(MenuCommand::from_id(id), Some(command));
        }
        assert_eq!(seen.len(), MenuCommand::ALL.len());
    }

    #[test]
    fn foreign_and_malformed_ids_are_ignored() {
        for id in [
            "",
            "repeaty-open",
            "repeaty-quit",
            "settings",
            "repeaty-menu:",
            "repeaty-menu:unknown",
            "REPEATY-MENU:SETTINGS",
            "repeaty-menu:settings ",
        ] {
            assert_eq!(MenuCommand::from_id(id), None, "{id:?}");
        }
    }

    #[test]
    fn forwarded_payloads_match_the_frontend_contract() {
        let forwarded: Vec<_> = MenuCommand::ALL
            .into_iter()
            .filter(|command| command.forwarded())
            .map(|command| serde_json::to_value(MenuPayload { command }).unwrap())
            .collect();
        assert_eq!(
            forwarded,
            [
                "settings",
                "new-card",
                "new-deck",
                "open-library",
                "toggle-sidebar",
                "toggle-logs",
                "start-review",
                "shortcuts",
            ]
            .map(|command| serde_json::json!({ "command": command }))
        );
        for command in MenuCommand::ALL {
            let expected = command.id().trim_start_matches(ID_PREFIX);
            assert_eq!(serde_json::to_value(command).unwrap(), expected);
        }
        assert!(!MenuCommand::Repository.forwarded());
        assert!(!MenuCommand::Quit.forwarded());
    }

    #[test]
    fn key_equivalents_are_unique() {
        let accelerators: Vec<_> = MenuCommand::ALL
            .into_iter()
            .filter_map(MenuCommand::accelerator)
            .collect();
        let unique: HashSet<_> = accelerators.iter().collect();
        assert_eq!(unique.len(), accelerators.len());
        assert_eq!(MenuCommand::Settings.accelerator(), Some("CmdOrCtrl+,"));
        assert_eq!(MenuCommand::ToggleSidebar.accelerator(), Some("Ctrl+Cmd+S"));
        assert_eq!(MenuCommand::Shortcuts.accelerator(), Some("CmdOrCtrl+/"));
    }

    #[test]
    fn menu_builds_with_every_command_item() {
        let app = tauri::test::mock_app();
        let menu = build(app.handle()).unwrap();
        for command in MenuCommand::ALL {
            assert!(menu.get(command.id()).is_none(), "items live in submenus");
        }
        let items = menu.items().unwrap();
        assert_eq!(items.len(), 7);
        let mut found = HashSet::new();
        for submenu in items.iter().filter_map(|item| item.as_submenu()) {
            for command in MenuCommand::ALL {
                if submenu.get(command.id()).is_some() {
                    assert!(found.insert(command), "{command:?} appears twice");
                }
            }
        }
        assert_eq!(found.len(), MenuCommand::ALL.len());
    }
}
