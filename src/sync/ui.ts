import type { InjectionKey, Ref } from 'vue'
import type { InlineMedia } from '../core/inline-media'

export interface SyncDiagnostics {
  protocol: number
  mode: 'public-relay'
  enabled: boolean
  paused: boolean
  relayConfigured: boolean
  hasAccessToken: boolean
  issues: string[]
  rawJson: string
}

export type SyncStage =
  | 'idle'
  | 'uploading'
  | 'uploading-attachments'
  | 'downloading'
  | 'downloading-attachments'
  | 'planning'
  | 'applying'

export interface SyncProgress {
  done: number
  total: number
}

export interface SyncPreviewSummary {
  total: number
  cards: number
  notes: number
  reviews: number
  sources: number
  decks: number
  plugins: number
  other: number
}

export interface SyncDeviceInfo {
  id: string
  current: boolean
}

export interface SyncAffectedRecord {
  store: string
  recordId: string
  reason: string
}

export interface SyncConflictCardPreview {
  kind: 'card' | 'note'
  front: string
  back: string
  format: 'plain' | 'markdown'
  type: 'basic' | 'reversed' | 'cloze' | 'plugin'
  variant?: string
  deckName?: string
  tags?: string[]
  frontMedia?: string[]
  backMedia?: string[]
  inlineMedia?: InlineMedia
}

export interface SyncConflictSourcePreview {
  kind: 'source'
  title: string
  content: string
  format: 'plain' | 'markdown'
}

export type SyncConflictRecordPreview = SyncConflictCardPreview | SyncConflictSourcePreview

export interface SyncConflictItem {
  id: string
  store: string
  recordId: string
  label?: string
  fields: string[]
  kind?: 'content' | 'schedule' | 'delete-edit' | 'history' | 'structure'
  resolvable?: boolean
  base?: unknown
  local: unknown
  remote: unknown
  choice?: 'local' | 'remote' | null
  format?: 'plain' | 'markdown'
  contextPreview?: SyncConflictRecordPreview
  localPreview?: SyncConflictRecordPreview
  remotePreview?: SyncConflictRecordPreview
  remoteDeviceId?: string
  localUpdatedAt?: string
  remoteUpdatedAt?: string
  affectedRecords?: SyncAffectedRecord[]
}

export interface SyncUiState {
  available: boolean
  phase: 'idle' | 'busy' | 'error'
  stage?: SyncStage
  progress?: SyncProgress | null
  enabled: boolean
  paused: boolean
  deviceId: string
  groupId: string | null
  relayUrl: string
  hasAccessToken: boolean
  invite: string | null
  pending: number
  outgoingCount?: number
  lastSyncedAt?: string | null
  devices?: SyncDeviceInfo[]
  conflicts: SyncConflictItem[]
  unresolvedConflictCount?: number
  preview: { changes: number; events: number } | null
  previewSummary?: SyncPreviewSummary | null
  autoApply?: boolean
  autoApplyPending?: boolean
  diagnostics?: SyncDiagnostics | null
  message: string | null
  error: string | null
  blockedReason: string | null
}

export type SyncAction =
  | {
      type:
        | 'refresh'
        | 'start'
        | 'pause'
        | 'resume'
        | 'invite'
        | 'clearInvite'
        | 'exchange'
        | 'preview'
        | 'apply'
        | 'resetChoices'
        | 'cancel'
        | 'diagnostics'
        | 'leave'
        | 'flushAutoApply'
    }
  | {
      type: 'configure'
      relayUrl: string
      accessToken?: string
      clearAccessToken?: boolean
    }
  | { type: 'check'; relayUrl?: string; accessToken?: string; clearAccessToken?: boolean }
  | { type: 'join'; invite: string; clearPristineStarter?: boolean }
  | { type: 'resolve'; id: string; choice: 'local' | 'remote' }
  | { type: 'setAutoApply'; enabled: boolean }

export interface SyncUiController {
  state: Readonly<Ref<SyncUiState>>
  run(action: SyncAction): Promise<void>
  setAutoApply?(enabled: boolean): void
  flushAutoApplyIfReady?(): Promise<boolean>
}

export const syncUiKey: InjectionKey<SyncUiController> = Symbol('sync-ui')

const MAX_RELAY_URL_LEN = 2048

/** Input feedback only. The native transport must independently enforce its URL policy. */
export function isValidRelayUrl(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > MAX_RELAY_URL_LEN) return false
  if (!/^https?:\/\//i.test(trimmed)) return false
  if (trimmed.includes('?') || trimmed.includes('#') || /[\u0000-\u001f\u007f\s]/.test(trimmed))
    return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false
  const authority = trimmed.slice(trimmed.indexOf('://') + 3).split('/')[0] ?? ''
  if (!authority || authority.includes('@')) return false
  const host = parsed.hostname.toLowerCase()
  if (!host) return false
  if (parsed.protocol === 'https:') return true
  if (parsed.protocol === 'http:') {
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
  }
  return false
}
