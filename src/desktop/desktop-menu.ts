import type { Ref } from 'vue'
import type { InputController } from '../input/controller'

/** Event emitted by `src-tauri/src/desktop_menu.rs` for the macOS application menu. */
export const DESKTOP_MENU_EVENT = 'desktop-menu-command'

/** Commands forwarded by the native menu; Quit and the repository link stay native. */
export const desktopMenuCommands = [
  'settings',
  'new-card',
  'new-deck',
  'open-library',
  'toggle-sidebar',
  'toggle-logs',
  'start-review',
  'shortcuts',
] as const
export type DesktopMenuCommand = (typeof desktopMenuCommands)[number]

export function parseDesktopMenuCommand(payload: unknown): DesktopMenuCommand | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const command = (payload as { command?: unknown }).command
  return typeof command === 'string' && (desktopMenuCommands as readonly string[]).includes(command)
    ? (command as DesktopMenuCommand)
    : undefined
}

type Stop = () => void | Promise<void>
export interface DesktopMenuSource {
  listen(event: string, handler: (event: { payload: unknown }) => void): Promise<Stop>
}

export interface DesktopMenuApplication {
  input: Pick<InputController, 'run'>
  modal: Readonly<Ref<unknown>>
  navigate: (tab: 'settings') => unknown
  editDeck: () => void
  openLibrary: () => Promise<unknown>
  onError?: (issue: unknown) => void
}

/**
 * Menu items use the same command table as buttons and shortcuts, so availability rules
 * (open dialogs, busy sessions, review locks) stay in one place. Direct actions that have
 * no input command only run while no dialog owns the window.
 */
export function createDesktopMenuActions(
  application: DesktopMenuApplication,
): Record<DesktopMenuCommand, () => unknown> {
  const { input, modal } = application
  const free = (action: () => unknown) => () => {
    if (modal.value) return
    try {
      const pending = action()
      if (pending instanceof Promise) void pending.catch((issue) => application.onError?.(issue))
    } catch (issue) {
      application.onError?.(issue)
    }
  }
  return {
    settings: free(() => application.navigate('settings')),
    'new-card': () => input.run('app.add'),
    'new-deck': free(() => application.editDeck()),
    'open-library': free(() => application.openLibrary()),
    'toggle-sidebar': () => input.run('app.sidebar'),
    'toggle-logs': () => input.run('app.logs'),
    'start-review': () => input.run('app.review'),
    shortcuts: () => input.run('app.shortcuts'),
  }
}

/** Subscribes to native menu commands; the returned cleanup also covers a late registration. */
export function connectDesktopMenu(
  source: DesktopMenuSource,
  actions: Record<DesktopMenuCommand, () => unknown>,
): () => void {
  let alive = true
  let stop: Stop | undefined
  const release = (listener: Stop) => {
    try {
      void Promise.resolve(listener()).catch(() => {})
    } catch {
      /* The window is already closing. */
    }
  }
  void source
    .listen(DESKTOP_MENU_EVENT, ({ payload }) => {
      if (!alive) return
      const command = parseDesktopMenuCommand(payload)
      if (command) void Promise.resolve(actions[command]()).catch(() => {})
    })
    .then((listener) => {
      if (alive) stop = listener
      else release(listener)
    })
    .catch(() => {})
  return () => {
    alive = false
    if (stop) release(stop)
    stop = undefined
  }
}
