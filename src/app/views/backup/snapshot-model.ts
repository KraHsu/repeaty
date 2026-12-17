import type { BackupSummary, CheckpointKind } from '../../../core/checkpoints'

export type SnapshotFilter = 'all' | 'pinned' | 'manual' | 'scheduled' | 'operation'
export type SnapshotGroupKey = 'today' | 'yesterday' | 'week' | 'earlier'

export const snapshotFilters: { value: SnapshotFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'pinned', label: '已固定' },
  { value: 'manual', label: '手动' },
  { value: 'scheduled', label: '定时' },
  { value: 'operation', label: '操作前' },
]

const groupLabels: Record<SnapshotGroupKey, string> = {
  today: '今天',
  yesterday: '昨天',
  week: '本周',
  earlier: '更早',
}

const kindLabels: Record<CheckpointKind, string> = {
  manual: '手动快照',
  scheduled: '定时快照',
  operation: '操作前快照',
  safety: '安全快照',
}

/** Legacy reasons that collide with 完整备份 wording are shown with the snapshot vocabulary. */
export function snapshotReason(reason: string): string {
  return reason === '自动备份' ? '定时快照' : reason
}

/** Message key for the row title; user labels are returned verbatim and must not be translated. */
export function snapshotTitle(snapshot: Pick<BackupSummary, 'label' | 'reason'>): {
  text: string
  translate: boolean
} {
  const label = snapshot.label?.trim()
  return label
    ? { text: label, translate: false }
    : { text: snapshotReason(snapshot.reason), translate: true }
}

export function snapshotKindLabel(kind: CheckpointKind): string {
  return kindLabels[kind] ?? kindLabels.operation
}

export function matchesSnapshotFilter(snapshot: BackupSummary, filter: SnapshotFilter): boolean {
  if (filter === 'pinned') return snapshot.pinned
  if (filter === 'manual') return snapshot.kind === 'manual'
  if (filter === 'scheduled') return snapshot.kind === 'scheduled'
  if (filter === 'operation') return snapshot.kind === 'operation' || snapshot.kind === 'safety'
  return true
}

/** Newest first; revisions break ties so equal timestamps keep a stable order. */
export function sortSnapshots(list: readonly BackupSummary[]): BackupSummary[] {
  return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.revision - a.revision)
}

export function filterSnapshots(
  list: readonly BackupSummary[],
  query: string,
  filter: SnapshotFilter,
  translate: (key: string) => string = (key) => key,
): BackupSummary[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return sortSnapshots(list).filter((snapshot) => {
    if (!matchesSnapshotFilter(snapshot, filter)) return false
    if (!words.length) return true
    const reason = snapshotReason(snapshot.reason)
    const haystack = [snapshot.label ?? '', snapshot.note ?? '', reason, translate(reason)]
      .join(' ')
      .toLocaleLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export function snapshotGroupKey(createdAt: string, now = new Date()): SnapshotGroupKey {
  const time = Date.parse(createdAt)
  if (!Number.isFinite(time)) return 'earlier'
  const today = startOfDay(now)
  if (time >= today) return 'today'
  const day = 86_400_000
  if (time >= today - day) return 'yesterday'
  if (time >= today - 6 * day) return 'week'
  return 'earlier'
}

export function groupSnapshots(
  sorted: readonly BackupSummary[],
  now = new Date(),
): { key: SnapshotGroupKey; label: string; items: BackupSummary[] }[] {
  const groups = new Map<SnapshotGroupKey, BackupSummary[]>()
  for (const snapshot of sorted) {
    const key = snapshotGroupKey(snapshot.createdAt, now)
    const items = groups.get(key) ?? []
    items.push(snapshot)
    groups.set(key, items)
  }
  return (['today', 'yesterday', 'week', 'earlier'] as const)
    .filter((key) => groups.has(key))
    .map((key) => ({ key, label: groupLabels[key], items: groups.get(key)! }))
}

/** Finder-style selection: plain click replaces, ⌘/Ctrl toggles, ⇧ extends from the anchor. */
export function nextSelection(
  order: readonly string[],
  current: readonly string[],
  anchor: string | undefined,
  target: string,
  modifiers: { toggle?: boolean; range?: boolean },
): { selected: string[]; anchor: string } {
  if (modifiers.range && anchor && order.includes(anchor)) {
    const from = order.indexOf(anchor)
    const to = order.indexOf(target)
    const [start, end] = from < to ? [from, to] : [to, from]
    const range = order.slice(start, end + 1)
    const base = modifiers.toggle ? current.filter((id) => !range.includes(id)) : []
    return { selected: [...base, ...range], anchor }
  }
  if (modifiers.toggle) {
    return current.includes(target)
      ? { selected: current.filter((id) => id !== target), anchor: target }
      : { selected: [...current, target], anchor: target }
  }
  return { selected: [target], anchor: target }
}

/** Signed delta label in tabular form: +4, −2 or 0. */
export function formatDelta(before: number, after: number): string {
  const delta = after - before
  if (delta > 0) return `+${delta}`
  if (delta < 0) return `\u2212${Math.abs(delta)}`
  return '0'
}
