import { t } from '../../i18n'
import type { Source, SourceExcerpt, SourceTarget } from '../../core/source-data'
import type { SourceQueueView } from '../../core/source-queue'
import type { MenuAction } from '../../input/menus'

export const SOURCE_PAGE_SIZE = 20

export const QUEUE_VIEWS: readonly SourceQueueView[] = ['ready', 'deferred', 'archived', 'all']

export const QUEUE_LABELS = {
  ready: '待阅读',
  deferred: '稍后阅读',
  archived: '已归档',
  all: '全部材料',
} as const

export const PRIORITY_LABELS = {
  high: '高',
  normal: '普通',
  low: '低',
} as const

export const PRIORITY_BADGES = {
  high: '高优先级',
  normal: '普通优先级',
  low: '低优先级',
} as const

export const KIND_LABELS = {
  all: '全部类型',
  original: '原文',
  excerpt: '摘录',
} as const

export type SourceSelection = SourceTarget & { title: string }

export function formatReadingDate(date: string, currentLocale: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const value = new Date(0)
  value.setFullYear(year!, month! - 1, day!)
  value.setHours(12, 0, 0, 0)
  return value.toLocaleDateString(currentLocale)
}

export function sourceProgressPercent(entry: Source): number {
  const fraction = entry.reading?.fraction
  if (typeof fraction === 'number' && Number.isFinite(fraction) && fraction > 0) {
    return Math.max(0, Math.min(100, Math.round(fraction * 100)))
  }
  const offset = entry.reading?.offset ?? 0
  if (offset > 0 && entry.characters > 0) {
    return Math.max(0, Math.min(100, Math.round((offset / entry.characters) * 100)))
  }
  return 0
}

export function buildReaderActions(options: {
  busy: boolean
  excerpt?: SourceExcerpt
  source?: Source
  hasDecks: boolean
  canShare?: boolean
  hasWorkbench: boolean
  onExcerpt: () => void
  onCreate: (excerpt: SourceExcerpt, format: 'plain' | 'markdown', type?: 'cloze') => void
  onShare: (excerpt: SourceExcerpt) => void
  onAnnotation: () => void
}): MenuAction[] {
  const { busy, excerpt, source, hasDecks, canShare, hasWorkbench } = options
  return [
    {
      id: 'material.excerpt',
      title: t('保存为摘录'),
      disabled: busy || !excerpt,
      run: options.onExcerpt,
    },
    {
      id: 'material.card',
      title: t('用摘录制卡'),
      disabled: busy || !excerpt || !hasDecks,
      run: () => {
        if (excerpt && source) options.onCreate(excerpt, source.format)
      },
    },
    ...(canShare
      ? [
          {
            id: 'material.share',
            title: t('发送给 AI 助手制卡'),
            disabled: busy || !excerpt || !hasDecks,
            run: () => {
              if (excerpt) options.onShare(excerpt)
            },
          },
        ]
      : []),
    ...(hasWorkbench
      ? [
          {
            id: 'material.cloze',
            title: t('制作挖空卡'),
            disabled: busy || !excerpt || !hasDecks,
            run: () => {
              if (excerpt && source) options.onCreate(excerpt, source.format, 'cloze')
            },
          },
          {
            id: 'material.annotation',
            title: t('添加批注'),
            disabled: busy || !excerpt,
            run: options.onAnnotation,
          },
        ]
      : []),
  ]
}
