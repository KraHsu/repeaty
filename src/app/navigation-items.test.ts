import { describe, expect, it } from 'vitest'
import { buildNavigationDescriptors } from './navigation-items'

describe('shared navigation item descriptors', () => {
  it('applies consistent visibility rules for history and workspace entries', () => {
    const webEmpty = buildNavigationDescriptors([], {
      hasPractices: false,
      isDesktop: false,
      hasWorkspaceBrowser: false,
    })
    expect(webEmpty.map((item) => item.id)).toEqual([
      'overview',
      'cards',
      'sources',
      'data',
      'plugins',
      'settings',
      'help',
    ])

    const webWithPractices = buildNavigationDescriptors([], {
      hasPractices: true,
      isDesktop: false,
      hasWorkspaceBrowser: true,
    })
    expect(webWithPractices.map((item) => item.id)).toEqual([
      'overview',
      'cards',
      'sources',
      'history',
      'workspace',
      'data',
      'plugins',
      'settings',
      'help',
    ])
  })

  it('inserts plugin pages in management group and pins settings and help', () => {
    const items = buildNavigationDescriptors(
      [
        {
          key: 'stats/main',
          pluginId: 'study-statistics',
          contribution: { id: 'main', title: '学习统计', description: '统计' },
        },
      ],
      { hasPractices: false, isDesktop: true, hasWorkspaceBrowser: true },
    )
    expect(items.map((item) => item.id)).toEqual([
      'overview',
      'cards',
      'sources',
      'history',
      'workspace',
      'data',
      'plugin:study-statistics/main',
      'plugins',
      'settings',
      'help',
    ])
    expect(items.filter((item) => item.pinned).map((item) => item.id)).toEqual(['settings', 'help'])
  })
})
