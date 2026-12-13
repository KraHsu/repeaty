import { useNativeCollection } from './useNativeCollection'
import { useDeviceSync } from './useDeviceSync'
import { useSyncFeedback, hasUnresolvedSyncConflicts } from './useSyncFeedback'
import { useSourceConnections } from './useSourceConnections'
import { computed, nextTick, onScopeDispose, provide, ref, shallowRef, unref, watch } from 'vue'
import {
  shellBridgeKey,
  useOptionalShellBridge,
  type DesktopShellSnapshot,
  type RecentLibraryItem,
  type ShellBridge,
} from './shell-bridge'
export {
  shellBridgeKey,
  useOptionalShellBridge,
  type DesktopShellSnapshot,
  type RecentLibraryItem,
  type ShellBridge,
}
import { workspaceDetectionError, workspacePendingCount } from '@repeaty-platform'
import { t } from '../i18n'
import { useLibrary } from '../composables/useLibrary'
import { useReadingProgress } from '../composables/useReadingProgress'
import { useOffline } from '../composables/useOffline'
import { useNotifications } from '../notifications'
import { useBrowserWorkspaceStore } from '../stores/browser-workspace'
import { useStudyActivity } from './useStudyActivity'
import { useStudyClock } from './useStudyClock'
import { useAppNavigation } from './useAppNavigation'
import { useLibraryQueries } from './useLibraryQueries'
import { useOperationRunner } from './useOperationRunner'
import { useStudyViews } from './useStudyViews'
import { useEditorActions } from './useEditorActions'
import { useSourceActions } from './useSourceActions'
import { useStudyActions } from './useStudyActions'
import { useBackupActions } from './useBackupActions'
import { useApplicationLifecycle } from './useApplicationLifecycle'
import { providePluginManager, usePluginManager } from '../plugins/manager'
import { usePluginViews } from './usePluginViews'
import { createPluginReviewReader } from '../plugins/activity'
import { useReadingLeaveGuard } from './useReadingLeaveGuard'
import { useAutomationConsent } from './useAutomationConsent'
import { usePluginNetworkConsent } from './usePluginNetworkConsent'
import { useInputCommands } from '../input/controller'
import { provideMenuPreferences } from '../input/menus'
import { desktopEdition } from '../edition'

export interface SyncBlockContext {
  ready: boolean
  busy: boolean
  desktopEdition: boolean
  inReview: boolean
  inMixed: boolean
  hasModal: boolean
  sourceLocked: boolean
  sourceStudying: boolean
  hasMixedReader: boolean
}

export function resolveSyncBlockedReason(ctx: SyncBlockContext): string | null {
  if (!ctx.ready) return ctx.desktopEdition ? '请先打开桌面工作目录。' : '学习库尚未准备好。'
  if (ctx.busy) return '学习库正在保存，请稍后再合入。'
  if (ctx.inReview || ctx.inMixed) return '请先结束当前复习，再合入同步更新。'
  if (ctx.hasModal || ctx.sourceLocked || ctx.sourceStudying || ctx.hasMixedReader)
    return '请先结束阅读或编辑，再合入同步更新。'
  return null
}

export type AttentionItemKind =
  'workspace' | 'sync-pending' | 'sync-conflict' | 'sync-error' | 'backup-error'

export interface AttentionItem {
  id: string
  kind: AttentionItemKind
  category: string
  label: string
  severity: 'neutral' | 'warning'
  actionLabel: string
  actionStyle: 'primary' | 'link'
  disabled?: boolean
  disabledReason?: string
  action: () => void | Promise<void>
}

export interface AttentionSummary {
  items: AttentionItem[]
  count: number
  syncing: boolean
  visible: boolean
  tone: 'busy' | 'warning' | 'neutral'
  workspacePendingCount: number
  hasWorkspaceDetectionError: boolean
  syncPendingCount: number
  syncUnresolvedConflictCount: number
  syncHasConflicts: boolean
  syncHasError: boolean
  hasAutoBackupError: boolean
  mobileBadgeCount: number
  hasMobileBadgeError: boolean
}

