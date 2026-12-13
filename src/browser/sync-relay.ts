/**
 * Browser fetch client for the Repeaty Open Relay HTTP API v1 (protocol 2).
 * Mirrors `src-tauri/src/device_sync/relay.rs`.
 */
import { CHUNK_SIZE, PROTOCOL_VERSION, deriveAuthToken } from './sync-crypto'

const MAX_RELAY_URL_LEN = 2048
const MAX_TOKEN_LEN = 512
const REQUEST_TIMEOUT_MS = 30_000
const MAX_SMALL_RESPONSE = 1024 * 1024
const MAX_BATCH_RESPONSE = 16 * 1024 * 1024

export interface RelayGroupConfig {
  groupId: string
  relayUrl: string
  groupKey: Uint8Array
  accessToken: string
}

export interface EncryptedEventEnvelope {
  deviceId: string
  sequence: number
  nonce: string
  ciphertext: string
}

export interface HealthResponse {
  protocol: number
  status: string
}

export interface GroupStatusResponse {
  protocol: number
  groupId: string
  receivedClock: Record<string, number>
}

export interface PushEventsResponse {
  receivedClock: Record<string, number>
}

export interface PullEventsResponse {
  events: EncryptedEventEnvelope[]
}

export interface RelayObjectEntry {
  objectKey: string
  metaNonce: string
  metaCiphertext: string
  complete: boolean
}

export interface RelayObjectListResponse {
  chunkSize: number
  objects: RelayObjectEntry[]
  nextCursor?: string
}

export interface InitObjectRequest {
  metaNonce: string
  metaCiphertext: string
  chunkSize: number
}

export interface RelayObjectProgressResponse {
  complete: boolean
  received: number[]
  chunkSize: number
}

export interface EncryptedChunkPayload {
  offset: number
  nonce: string
  ciphertext: string
}

export interface RelayObjectFinishResponse {
  complete: boolean
}

export function validateRelayUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_RELAY_URL_LEN) {
    throw new Error('sync-invalid-relay-url')
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('sync-invalid-relay-url')
  }
  if (trimmed.includes('?') || trimmed.includes('#') || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error('sync-invalid-relay-url')
  }
  const authority = trimmed.slice(trimmed.indexOf('://') + 3).split('/')[0] ?? ''
  if (!authority || authority.includes('@')) {
    throw new Error('sync-invalid-relay-url')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('sync-invalid-relay-url')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('sync-invalid-relay-url')
  }
  const host = parsed.hostname.toLowerCase()
  if (!host) {
    throw new Error('sync-invalid-relay-url')
  }
  const loopback =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error('sync-invalid-relay-url')
  }
  return parsed.toString().replace(/\/+$/, '')
}

export function validateAccessToken(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length > MAX_TOKEN_LEN) throw new Error('sync-invalid-token')
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x21 || code >= 0x7f) throw new Error('sync-invalid-token')
  }
  return trimmed
}

function mapStatus(status: number): Error {
  if (status === 401 || status === 403) return new Error('sync-authentication-failed')
  if (status === 409) return new Error('sync-equivocation')
  if (status === 413) return new Error('sync-message-limit')
  if (status === 429) return new Error('sync-rate-limited')
  if (status === 400 || status === 422) return new Error('sync-invalid-message')
  return new Error('sync-relay-unavailable')
}

