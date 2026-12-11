import { computed, unref, type Component } from 'vue'
import {
  BookOpen,
  ChartColumn,
  CircleHelp,
  Database,
  Files,
  FolderOpen,
  Grid2X2,
  History,
  Layers,
  Puzzle,
  Settings,
  Star,
} from '@lucide/vue'
import { WorkspaceBrowser, workspaceDetectionError, workspacePendingCount } from '@repeaty-platform'
import { desktopEdition } from '../edition'
import { t } from '../i18n'
import { navigationPreferences, orderedNavigation } from '../navigation-preferences'
import { useApplication } from './context'

export type NavigationGroup = 'learning' | 'management' | 'utility'

export interface NavigationItem {
  id: string
  label: string
  icon?: Component
  action: () => unknown
  selected: boolean
  group: NavigationGroup
  pluginId?: string
  pageId?: string
  description?: string
}

export const navigationIconOptions: Record<string, Component> = {
  layers: Layers,
  files: Files,
  book: BookOpen,
  folder: FolderOpen,
  history: History,
  database: Database,
  puzzle: Puzzle,
  settings: Settings,
  star: Star,
  chart: ChartColumn,
  grid: Grid2X2,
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
    const base: NavigationItem[] = [
      {
        id: 'overview',
        label: '学习概览',
        icon: Layers,
        action: () => navigate('overview'),
        selected: active('overview'),
        group: 'learning',
      },
      {
        id: 'cards',
        label: '全部卡片',
        icon: Files,
        action: () => navigate('cards'),
        selected: active('cards'),
        group: 'learning',
      },
      {
        id: 'sources',
        label: '学习材料',
        icon: BookOpen,
        action: () => navigate('sources'),
        selected: active('sources'),
        group: 'learning',
      },
    ]

    if (desktopEdition || library.value.practices.length) {
      base.push({
        id: 'history',
        label: '练习历史',
        icon: History,
        action: openHistory,
        selected: active('history'),
        group: 'learning',
      })
    }

    if (WorkspaceBrowser) {
      base.push({
        id: 'workspace',
        label: '工作目录',
        icon: FolderOpen,
        action: () => navigate('workspace'),
        selected: active('workspace'),
        group: 'management',
        description: pendingWorkspaceCount.value
          ? t('{count} 项文件修改待检查', { count: pendingWorkspaceCount.value })
          : hasWorkspaceDetectionError.value
            ? t('文件检测需要检查，请打开工作目录。')
            : undefined,
      })
    }

    base.push({
      id: 'data',
      label: '数据与备份',
      icon: Database,
      action: () => navigate('data'),
      selected: active('data'),
      group: 'management',
    })

    for (const entry of pluginPages.value) {
      base.push({
        id: `plugin:${entry.pluginId}/${entry.contribution.id}`,
        label: entry.contribution.title,
        icon: entry.contribution.icon,
        action: () => openPluginPage(entry.pluginId, entry.contribution.id),
        selected: active('plugin-page') && activePluginPage.value?.key === entry.key,
        group: 'management',
        pluginId: entry.pluginId,
        pageId: entry.contribution.id,
        description: entry.contribution.description,
      })
    }

    base.push(
      {
        id: 'plugins',
        label: '插件',
        icon: Puzzle,
        action: () => navigate('plugins'),
        selected: active('plugins'),
        group: 'utility',
      },
      {
        id: 'settings',
        label: '设置',
        icon: Settings,
        action: () => navigate('settings'),
        selected: active('settings'),
        group: 'utility',
      },
      {
        id: 'help',
        label: '帮助',
        icon: CircleHelp,
        action: () => {
          modal.value = 'shortcuts'
        },
        selected: false,
        group: 'utility',
      },
    )

    return orderedNavigation(base).filter(
      (item) =>
        item.selected ||
        item.id === 'settings' ||
        item.id === 'help' ||
        !navigationPreferences.hidden.includes(item.id),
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
