import type { Component } from 'vue'
import {
  BookOpen,
  ChartColumn,
  Database,
  Files,
  FolderOpen,
  Grid2X2,
  History,
  Keyboard,
  Layers,
  Library,
  Puzzle,
  Settings,
  Star,
} from '@lucide/vue'
import { WorkspaceBrowser } from '@repeaty-platform'
import { desktopEdition } from '../edition'

export type NavigationGroup = 'learning' | 'library' | 'system'

export const NAVIGATION_GROUPS: readonly NavigationGroup[] = ['learning', 'library', 'system']

export interface NavigationDescriptor {
  id: string
  label: string
  icon?: Component
  group: NavigationGroup
  pinned?: boolean
  pluginId?: string
  pageId?: string
  description?: string
}

export interface NavigationPluginPageEntry {
  key: string
  pluginId: string
  contribution: {
    id: string
    title: string
    description?: string
    icon?: Component
    section?: 'learning' | 'library'
  }
}

export interface NavigationVisibilityContext {
  hasPractices: boolean
  isDesktop?: boolean
  hasWorkspaceBrowser?: boolean
}

interface CoreNavigationEntry extends NavigationDescriptor {
  visible?: (context: Required<NavigationVisibilityContext>) => boolean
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

const LEARNING_NAVIGATION_ITEMS: readonly CoreNavigationEntry[] = [
  { id: 'overview', label: '学习概览', icon: Layers, group: 'learning' },
  { id: 'cards', label: '全部卡片', icon: Files, group: 'learning' },
  { id: 'sources', label: '学习材料', icon: BookOpen, group: 'learning' },
  {
    id: 'history',
    label: '练习历史',
    icon: History,
    group: 'learning',
    visible: (ctx) => ctx.isDesktop || ctx.hasPractices,
  },
]

const LIBRARY_NAVIGATION_ITEMS: readonly CoreNavigationEntry[] = [
  {
    id: 'workspace',
    label: '学习库',
    // The sidebar's library switcher already represents the folder; avoid two folder icons.
    icon: Library,
    group: 'library',
    visible: (ctx) => ctx.hasWorkspaceBrowser,
  },
]

const SYSTEM_NAVIGATION_ITEMS: readonly CoreNavigationEntry[] = [
  { id: 'data', label: '备份与恢复', icon: Database, group: 'system' },
  { id: 'plugins', label: '插件', icon: Puzzle, group: 'system' },
  { id: 'settings', label: '设置', icon: Settings, group: 'system', pinned: true },
  { id: 'help', label: '快捷键', icon: Keyboard, group: 'system', pinned: true },
]

const LIBRARY_PLUGIN_PATTERN = /(?:^|[-_/])(workspace|library|sync|backup|storage)(?:$|[-_/])/i

/** Untranslated label of a built-in page, shared by the sidebar and the window toolbar title. */
export function coreNavigationLabel(id: string): string | undefined {
  return [
    ...LEARNING_NAVIGATION_ITEMS,
    ...LIBRARY_NAVIGATION_ITEMS,
    ...SYSTEM_NAVIGATION_ITEMS,
  ].find((entry) => entry.id === id)?.label
}

function pluginPageGroup(entry: NavigationPluginPageEntry): 'learning' | 'library' {
  if (entry.contribution.section === 'library') return 'library'
  if (entry.contribution.section === 'learning') return 'learning'
  return LIBRARY_PLUGIN_PATTERN.test(`${entry.pluginId}/${entry.contribution.id}`)
    ? 'library'
    : 'learning'
}

function toPluginDescriptor(
  entry: NavigationPluginPageEntry,
  group: 'learning' | 'library',
): NavigationDescriptor {
  return {
    id: `plugin:${entry.pluginId}/${entry.contribution.id}`,
    label: entry.contribution.title,
    icon: entry.contribution.icon,
    group,
    pluginId: entry.pluginId,
    pageId: entry.contribution.id,
    description: entry.contribution.description,
  }
}

/** Builds the canonical navigation descriptor list shared by the sidebar and NavigationSettings. */
export function buildNavigationDescriptors(
  pluginPages: readonly NavigationPluginPageEntry[],
  visibility: NavigationVisibilityContext,
): NavigationDescriptor[] {
  const ctx: Required<NavigationVisibilityContext> = {
    hasPractices: visibility.hasPractices,
    isDesktop: visibility.isDesktop ?? desktopEdition,
    hasWorkspaceBrowser: visibility.hasWorkspaceBrowser ?? Boolean(WorkspaceBrowser),
  }

  const learningPlugins: NavigationDescriptor[] = []
  const libraryPlugins: NavigationDescriptor[] = []
  for (const entry of pluginPages) {
    const group = pluginPageGroup(entry)
    const descriptor = toPluginDescriptor(entry, group)
    if (group === 'library') libraryPlugins.push(descriptor)
    else learningPlugins.push(descriptor)
  }

  const descriptors: NavigationDescriptor[] = []
  const appendVisible = (entries: readonly CoreNavigationEntry[]) => {
    for (const entry of entries) {
      if (entry.visible && !entry.visible(ctx)) continue
      const { visible: _visible, ...descriptor } = entry
      descriptors.push(descriptor)
    }
  }

  appendVisible(LEARNING_NAVIGATION_ITEMS)
  descriptors.push(...learningPlugins)
  appendVisible(LIBRARY_NAVIGATION_ITEMS)
  descriptors.push(...libraryPlugins)
  appendVisible(SYSTEM_NAVIGATION_ITEMS)

  return descriptors
}
