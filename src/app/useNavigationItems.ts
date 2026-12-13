import { computed, unref } from 'vue'
import { workspaceDetectionError, workspacePendingCount } from '@repeaty-platform'
import { t } from '../i18n'
import { navigationPreferences, orderedGroupedNavigation } from '../navigation-preferences'
import { useApplication } from './context'
import {
  buildNavigationDescriptors,
  NAVIGATION_GROUPS,
  navigationIconOptions,
  type NavigationDescriptor,
  type NavigationGroup,
} from './navigation-items'

export { navigationIconOptions, NAVIGATION_GROUPS, type NavigationGroup }

export interface NavigationItem extends NavigationDescriptor {
  action: () => unknown
  selected: boolean
}

export function useNavigationItems() {
  const {
    library,
    tab,
    review,
    mixed,
    modal,
    navigate,
    openWorkspacePending,
    openHistory,
    pluginPages,
    activePluginPage,
    openPluginPage,
    attention,
    deviceSync,
  } = useApplication()

  const pendingWorkspaceCount = computed(() => Number(unref(workspacePendingCount)) || 0)
  const hasWorkspaceDetectionError = computed(() => Boolean(unref(workspaceDetectionError)))

  const syncHasConflicts = computed(() => {
    if (attention?.value) return attention.value.syncHasConflicts
    const state = deviceSync?.state.value
    if (!state?.available) return false
    return (
      (state.unresolvedConflictCount ?? 0) > 0 ||
      state.conflicts.some((c) => c.resolvable === false || c.kind === 'structure' || !c.choice)
    )
  })
  const syncUnresolvedConflictCount = computed(() => {
    if (attention?.value) return attention.value.syncUnresolvedConflictCount
    const state = deviceSync?.state.value
    if (!state?.available) return 0
    if (typeof state.unresolvedConflictCount === 'number') return state.unresolvedConflictCount
    return state.conflicts.filter(
      (c) => c.resolvable === false || c.kind === 'structure' || !c.choice,
    ).length
  })
  const syncHasError = computed(() => {
    if (attention?.value) return attention.value.syncHasError
    const state = deviceSync?.state.value
    return Boolean(state?.available && (state.phase === 'error' || state.error))
  })
  const syncPendingCount = computed(() => {
    if (attention?.value) return attention.value.syncPendingCount
    const state = deviceSync?.state.value
    return state?.available && !syncHasConflicts.value ? state.pending : 0
  })
  const syncHasAlert = computed(() => syncHasConflicts.value || syncHasError.value)
  const syncBadgeText = computed(() => {
    if (syncHasAlert.value) return '!'
    if (syncPendingCount.value > 0) {
      return syncPendingCount.value > 99 ? '99+' : String(syncPendingCount.value)
    }
    return ''
  })
  const hasAutoBackupError = computed(() => Boolean(attention?.value?.hasAutoBackupError))

  function active(page: string) {
    return page === 'overview'
      ? tab.value === page || !!review.value || !!mixed.value
      : tab.value === page && !review.value && !mixed.value
  }

  const items = computed<NavigationItem[]>(() => {
    const pluginEntries = new Map(
      pluginPages.value.map((entry) => [
        `plugin:${entry.pluginId}/${entry.contribution.id}`,
        entry,
      ]),
    )

    const descriptors = buildNavigationDescriptors(pluginPages.value, {
      hasPractices: library.value.practices.length > 0,
    })

    const base: NavigationItem[] = descriptors.map((descriptor) => {
      if (descriptor.pluginId && descriptor.pageId) {
        const entry = pluginEntries.get(descriptor.id)
        return {
          ...descriptor,
          action: () => openPluginPage(descriptor.pluginId!, descriptor.pageId!),
          selected: active('plugin-page') && activePluginPage.value?.key === entry?.key,
        }
      }

      if (descriptor.id === 'history') {
        return {
          ...descriptor,
          action: openHistory,
          selected: active('history'),
        }
      }

      if (descriptor.id === 'help') {
        return {
          ...descriptor,
          action: () => {
            modal.value = 'shortcuts'
          },
          selected: false,
        }
      }

      if (descriptor.id === 'workspace') {
        return {
          ...descriptor,
          action: () =>
            pendingWorkspaceCount.value > 0 || hasWorkspaceDetectionError.value
              ? (openWorkspacePending?.() ?? navigate('workspace'))
              : navigate('workspace'),
          selected: active('workspace'),
          description: pendingWorkspaceCount.value
            ? t('{count} 项文件修改·待检查', { count: pendingWorkspaceCount.value })
            : hasWorkspaceDetectionError.value
              ? t('文件检测需要检查，请打开工作目录。')
              : undefined,
        }
      }

      if (descriptor.id === 'settings') {
        return {
          ...descriptor,
          action: () => navigate('settings'),
          selected: active('settings'),
          description: syncHasConflicts.value
            ? syncUnresolvedConflictCount.value > 0
              ? t('{count} 处同步冲突需要选择', { count: syncUnresolvedConflictCount.value })
              : t('同步冲突需要选择')
            : syncHasError.value
              ? t('同步出现异常，请打开设置检查。')
              : syncPendingCount.value > 0
                ? t('{count} 项同步更新·待合入', { count: syncPendingCount.value })
                : undefined,
        }
      }

      if (descriptor.id === 'data') {
        return {
          ...descriptor,
          action: () => navigate('data'),
          selected: active('data'),
          description: hasAutoBackupError.value ? t('自动备份失败') : undefined,
        }
      }

      return {
        ...descriptor,
        action: () => navigate(descriptor.id as Parameters<typeof navigate>[0]),
        selected: active(descriptor.id),
      }
    })

    return orderedGroupedNavigation(base, NAVIGATION_GROUPS).filter(
      (item) => item.selected || item.pinned || !navigationPreferences.hidden.includes(item.id),
    )
  })

  const hasCustomOrder = computed(() => navigationPreferences.order.length > 0)

  const groupedItems = computed(() => ({
    learning: items.value.filter((item) => item.group === 'learning'),
    library: items.value.filter((item) => item.group === 'library'),
    system: items.value.filter((item) => item.group === 'system'),
  }))

  function itemIcon(item: NavigationItem) {
    return navigationIconOptions[navigationPreferences.icons[item.id] ?? ''] ?? item.icon
  }

  function usesPluginIcon(item: NavigationItem) {
    return Boolean(
      item.pluginId && !navigationIconOptions[navigationPreferences.icons[item.id] ?? ''],
    )
  }

  return {
    items,
    groupedItems,
    hasCustomOrder,
    pendingWorkspaceCount,
    hasWorkspaceDetectionError,
    syncPendingCount,
    syncUnresolvedConflictCount,
    syncHasConflicts,
    syncHasError,
    syncHasAlert,
    syncBadgeText,
    hasAutoBackupError,
    itemIcon,
    usesPluginIcon,
  }
}
