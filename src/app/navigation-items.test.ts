import { describe, expect, it } from 'vitest'
import { buildNavigationDescriptors } from './navigation-items'

describe('shared navigation item descriptors', () => {
  it('organizes entries into learning, library, and system sections with consistent visibility', () => {
    const webEmpty = buildNavigationDescriptors([], {
      hasPractices: false,
      isDesktop: false,
      hasWorkspaceBrowser: false,
    })
    expect(webEmpty.map((item) => [item.id, item.group, item.label])).toEqual([
      ['overview', 'learning', '学习概览'],
      ['cards', 'learning', '全部卡片'],
      ['sources', 'learning', '学习材料'],
      ['data', 'system', '备份与恢复'],
      ['plugins', 'system', '插件'],
      ['settings', 'system', '设置'],
      ['help', 'system', '快捷键'],
    ])

    const webWithPractices = buildNavigationDescriptors([], {
      hasPractices: true,
      isDesktop: false,
      hasWorkspaceBrowser: true,
    })
    expect(webWithPractices.map((item) => [item.id, item.group, item.label])).toEqual([
      ['overview', 'learning', '学习概览'],
      ['cards', 'learning', '全部卡片'],
      ['sources', 'learning', '学习材料'],
      ['history', 'learning', '练习历史'],
      ['workspace', 'library', '学习库'],
      ['data', 'system', '备份与恢复'],
      ['plugins', 'system', '插件'],
      ['settings', 'system', '设置'],
      ['help', 'system', '快捷键'],
    ])
  })

  it('places learning and library plugin pages in their matching sections and pins settings and help', () => {
    const items = buildNavigationDescriptors(
      [
        {
          key: 'stats/main',
          pluginId: 'study-statistics',
          contribution: { id: 'main', title: '学习统计', description: '统计' },
        },
        {
          key: 'sync-tools/inspect',
          pluginId: 'workspace-tools',
          contribution: { id: 'inspect', title: '目录工具' },
        },
      ],
      { hasPractices: false, isDesktop: true, hasWorkspaceBrowser: true },
    )
    expect(items.map((item) => [item.id, item.group])).toEqual([
      ['overview', 'learning'],
      ['cards', 'learning'],
      ['sources', 'learning'],
      ['history', 'learning'],
      ['plugin:study-statistics/main', 'learning'],
      ['workspace', 'library'],
      ['plugin:workspace-tools/inspect', 'library'],
      ['data', 'system'],
      ['plugins', 'system'],
      ['settings', 'system'],
      ['help', 'system'],
    ])
    expect(items.filter((item) => item.pinned).map((item) => item.id)).toEqual(['settings', 'help'])
  })
})
