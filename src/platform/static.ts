import { ref, defineAsyncComponent, type Component } from 'vue'
export const workspaceAvailable = ref(true)
import { createRepository } from '../core/storage'
import type { LearningReader } from '../core/learning-reader'
import { createBrowserDeviceSync } from '../browser/device-sync'
import { registerBrowserSyncValues } from '../plugins/platform-browser'
import { useSettingsStore } from '../settings-store'
import { restorePluginPreferences } from '../plugins/preferences'
export const PlatformSettings: Component | undefined = undefined
export const SyncSettingsPanel: Component | undefined = defineAsyncComponent(
  () => import('../sync/SyncSettings.vue'),
)
export const createDeviceSync:
  | ((
      options: import('../sync/controller').DeviceSyncOptions,
    ) => Promise<import('../sync/controller').DeviceSyncController>)
  | undefined = (options) => createBrowserDeviceSync(options, options.storage)
export const DraftWorkbench: Component | undefined = undefined
export const DesktopTitlebar: Component | undefined = undefined
export const WorkspaceBackupTools: Component | undefined = undefined
export async function connectAutomaticBackups(_reader: LearningReader): Promise<() => void> {
  return () => {}
}
export const WorkspaceBrowser = defineAsyncComponent(
  () => import('../browser/WorkspaceBrowser.vue'),
)
export const WorkspaceNotice = defineAsyncComponent(() => import('../browser/WorkspaceNotice.vue'))
export async function initializePlatform() {}
export async function connectLearningReader(_reader: LearningReader): Promise<() => void> {
  return () => {}
}
export async function connectWindowCloseGuard(
  _beforeClose: () => boolean | Promise<boolean>,
): Promise<() => void> {
  return () => {}
}
export function connectWorkspaceLeaveGuard(
  _beforeLeave: () => boolean | Promise<boolean>,
): () => void {
  return () => {}
}
export async function createWorkspaceRepository(onBlocked: () => void) {
  const repository = await createRepository('repeaty', onBlocked, { compactHistory: true })
  const scope = 'local:repeaty'
  registerBrowserSyncValues(scope, repository)
  const hydrateBrowserSettings = async () => {
    if (typeof localStorage === 'undefined') return
    const values = await repository.listSyncValues('settings')
    for (const [key, value] of Object.entries(values)) {
      if (key.startsWith('plugin:') && typeof value === 'string') localStorage.setItem(key, value)
    }
    restorePluginPreferences()
  }
  if (typeof localStorage !== 'undefined') {
    useSettingsStore({
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => {
        localStorage.setItem(key, value)
        if (key.startsWith('plugin:')) return repository.writeSyncValue('settings', key, value)
      },
    })
    void hydrateBrowserSettings().catch(() => {})
  }
  const originalClose = repository.close.bind(repository)
  repository.close = async () => {
    registerBrowserSyncValues(scope, undefined)
    await originalClose()
  }
  return repository
}

export const createExportFile:
  ((filename: string) => Promise<WritableStream<Uint8Array>>) | undefined = undefined

export const workspacePendingCount = ref(0)
export const workspaceDetectionError = ref(false)
export async function connectWorkspaceMonitor(_reader: LearningReader): Promise<() => void> {
  return () => {}
}