/** One composition root owns UI controllers and connects the selected storage adapter. */
export function createApplication() {
  const plugins = usePluginManager()
  providePluginManager(plugins)
  const { clearNotifications, notify } = useNotifications()
  const browserWorkspaceStore = useBrowserWorkspaceStore()

  const workspace = useLibrary()
  const input = useInputCommands(workspace.scope)
  const menus = provideMenuPreferences(workspace.scope)
  watch(
    () =>
      plugins.pluginRuntime.installations.flatMap((owner) =>
        (owner.commands ?? []).map((command) => ({ owner, command })),
      ),
    (entries, _previous, onCleanup) => {
      const disposers = entries.map(({ owner, command }) =>
        input.registerDefinition({
          id: `plugin:${owner.plugin.id}:${command.id}`,
          title: `${owner.plugin.label} · ${command.title}`,
          context: 'material',
          defaultShortcuts: command.shortcut ? [command.shortcut] : [],
        }),
      )
      onCleanup(() => disposers.forEach((dispose) => dispose()))
    },
    { immediate: true },
  )
  const networkConsent = usePluginNetworkConsent(workspace.scope)
  onScopeDispose(plugins.setNetworkConsent(networkConsent.consent))
  const automationConsent = useAutomationConsent(workspace.scope)
  onScopeDispose(
    plugins.setAutomationHost((owner) =>
      workspace.automationApi(
        { ...owner, actorId: `plugin:${owner.pluginId}` },
        automationConsent.consent,
      ),
    ),
  )
  const releaseMaterials = plugins.setMaterialHost((owner) =>
    workspace.materialApi(owner, (id) =>
      plugins.pluginRuntime.installations
        .find((entry) => entry.plugin.id === owner.pluginId)
        ?.importers?.find((entry) => entry.id === id),
    ),
  )
  onScopeDispose(releaseMaterials)
  const readingProgress = useReadingProgress(workspace)
  const offline = useOffline()
  const { library, ready, busy, loadError, backups, backupError } = workspace
  const collection = computed(() => {
    const scope = workspace.scope.value
    if (!ready.value || !scope) return undefined
    return workspace.collectionApi(() =>
      plugins.pluginRuntime.installations.flatMap((installation) =>
        (installation.importers ?? []).map((importer) => ({
          pluginId: installation.plugin.id,
          id: importer.id,
          title: importer.title,
          extensions: importer.extensions,
          current: () =>
            workspace.scope.value === scope &&
            plugins.pluginRuntime.installations.some(
              (entry) =>
                entry.instanceId === installation.instanceId && entry.importers?.includes(importer),
            ),
          parse: (file, files, signal) =>
            plugins.parseMaterialFile(installation.plugin.id, importer.id, file, { signal, files }),
        })),
      ),
    )
  })
  const sourceConnections = useSourceConnections(workspace, plugins)
  const capture = useNativeCollection(workspace, collection)
  const base = {
    input,
    menus,
    sourceConnections,
    capture,
    workspace,
    readingProgress,
    offline,
    library,
    ready,
    busy,
    loadError,
    backups,
    backupError,
    collection,
  }
  const clock = useStudyClock()
  const views = useStudyViews()
  const leaveReading = useReadingLeaveGuard({
    scope: workspace.scope,
    busy,
    ...views,
    reading: readingProgress,
  })
  let activity: ReturnType<typeof useStudyActivity> | undefined
  function beforeLeave(allowBackgroundSave = false): boolean | Promise<boolean> {
    const expectedScope = workspace.scope.value
    const reading = leaveReading(allowBackgroundSave)
    if (allowBackgroundSave) return reading
    return Promise.resolve(reading).then(async (allowed) => {
      if (!allowed) return false
      try {
        await activity?.flush()
        return true
      } catch {
        if (workspace.scope.value === expectedScope)
          notify('学习活动记录尚未保存，请重试后再关闭或切换学习库。', 'error', 'workspace', {
            title: '无法关闭或切换学习库',
            channel: 'workspace',
            presentation: 'modal',
          })
        return false
      }
    })
  }
  const navigation = useAppNavigation(undefined, () => beforeLeave(true))
  const activityPaused = ref(false)
  activity = useStudyActivity(
    workspace,
    computed(() => {
      if (navigation.mixed.value) return views.mixedController.value?.activityKind ?? 'other'
      if (navigation.review.value)
        return navigation.review.value.study && !navigation.review.value.study.reschedule
          ? 'practice'
          : 'review'
      return views.activeSource.value?.studying ? 'reading' : 'other'
    }),
    { paused: activityPaused },
  )
  const studyActivity = activity
  onScopeDispose(plugins.setStudyHost((owner) => workspace.studyApi(owner, studyActivity)))
  const extensions = usePluginViews(navigation, workspace.scope, plugins)
  const readPluginReviews = createPluginReviewReader()
  const pluginReviews = computed(() => readPluginReviews(library.value.reviews))
  const queries = useLibraryQueries({ ...base, ...clock, ...navigation })
  const runner = useOperationRunner({ ...base, ...clock })
  const editor = useEditorActions({ ...base, ...navigation, ...queries, ...runner, ...views })
  const sources = useSourceActions({ ...base, ...clock, ...runner })
  const study = useStudyActions({
    ...base,
    ...clock,
    ...navigation,
    ...runner,
    ...views,
    ...editor,
  })
  const transfers = useBackupActions({ ...base, ...clock, ...navigation, ...runner })
  const syncBlockedReason = computed(() =>
    resolveSyncBlockedReason({
      ready: ready.value,
      busy: busy.value,
      desktopEdition,
      inReview: Boolean(navigation.review.value),
      inMixed: Boolean(navigation.mixed.value),
      hasModal: Boolean(navigation.modal.value),
      sourceLocked: Boolean(views.activeSource.value?.locked),
      sourceStudying: Boolean(views.activeSource.value?.studying),
      hasMixedReader: Boolean(views.mixedReader.value),
    }),
  )
  const deviceSync = useDeviceSync(workspace, syncBlockedReason, () => plugins.reloadPlugins())
  const settingsTarget = shallowRef<string>()
  const settingsCategory = shallowRef<string>()
  const settingsCategoryToken = shallowRef(0)
  const detailsTarget = shallowRef<string>()
  const workspaceFocusPendingToken = shallowRef(0)
  const desktopShell = shallowRef<DesktopShellSnapshot | null>(null)
  let alive = true
  let pendingSyncConflictsScope: string | null = null
  onScopeDispose(() => {
    alive = false
    pendingSyncConflictsScope = null
  })
  function configurePlugin(id: string) {
    navigation.navigate('settings', () => {
      pendingSyncConflictsScope = null
      settingsCategory.value = undefined
      settingsTarget.value = id
    })
  }
  function configureSettings(category: string) {
    navigation.navigate('settings', () => {
      pendingSyncConflictsScope = null
      settingsTarget.value = undefined
      settingsCategory.value = category
      settingsCategoryToken.value++
    })
  }
  function showPluginDetails(id: string) {
    navigation.navigate('plugins', () => {
      detailsTarget.value = id
    })
  }
  function openWorkspacePending() {
    return navigation.navigate('workspace', () => {
      workspaceFocusPendingToken.value++
    })
  }
  function openSyncSettings(options?: { openConflicts?: boolean }) {
    const expectedScope = workspace.scope.value
    return navigation.navigate('settings', () => {
      settingsTarget.value = undefined
      settingsCategory.value = 'workspace.sync'
      settingsCategoryToken.value++
      pendingSyncConflictsScope = options?.openConflicts ? expectedScope : null
      if (options?.openConflicts && typeof window !== 'undefined') {
        void nextTick(() => {
          if (
            !alive ||
            workspace.scope.value !== expectedScope ||
            navigation.tab.value !== 'settings'
          ) {
            return
          }
          window.dispatchEvent(new CustomEvent('repeaty:open-sync-conflicts'))
        })
      }
    })
  }
  provide(shellBridgeKey, {
    updateDesktopShell(snapshot) {
      desktopShell.value = snapshot
    },
    openWorkspace() {
      void navigation.navigate('workspace')
    },
    consumePendingSyncConflicts() {
      const matched =
        alive &&
        pendingSyncConflictsScope !== null &&
        pendingSyncConflictsScope === workspace.scope.value &&
        navigation.tab.value === 'settings'
      pendingSyncConflictsScope = null
      return matched
    },
    clearPendingSyncConflicts() {
      pendingSyncConflictsScope = null
    },
  })
  useSyncFeedback({
    state: deviceSync.state,
    scope: workspace.scope,
    notify,
    openSyncSettings,
  })
  const pendingWorkspaceCount = computed(() => Number(unref(workspacePendingCount)) || 0)
  const hasWorkspaceDetectionError = computed(() => Boolean(unref(workspaceDetectionError)))
  const syncUnresolvedConflictCount = computed(() => {
    const state = deviceSync.state.value
    if (!state.available) return 0
    const structuralCount = state.conflicts.filter(
      (item) => item.resolvable === false || item.kind === 'structure',
    ).length
    if (typeof state.unresolvedConflictCount === 'number') {
      return Math.max(state.unresolvedConflictCount, structuralCount)
    }
    return state.conflicts.filter(
      (item) => item.resolvable === false || item.kind === 'structure' || !item.choice,
    ).length
  })
  const syncHasConflicts = computed(
    () => deviceSync.state.value.available && hasUnresolvedSyncConflicts(deviceSync.state.value),
  )
  const syncHasError = computed(
    () =>
      deviceSync.state.value.available &&
      (deviceSync.state.value.phase === 'error' || Boolean(deviceSync.state.value.error)),
  )
  const attentionItems = computed<AttentionItem[]>(() => {
    const list: AttentionItem[] = []
    if (pendingWorkspaceCount.value > 0 || hasWorkspaceDetectionError.value) {
      list.push({
        id: 'workspace',
        kind: 'workspace',
        category: t('文件'),
        label:
          pendingWorkspaceCount.value > 0
            ? t('{count} 项文件修改·待检查', { count: pendingWorkspaceCount.value })
            : t('文件修改·待检查'),
        severity: hasWorkspaceDetectionError.value ? 'warning' : 'neutral',
        actionLabel: t('前往'),
        actionStyle: 'link',
        action: async () => {
          await openWorkspacePending()
        },
      })
    }
    const syncState = deviceSync.state.value
    if (syncState.available && syncState.pending > 0 && !syncHasConflicts.value) {
      list.push({
        id: 'sync-pending',
        kind: 'sync-pending',
        category: t('同步'),
        label: t('{count} 项同步更新·待合入', { count: syncState.pending }),
        severity: 'neutral',
        actionLabel: t('合入'),
        actionStyle: 'primary',
        disabled: Boolean(syncBlockedReason.value) || syncState.phase === 'busy',
        disabledReason: syncBlockedReason.value ? t(syncBlockedReason.value) : undefined,
        action: () => deviceSync.run({ type: 'apply' }),
      })
    }
    if (syncHasConflicts.value) {
      list.push({
        id: 'sync-conflict',
        kind: 'sync-conflict',
        category: t('同步'),
        label:
          syncUnresolvedConflictCount.value > 0
            ? t('{count} 处同步冲突需要选择', { count: syncUnresolvedConflictCount.value })
            : t('同步冲突需要选择'),
        severity: 'warning',
        actionLabel: t('处理'),
        actionStyle: 'link',
        action: async () => {
          await openSyncSettings({ openConflicts: true })
        },
      })
    }
    if (syncHasError.value) {
      list.push({
        id: 'sync-error',
        kind: 'sync-error',
        category: t('同步'),
        label: syncState.error ? t(syncState.error) : t('同步出现异常'),
        severity: 'warning',
        actionLabel: t('处理'),
        actionStyle: 'link',
        action: async () => {
          await openSyncSettings({ openConflicts: syncHasConflicts.value })
        },
      })
    }
    if (desktopShell.value?.autoBackupError) {
      list.push({
        id: 'backup-error',
        kind: 'backup-error',
        category: t('备份'),
        label: t('自动备份失败'),
        severity: 'warning',
        actionLabel: t('查看'),
        actionStyle: 'link',
        action: async () => {
          await navigation.navigate('data')
        },
      })
    }
    return list
  })
  const attention = computed<AttentionSummary>(() => {
    const items = attentionItems.value
    const syncing = deviceSync.state.value.available && deviceSync.state.value.phase === 'busy'
    const hasWarning = items.some((item) => item.severity === 'warning')
    const tone: AttentionSummary['tone'] = syncing ? 'busy' : hasWarning ? 'warning' : 'neutral'
    const syncPending =
      deviceSync.state.value.available && !syncHasConflicts.value
        ? deviceSync.state.value.pending
        : 0
    const backupErrorCount = desktopShell.value?.autoBackupError ? 1 : 0
    const mobileBadgeCount =
      pendingWorkspaceCount.value +
      (syncHasConflicts.value ? syncUnresolvedConflictCount.value : syncPending) +
      backupErrorCount
    const hasMobileBadgeError =
      hasWorkspaceDetectionError.value ||
      syncHasConflicts.value ||
      syncHasError.value ||
      backupErrorCount > 0
    return {
      items,
      count: items.length,
      syncing,
      visible: items.length > 0 || syncing,
      tone,
      workspacePendingCount: pendingWorkspaceCount.value,
      hasWorkspaceDetectionError: hasWorkspaceDetectionError.value,
      syncPendingCount: syncPending,
      syncUnresolvedConflictCount: syncUnresolvedConflictCount.value,
      syncHasConflicts: syncHasConflicts.value,
      syncHasError: syncHasError.value,
      hasAutoBackupError: backupErrorCount > 0,
      mobileBadgeCount,
      hasMobileBadgeError,
    }
  })
  const activeLibraryName = computed(() => {
    if (desktopShell.value?.workspace?.name) return desktopShell.value.workspace.name
    if (!desktopEdition) {
      const trial = browserWorkspaceStore.active
      if (trial && trial.scope === workspace.scope.value) return trial.name
      return t('浏览器学习库')
    }
    return ''
  })
  const activeLibraryPath = computed(() => desktopShell.value?.workspace?.path ?? '')
  const activeLibraryId = computed(() => desktopShell.value?.workspace?.id ?? '')
  const recentLibraries = computed(() => desktopShell.value?.recent ?? [])
  watch(navigation.tab, (page) => {
    if (page !== 'settings') {
      settingsTarget.value = undefined
      settingsCategory.value = undefined
      pendingSyncConflictsScope = null
    }
    if (page !== 'plugins') detailsTarget.value = undefined
    if (page !== 'workspace') workspaceFocusPendingToken.value = 0
  })
  watch(
    () =>
      navigation.modal.value !== null ||
      workspace.pendingPlans.value > 0 ||
      !!transfers.transfer.value ||
      !!transfers.pendingBackup.value ||
      !!transfers.pendingSnapshot.value ||
      deviceSync.state.value.phase === 'busy' ||
      deviceSync.state.value.preview !== null ||
      deviceSync.state.value.conflicts.length > 0 ||
      deviceSync.state.value.invite !== null,
    (value) => {
      activityPaused.value = value
    },
    { immediate: true, flush: 'sync' },
  )
  watch(workspace.scope, () => {
    navigation.resetLibrary()
    editor.resetEditor()
    settingsTarget.value = undefined
    settingsCategory.value = undefined
    pendingSyncConflictsScope = null
    detailsTarget.value = undefined
    workspaceFocusPendingToken.value = 0
    clearNotifications()
    void plugins.initializePlugins(workspace.scope.value).catch(() => {})
  })
  useApplicationLifecycle({
    workspace,
    plugins,
    globalKeydown: study.globalKeydown,
    tick: clock.tick,
    beforeLeave,
    beforeClose: () => studyActivity.close(),
  })
  function openAddSource() {
    if (views.activeSource.value?.openImport) {
      void views.activeSource.value.openImport()
      return true
    }
    return false
  }
  return {
    ...base,
    ...clock,
    ...navigation,
    ...queries,
    ...runner,
    ...views,
    ...editor,
    ...sources,
    ...study,
    ...transfers,
    ...extensions,
    openAddSource,
    beforeLeave,
    pluginReviews,
    automationConsent,
    networkConsent,
    deviceSync,
    syncBlockedReason,
    attention,
    attentionItems,
    activeLibraryName,
    activeLibraryPath,
    activeLibraryId,
    recentLibraries,
    settingsTarget,
    settingsCategory,
    settingsCategoryToken,
    detailsTarget,
    workspaceFocusPendingToken,
    configurePlugin,
    configureSettings,
    showPluginDetails,
    openWorkspacePending,
    openSyncSettings,
    pageTitle: computed(() => {
      if (extensions.activePluginPage.value) {
        return t(extensions.activePluginPage.value.contribution.title)
      }
      if (navigation.tab.value === 'workspace') return t('学习库')
      if (navigation.tab.value === 'data') return t('备份与恢复')
      return queries.pageTitle.value
    }),
  }
}
