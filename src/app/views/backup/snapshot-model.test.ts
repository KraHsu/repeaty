import { describe, expect, it } from 'vitest'
import type { BackupSummary } from '../../../core/checkpoints'
import {
  filterSnapshots,
  formatDelta,
  groupSnapshots,
  nextSelection,
  snapshotKindLabel,
  snapshotTitle,
  sortSnapshots,
} from './snapshot-model'

function snapshot(overrides: Partial<BackupSummary>): BackupSummary {
  return {
    id: 'id',
    createdAt: '2026-12-10T08:00:00.000Z',
    revision: 1,
    reason: '手动快照',
    cards: 0,
    notes: 0,
    sources: 0,
    kind: 'manual',
    label: null,
    note: null,
    pinned: false,
    estimatedPinnedBytes: 0,
    ...overrides,
  }
}

describe('snapshot model', () => {
  it('renames the legacy 自动备份 reason and keeps user labels verbatim', () => {
    expect(snapshotTitle(snapshot({ reason: '自动备份' }))).toEqual({
      text: '定时快照',
      translate: true,
    })
    expect(snapshotTitle(snapshot({ label: '  考前整理完 ' }))).toEqual({
      text: '考前整理完',
      translate: false,
    })
    expect(snapshotKindLabel('safety')).toBe('安全快照')
  })

  it('sorts newest first with revision tie-breaks and filters by kind, pin and text', () => {
    const list = [
      snapshot({
        id: 'a',
        createdAt: '2026-12-01T00:00:00Z',
        kind: 'scheduled',
        reason: '自动备份',
      }),
      snapshot({ id: 'b', createdAt: '2026-12-05T00:00:00Z', revision: 2, kind: 'operation' }),
      snapshot({ id: 'c', createdAt: '2026-12-05T00:00:00Z', revision: 3, kind: 'safety' }),
      snapshot({ id: 'd', createdAt: '2026-12-03T00:00:00Z', pinned: true, note: 'Exam prep' }),
    ]
    expect(sortSnapshots(list).map((item) => item.id)).toEqual(['c', 'b', 'd', 'a'])
    expect(filterSnapshots(list, '', 'operation').map((item) => item.id)).toEqual(['c', 'b'])
    expect(filterSnapshots(list, '', 'pinned').map((item) => item.id)).toEqual(['d'])
    expect(filterSnapshots(list, 'exam', 'all').map((item) => item.id)).toEqual(['d'])
    // Searching matches the current wording of legacy reasons, translated or not.
    expect(filterSnapshots(list, '定时', 'all').map((item) => item.id)).toEqual(['a'])
    expect(
      filterSnapshots(list, 'scheduled', 'all', (key) => (key === '定时快照' ? 'Scheduled' : key)),
    ).toHaveLength(1)
  })

  it('groups by local calendar day into 今天 / 昨天 / 本周 / 更早', () => {
    const now = new Date(2026, 11, 17, 15, 0)
    const at = (days: number, hour = 9) => new Date(2026, 11, 17 - days, hour, 0).toISOString()
    const groups = groupSnapshots(
      sortSnapshots([
        snapshot({ id: 'today', createdAt: at(0, 1) }),
        snapshot({ id: 'yesterday', createdAt: at(1, 23) }),
        snapshot({ id: 'week', createdAt: at(6) }),
        snapshot({ id: 'earlier', createdAt: at(7) }),
      ]),
      now,
    )
    expect(groups.map((group) => [group.label, group.items.map((item) => item.id)])).toEqual([
      ['今天', ['today']],
      ['昨天', ['yesterday']],
      ['本周', ['week']],
      ['更早', ['earlier']],
    ])
  })

  it('selects like Finder: replace, ⌘/Ctrl toggle, and ⇧ range from the anchor', () => {
    const order = ['a', 'b', 'c', 'd']
    expect(nextSelection(order, ['a'], 'a', 'c', {})).toEqual({ selected: ['c'], anchor: 'c' })
    expect(nextSelection(order, ['a'], 'a', 'c', { toggle: true })).toEqual({
      selected: ['a', 'c'],
      anchor: 'c',
    })
    expect(nextSelection(order, ['a', 'c'], 'c', 'a', { toggle: true })).toEqual({
      selected: ['c'],
      anchor: 'a',
    })
    expect(nextSelection(order, ['b'], 'b', 'd', { range: true })).toEqual({
      selected: ['b', 'c', 'd'],
      anchor: 'b',
    })
    expect(nextSelection(order, ['a'], 'c', 'b', { range: true, toggle: true }).selected).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('formats signed deltas with a true minus sign', () => {
    expect(formatDelta(3, 7)).toBe('+4')
    expect(formatDelta(7, 5)).toBe('\u22122')
    expect(formatDelta(2, 2)).toBe('0')
  })
})
