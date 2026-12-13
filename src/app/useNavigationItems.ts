import { computed, unref } from 'vue'
import { workspaceDetectionError, workspacePendingCount } from '@repeaty-platform'
import { t } from '../i18n'
import { navigationPreferences, orderedNavigation } from '../navigation-preferences'
import { useApplication } from './context'
import {
  buildNavigationDescriptors,
  navigationIconOptions,
  type NavigationDescriptor,
  type NavigationGroup,
} from './navigation-items'

export { navigationIconOptions, type NavigationGroup }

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
    openHistory,
    pluginPages,
    activePluginPage,
    openPluginPage,
  } = useApplication()

  const pendingWorkspaceCount = computed(() => Number(unref(workspacePendingCount)) || 0)
  const hasWorkspaceDetectionError = computed(() => Boolean(unref(workspaceDetectionError)))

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
          action: () => navigate('workspace'),
          selected: active('workspace'),
          description: pendingWorkspaceCount.value
            ? t('{count} 项文件修改待检查', { count: pendingWorkspaceCount.value })
            : hasWorkspaceDetectionError.value
              ? t('文件检测需要检查，请打开工作目录。')
              : undefined,
        }
      }

      return {
        ...descriptor,
        action: () => navigate(descriptor.id as Parameters<typeof navigate>[0]),
        selected: active(descriptor.id),
      }
    })

    return orderedNavigation(base).filter(
      (item) => item.selected || item.pinned || !navigationPreferences.hidden.includes(item.id),
    )
  })

  const hasCustomOrder = computed(() => navigationPreferences.order.length > 0)

  const groupedItems = computed(() => ({
    learning: items.value.filter((item) => item.group === 'learning'),
    management: items.value.filter((item) => item.group === 'management'),
    utility: items.value.filter((item) => item.group === 'utility'),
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
    itemIcon,
    usesPluginIcon,
  }
}
