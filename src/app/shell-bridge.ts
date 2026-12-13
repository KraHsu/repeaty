import { inject, type InjectionKey } from 'vue'

export interface RecentLibraryItem {
  id: string
  name: string
  path: string
  open: () => Promise<void> | void
}

export interface DesktopShellSnapshot {
  workspace: { id: string; name: string; path: string } | null
  recent: RecentLibraryItem[]
  autoBackupError: string | null
}

export interface ShellBridge {
  updateDesktopShell: (snapshot: DesktopShellSnapshot | null) => void
  openWorkspace: () => void
  consumePendingSyncConflicts?: () => boolean
  clearPendingSyncConflicts?: () => void
}

export const shellBridgeKey: InjectionKey<ShellBridge> = Symbol('repeaty-shell-bridge')

export function useOptionalShellBridge(): ShellBridge | undefined {
  return inject(shellBridgeKey, undefined)
}
