import { ref, defineAsyncComponent, type Component } from 'vue'
export const workspaceAvailable = ref(true)
import { createRepository } from '../core/storage'
import type { LearningReader } from '../core/learning-reader'
import { createBrowserDeviceSync } from '../browser/device-sync'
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
  return createRepository('repeaty', onBlocked, { compactHistory: true })
}

export const createExportFile:
  ((filename: string) => Promise<WritableStream<Uint8Array>>) | undefined = undefined

export const workspacePendingCount = ref(0)
export const workspaceDetectionError = ref(false)
export async function connectWorkspaceMonitor(_reader: LearningReader): Promise<() => void> {
  return () => {}
}
