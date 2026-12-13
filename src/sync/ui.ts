import type { InjectionKey, Ref } from 'vue'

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

export interface SyncUiState {
  available: boolean
  phase: 'idle' | 'busy' | 'error'
  enabled: boolean
  paused: boolean
  deviceId: string
  groupId: string | null
  relayUrl: string
  hasAccessToken: boolean
  invite: string | null
  pending: number
  conflicts: Array<{
    id: string
    store: string
    recordId: string
    label?: string
    fields: string[]
    kind?: 'content' | 'schedule' | 'delete-edit' | 'history' | 'structure'
    resolvable?: boolean
    local: unknown
    remote: unknown
  }>
  preview: { changes: number; events: number } | null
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
    }
  | {
      type: 'configure'
      relayUrl: string
      accessToken?: string
      clearAccessToken?: boolean
    }
  | { type: 'check'; relayUrl?: string; accessToken?: string; clearAccessToken?: boolean }
  | { type: 'join'; invite: string }
  | { type: 'resolve'; id: string; choice: 'local' | 'remote' }

export interface SyncUiController {
  state: Readonly<Ref<SyncUiState>>
  run(action: SyncAction): Promise<void>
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
