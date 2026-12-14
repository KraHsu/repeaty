import { locale, t } from '../i18n'

/** Format an ISO timestamp as a human-friendly relative time ("刚刚", "12 分钟前", "昨天"). */
export function formatRelativeTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ''
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return ''
  const diffSeconds = Math.round((timestamp - now.getTime()) / 1000)
  const absSeconds = Math.abs(diffSeconds)
  if (absSeconds < 45) return t('刚刚')
  try {
    const rtf = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' })
    const absMinutes = Math.round(absSeconds / 60)
    if (absMinutes < 60) return rtf.format(Math.round(diffSeconds / 60), 'minute')
    const absHours = Math.round(absMinutes / 60)
    if (absHours < 24) return rtf.format(Math.round(diffSeconds / 3600), 'hour')
    const absDays = Math.round(absHours / 24)
    if (absDays < 30) return rtf.format(Math.round(diffSeconds / 86400), 'day')
    const absMonths = Math.round(absDays / 30)
    if (absMonths < 12) return rtf.format(Math.round(diffSeconds / (86400 * 30)), 'month')
    return rtf.format(Math.round(diffSeconds / (86400 * 365)), 'year')
  } catch {
    return new Date(timestamp).toLocaleString(locale.value)
  }
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** Format an ISO timestamp concisely for macOS lists ("今天 14:02", "昨天 22:10", "12月1日 09:30"). */
export function formatSmartDateTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ''
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  const time = new Intl.DateTimeFormat(locale.value, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
  if (sameLocalDay(date, now)) return `${t('今天')} ${time}`
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (sameLocalDay(date, yesterday)) return `${t('昨天')} ${time}`
  const options: Intl.DateTimeFormatOptions =
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
      : {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }
  return new Intl.DateTimeFormat(locale.value, options).format(date)
}

/** Format a full local timestamp for tooltips / inspector details. */
export function formatFullDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return ''
  return new Date(timestamp).toLocaleString(locale.value)
}

/** Format a byte count into a compact tabular-friendly human label (B / KB / MB / GB). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  const formatted = new Intl.NumberFormat(locale.value, {
    maximumFractionDigits: value >= 100 ? 0 : 1,
  }).format(value)
  return `${formatted} ${units[index]}`
}

/** Shorten /Users/<name>/... or /home/<name>/... to ~/... for calmer macOS path display. */
export function abbreviateHomePath(path: string | null | undefined): string {
  if (!path) return ''
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')
}