export class BrowserRelayClient {
  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  async health(
    relayUrl: string,
    accessToken: string,
    signal?: AbortSignal,
  ): Promise<HealthResponse> {
    const base = validateRelayUrl(relayUrl)
    const headers: Record<string, string> = {
      'X-Repeaty-Protocol': String(PROTOCOL_VERSION),
    }
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`
    const body = await this.sendJson<HealthResponse>(
      `${base}/v1/health`,
      { method: 'GET', headers },
      MAX_SMALL_RESPONSE,
      signal,
    )
    if (body?.protocol !== PROTOCOL_VERSION) throw new Error('sync-protocol-incompatible')
    if (body?.status !== 'ok') throw new Error('sync-relay-unavailable')
    return body
  }

  async groupStatus(
    group: RelayGroupConfig,
    deviceId: string,
    signal?: AbortSignal,
  ): Promise<GroupStatusResponse> {
    const headers = await this.groupHeaders(group, deviceId)
    const body = await this.sendJson<GroupStatusResponse>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/status`,
      { method: 'GET', headers },
      MAX_SMALL_RESPONSE,
      signal,
    )
    if (body?.protocol !== PROTOCOL_VERSION) throw new Error('sync-protocol-incompatible')
    if (body?.groupId !== group.groupId) throw new Error('sync-wrong-group')
    if (!body.receivedClock || typeof body.receivedClock !== 'object') {
      throw new Error('sync-invalid-message')
    }
    return body
  }

  async pushEvents(
    group: RelayGroupConfig,
    deviceId: string,
    events: EncryptedEventEnvelope[],
    signal?: AbortSignal,
  ): Promise<PushEventsResponse> {
    const headers = await this.groupHeaders(group, deviceId, true)
    const body = await this.sendJson<PushEventsResponse>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/events`,
      { method: 'POST', headers, body: JSON.stringify({ events }) },
      MAX_SMALL_RESPONSE,
      signal,
    )
    if (!body?.receivedClock || typeof body.receivedClock !== 'object') {
      throw new Error('sync-invalid-message')
    }
    return body
  }

  async pullEvents(
    group: RelayGroupConfig,
    deviceId: string,
    clock: Record<string, number>,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PullEventsResponse> {
    const headers = await this.groupHeaders(group, deviceId, true)
    const body = await this.sendJson<PullEventsResponse>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/events/pull`,
      { method: 'POST', headers, body: JSON.stringify({ clock, limit }) },
      MAX_BATCH_RESPONSE,
      signal,
    )
    if (!Array.isArray(body?.events)) throw new Error('sync-invalid-message')
    return body
  }

  async listObjects(
    group: RelayGroupConfig,
    deviceId: string,
    signal?: AbortSignal,
  ): Promise<RelayObjectListResponse> {
    const headers = await this.groupHeaders(group, deviceId)
    const allObjects: RelayObjectEntry[] = []
    let cursor: string | undefined
    for (let page = 0; page < 200; page++) {
      const base = `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/objects`
      const url = cursor ? `${base}?cursor=${encodeURIComponent(cursor)}` : base
      const body = await this.sendJson<RelayObjectListResponse>(
        url,
        { method: 'GET', headers },
        MAX_BATCH_RESPONSE,
        signal,
      )
      if (body?.chunkSize !== CHUNK_SIZE || !Array.isArray(body.objects)) {
        throw new Error('sync-invalid-message')
      }
      allObjects.push(...body.objects)
      if (typeof body.nextCursor === 'string' && body.nextCursor) {
        if (cursor && body.nextCursor <= cursor) {
          throw new Error('sync-invalid-message')
        }
        cursor = body.nextCursor
      } else {
        return { chunkSize: CHUNK_SIZE, objects: allObjects }
      }
    }
    throw new Error('sync-message-limit')
  }

  async initObject(
    group: RelayGroupConfig,
    deviceId: string,
    objectKey: string,
    payload: InitObjectRequest,
    signal?: AbortSignal,
  ): Promise<RelayObjectProgressResponse> {
    const headers = await this.groupHeaders(group, deviceId, true)
    const body = await this.sendJson<RelayObjectProgressResponse>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/objects/${encodeURIComponent(objectKey)}/init`,
      { method: 'POST', headers, body: JSON.stringify(payload) },
      MAX_SMALL_RESPONSE,
      signal,
    )
    if (body?.chunkSize !== CHUNK_SIZE || !Array.isArray(body.received)) {
      throw new Error('sync-invalid-message')
    }
    return body
  }

  async putChunk(
    group: RelayGroupConfig,
    deviceId: string,
    objectKey: string,
    payload: EncryptedChunkPayload,
    signal?: AbortSignal,
  ): Promise<RelayObjectProgressResponse> {
    const headers = await this.groupHeaders(group, deviceId, true)
    const body = await this.sendJson<RelayObjectProgressResponse>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/objects/${encodeURIComponent(objectKey)}/chunks/${payload.offset}`,
      { method: 'PUT', headers, body: JSON.stringify(payload) },
      MAX_SMALL_RESPONSE,
      signal,
    )
    if (body?.chunkSize !== CHUNK_SIZE || !Array.isArray(body.received)) {
      throw new Error('sync-invalid-message')
    }
    return body
  }

  async getChunk(
    group: RelayGroupConfig,
    deviceId: string,
    objectKey: string,
    offset: number,
    signal?: AbortSignal,
  ): Promise<EncryptedChunkPayload> {
    const headers = await this.groupHeaders(group, deviceId)
    return this.sendJson<EncryptedChunkPayload>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/objects/${encodeURIComponent(objectKey)}/chunks/${offset}`,
      { method: 'GET', headers },
      MAX_SMALL_RESPONSE,
      signal,
    )
  }

  async finishObject(
    group: RelayGroupConfig,
    deviceId: string,
    objectKey: string,
    chunkCount: number,
    signal?: AbortSignal,
  ): Promise<RelayObjectFinishResponse> {
    const headers = await this.groupHeaders(group, deviceId, true)
    return this.sendJson<RelayObjectFinishResponse>(
      `${group.relayUrl}/v1/groups/${encodeURIComponent(group.groupId)}/objects/${encodeURIComponent(objectKey)}/finish`,
      { method: 'POST', headers, body: JSON.stringify({ chunkCount }) },
      MAX_SMALL_RESPONSE,
      signal,
    )
  }

  private async groupHeaders(
    group: RelayGroupConfig,
    deviceId: string,
    json = false,
  ): Promise<Record<string, string>> {
    const auth = await deriveAuthToken(group.groupKey, group.groupId)
    const headers: Record<string, string> = {
      'X-Repeaty-Protocol': String(PROTOCOL_VERSION),
      'X-Repeaty-Group-Auth': auth,
      'X-Repeaty-Device-Id': deviceId,
    }
    if (group.accessToken) headers.Authorization = `Bearer ${group.accessToken}`
    if (json) headers['Content-Type'] = 'application/json'
    return headers
  }

  private async sendJson<T>(
    url: string,
    init: RequestInit,
    limit: number,
    externalSignal?: AbortSignal,
  ): Promise<T> {
    if (externalSignal?.aborted) throw new Error('sync-cancelled')
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT_MS)
    const onExternalAbort = () => controller.abort()
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      let response: Response
      try {
        response = await this.fetchImpl(url, {
          ...init,
          redirect: 'error',
          cache: 'no-store',
          credentials: 'omit',
          signal: controller.signal,
        })
      } catch {
        if (externalSignal?.aborted) throw new Error('sync-cancelled')
        if (timedOut) throw new Error('sync-timeout')
        throw new Error('sync-unreachable')
      }

      if (!response.ok) throw mapStatus(response.status)

      const contentLength = response.headers.get('content-length')
      if (contentLength && Number(contentLength) > limit) {
        throw new Error('sync-message-limit')
      }

      let bytes: Uint8Array
      try {
        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader()
          const chunks: Uint8Array[] = []
          let total = 0
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              if (!value) continue
              total += value.byteLength
              if (total > limit) {
                await reader.cancel().catch(() => {})
                throw new Error('sync-message-limit')
              }
              chunks.push(value)
            }
          } finally {
            reader.releaseLock()
          }
          bytes = new Uint8Array(total)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
        } else {
          const buffer = await response.arrayBuffer()
          if (buffer.byteLength > limit) throw new Error('sync-message-limit')
          bytes = new Uint8Array(buffer)
        }
      } catch (issue) {
        if (issue instanceof Error && issue.message === 'sync-message-limit') throw issue
        if (externalSignal?.aborted) throw new Error('sync-cancelled')
        if (timedOut) throw new Error('sync-timeout')
        throw new Error('sync-disconnected')
      }

      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        return JSON.parse(raw) as T
      } catch {
        throw new Error('sync-invalid-message')
      }
    } finally {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
  }
}
