import type { Component } from 'vue'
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
import { WorkspaceBrowser } from '@repeaty-platform'
import { desktopEdition } from '../edition'

export type NavigationGroup = 'learning' | 'management' | 'utility'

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

const PRIMARY_NAVIGATION_ITEMS: readonly CoreNavigationEntry[] = [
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
  {
    id: 'workspace',
    label: '工作目录',
    icon: FolderOpen,
    group: 'management',
    visible: (ctx) => ctx.hasWorkspaceBrowser,
  },
  { id: 'data', label: '数据与备份', icon: Database, group: 'management' },
]

const UTILITY_NAVIGATION_ITEMS: readonly CoreNavigationEntry[] = [
  { id: 'plugins', label: '插件', icon: Puzzle, group: 'utility' },
  { id: 'settings', label: '设置', icon: Settings, group: 'utility', pinned: true },
  { id: 'help', label: '帮助', icon: CircleHelp, group: 'utility', pinned: true },
]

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

  const descriptors: NavigationDescriptor[] = []

  for (const entry of PRIMARY_NAVIGATION_ITEMS) {
    if (entry.visible && !entry.visible(ctx)) continue
    const { visible: _visible, ...descriptor } = entry
    descriptors.push(descriptor)
  }

  for (const entry of pluginPages) {
    descriptors.push({
      id: `plugin:${entry.pluginId}/${entry.contribution.id}`,
      label: entry.contribution.title,
      icon: entry.contribution.icon,
      group: 'management',
      pluginId: entry.pluginId,
      pageId: entry.contribution.id,
      description: entry.contribution.description,
    })
  }

  for (const entry of UTILITY_NAVIGATION_ITEMS) {
    if (entry.visible && !entry.visible(ctx)) continue
    const { visible: _visible, ...descriptor } = entry
    descriptors.push(descriptor)
  }

  return descriptors
}
