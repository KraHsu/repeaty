/**
 * Browser E2EE Device Sync host (protocol v2).
 * Mirrors `src-tauri/src/sync_host.rs` and `src-tauri/src/device_sync.rs`
 * using Web Crypto, IndexedDB sync storage, and fetch.
 */
import { computed } from 'vue'
import { restorePluginPreferences } from '../plugins/preferences'
import {
  createSyncController,
  emptySyncUiState,
  type BrowserSyncStorage,
  type DeviceSyncController,
  type DeviceSyncOptions,
} from '../sync/controller'
import {
  CHUNK_SIZE,
  PROTOCOL_VERSION,
  canonicalJson,
  decodeBase64,
  decodeGroupKey,
  decryptBytes,
  deriveEncKey,
  deriveObjectKey,
  encodeBase64,
  encodeGroupKey,
  encryptBytesDeterministic,
  eventAad,
  generateDeviceId,
  generateGroupKey,
  objectChunkAad,
  objectMetaAad,
  sha256Hex,
} from './sync-crypto'
import {
  BrowserRelayClient,
  validateAccessToken,
  validateRelayUrl,
  type EncryptedEventEnvelope,
  type RelayGroupConfig,
} from './sync-relay'
import {
  chunkCountForSize,
  expectedChunkLength,
  isValidDeviceId,
  isValidGroupId,
  isValidHash,
  parseObjectMeta,
  type SyncIdentityConfig,
} from './sync-journal'

type BrowserSyncRepository = BrowserSyncStorage

interface StoredGroupRecord {
  groupId: string
  relayUrl: string
  groupKey: string
  accessToken: string
}

interface InvitationPayload {
  version: number
  groupId: string
  relayUrl: string
  groupKey: string
  accessToken?: string
}

const MAX_EVENT_BATCH = 256
const MAX_ERRORS = 8
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

const KNOWN_ERROR_CODES = new Set([
  'sync-cancelled',
  'sync-preview-stale',
  'sync-already-grouped',
  'sync-invalid-invitation',
  'sync-invalid-group',
  'sync-relay-required',
  'sync-invalid-relay-url',
  'sync-invalid-token',
  'sync-relay-unavailable',
  'sync-rate-limited',
  'sync-protocol-incompatible',
  'sync-incompatible',
  'sync-unreachable',
  'sync-disconnected',
  'sync-timeout',
  'sync-authentication-failed',
  'sync-decryption-failed',
  'sync-equivocation',
  'sync-wrong-group',
  'sync-crypto-error',
  'sync-identity-error',
  'sync-storage-error',
  'sync-message-limit',
  'sync-invalid-message',
  'sync-paused',
  'sync-disk-full',
  'sync-hash-mismatch',
  'sync-object-conflict',
  'sync-object-incomplete',
  'sync-object-limit',
  'sync-batch-limit',
  'sync-dependency-missing',
  'sync-conflict-blocked',
  'sync-structure-conflict',
  'sync-object-missing',
  'sync-not-enabled',
  'sync-study-active',
  'sync-workspace-changed',
  'sync-invalid-data',
  'sync-invalid-object',
  'sync-invalid-method',
  'sync-event-limit',
  'sync-event-identity-conflict',
  'sync-invalid-event',
])

function toErrorCode(issue: unknown): string {
  const code = typeof issue === 'string' ? issue : issue instanceof Error ? issue.message : ''
  return KNOWN_ERROR_CODES.has(code) ? code : 'sync-operation-failed'
}

function groupStorageKey(groupId: string): string {
  return `group:${groupId}`
}

function sameRelayOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

function unavailableController(): DeviceSyncController {
  return {
    state: computed(() => emptySyncUiState()),
    async run() {},
    async refresh() {},
    async dispose() {},
  }
}

const LOCKED_METHODS = new Set([
  'start',
  'configure',
  'join',
  'leave',
  'relay/status',
  'relay/events/push',
  'relay/events/pull',
  'relay/objects/list',
  'relay/objects/init',
  'relay/objects/write',
  'relay/objects/read',
  'relay/objects/finish',
  'journal/receive',
  'objects/write',
  'objects/finish',
])

async function withSyncLock<T>(
  scope: string,
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks?.request) return fn()
  try {
    return await locks.request(`repeaty-sync:${scope}`, signal ? { signal } : {}, () => fn())
  } catch (issue) {
    if (issue instanceof DOMException && issue.name === 'AbortError') {
      throw new Error('sync-cancelled')
    }
    throw issue
  }
}

export async function createBrowserDeviceSync(
  options: DeviceSyncOptions,
  repository: BrowserSyncRepository | undefined = options.storage,
  fetchImpl?: typeof fetch,
): Promise<DeviceSyncController> {
  // Never activate sync in read-only local directory trial mode or mismatched scopes.
  if (
    !repository ||
    options.scope !== repository.scope() ||
    options.scope.startsWith('local:web-workspace:')
  ) {
    return unavailableController()
  }

  const relay = new BrowserRelayClient(fetchImpl)
  const deviceId = await withSyncLock(options.scope, undefined, async () => {
    if (repository.ensureSyncIdentity) {
      return repository.ensureSyncIdentity(generateDeviceId)
    }
    let identity = await repository.readSyncConfig<SyncIdentityConfig>('identity')
    if (!identity || !isValidDeviceId(identity.id)) {
      identity = { id: generateDeviceId() }
      await repository.writeSyncConfig('identity', identity)
    }
    return identity.id
  })

  let activeGroupId: string | null = null
  let paused = false
  let errors: string[] = []
  let activeAbort = new AbortController()

  function cancelOperations() {
    activeAbort.abort()
    activeAbort = new AbortController()
  }

  function recordError(code: string) {
    const normalized = toErrorCode(code)
    if (errors[errors.length - 1] !== normalized) errors.push(normalized)
    while (errors.length > MAX_ERRORS) errors.shift()
  }

  async function loadGroup(groupId: string): Promise<RelayGroupConfig | null> {
    const stored = await repository!.readSyncConfig<StoredGroupRecord>(groupStorageKey(groupId))
    if (!stored || stored.groupId !== groupId) return null
    try {
      return {
        groupId: stored.groupId,
        relayUrl: stored.relayUrl,
        groupKey: decodeGroupKey(stored.groupKey),
        accessToken: stored.accessToken ?? '',
      }
    } catch {
      throw new Error('sync-identity-error')
    }
  }

  async function saveGroup(group: RelayGroupConfig): Promise<void> {
    const record: StoredGroupRecord = {
      groupId: group.groupId,
      relayUrl: group.relayUrl,
      groupKey: encodeGroupKey(group.groupKey),
      accessToken: group.accessToken,
    }
    await repository!.writeSyncConfig(groupStorageKey(group.groupId), record)
  }

  async function transportStatus() {
    const group = activeGroupId ? await loadGroup(activeGroupId) : null
    return {
      protocol: PROTOCOL_VERSION,
      mode: 'public-relay' as const,
      deviceId,
      enabled: Boolean(group),
      paused,
      group: activeGroupId,
      relayUrl: group?.relayUrl ? group.relayUrl : null,
      hasAccessToken: Boolean(group?.accessToken),
      errors: [...errors],
    }
  }

  function validateInvitation(raw: unknown): RelayGroupConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('sync-invalid-invitation')
    }
    const obj = raw as Partial<InvitationPayload>
    if (obj.version !== PROTOCOL_VERSION) throw new Error('sync-protocol-incompatible')
    if (typeof obj.groupId !== 'string' || !isValidGroupId(obj.groupId)) {
      throw new Error('sync-invalid-invitation')
    }
    if (typeof obj.relayUrl !== 'string' || typeof obj.groupKey !== 'string') {
      throw new Error('sync-invalid-invitation')
    }
    const relayUrl = validateRelayUrl(obj.relayUrl)
    const groupKey = decodeGroupKey(obj.groupKey)
    const accessToken =
      typeof obj.accessToken === 'string' ? validateAccessToken(obj.accessToken) : ''
    return { groupId: obj.groupId, relayUrl, groupKey, accessToken }
  }

  async function handleRelayRequest(
    groupId: string,
    method: string,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    if (paused) throw new Error('sync-paused')
    const group = await loadGroup(groupId)
    if (!group) throw new Error('sync-not-enabled')
    if (!group.relayUrl) throw new Error('sync-relay-required')
    const encKey = await deriveEncKey(group.groupKey, group.groupId)
    const signal = activeAbort.signal

    try {
      switch (method) {
        case 'relay/status': {
          const status = await relay.groupStatus(group, deviceId, signal)
          return { groupId: status.groupId, receivedClock: status.receivedClock }
        }
        case 'relay/events/push': {
          const events = payload.events
          if (!Array.isArray(events)) throw new Error('sync-invalid-data')
          if (events.length > MAX_EVENT_BATCH) throw new Error('sync-message-limit')
          const envelopes: EncryptedEventEnvelope[] = []
          for (const rawEvent of events) {
            if (!rawEvent || typeof rawEvent !== 'object' || Array.isArray(rawEvent)) {
              throw new Error('sync-invalid-data')
            }
            const event = rawEvent as Record<string, unknown>
            if (event.groupId !== group.groupId) throw new Error('sync-wrong-group')
            const eventDeviceId = event.deviceId
            const sequence = event.sequence
            if (
              typeof eventDeviceId !== 'string' ||
              !isValidDeviceId(eventDeviceId) ||
              typeof sequence !== 'number' ||
              !Number.isSafeInteger(sequence) ||
              sequence <= 0
            ) {
              throw new Error('sync-invalid-data')
            }
            const plaintext = textEncoder.encode(canonicalJson(event))
            const aad = eventAad(group.groupId, eventDeviceId, sequence)
            const sealed = await encryptBytesDeterministic(encKey, aad, plaintext)
            envelopes.push({
              deviceId: eventDeviceId,
              sequence,
              nonce: sealed.nonce,
              ciphertext: sealed.ciphertext,
            })
          }
          const response = await relay.pushEvents(group, deviceId, envelopes, signal)
          return { receivedClock: response.receivedClock }
        }
        case 'relay/events/pull': {
          const clock = payload.clock
          if (!clock || typeof clock !== 'object' || Array.isArray(clock)) {
            throw new Error('sync-invalid-data')
          }
          const limit = typeof payload.limit === 'number' ? payload.limit : 128
          if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_EVENT_BATCH) {
            throw new Error('sync-invalid-data')
          }
          const response = await relay.pullEvents(
            group,
            deviceId,
            clock as Record<string, number>,
            limit,
            signal,
          )
          if (response.events.length > limit) throw new Error('sync-invalid-message')
          const decrypted: unknown[] = []
          for (const env of response.events) {
            if (
              typeof env.deviceId !== 'string' ||
              !isValidDeviceId(env.deviceId) ||
              typeof env.sequence !== 'number' ||
              !Number.isSafeInteger(env.sequence) ||
              env.sequence <= 0
            ) {
              throw new Error('sync-invalid-message')
            }
            const aad = eventAad(group.groupId, env.deviceId, env.sequence)
            const plaintext = await decryptBytes(encKey, aad, env.nonce, env.ciphertext)
            let event: Record<string, unknown>
            try {
              event = JSON.parse(textDecoder.decode(plaintext)) as Record<string, unknown>
            } catch {
              throw new Error('sync-decryption-failed')
            }
            if (
              event.groupId !== group.groupId ||
              event.deviceId !== env.deviceId ||
              event.sequence !== env.sequence
            ) {
              throw new Error('sync-decryption-failed')
            }
            decrypted.push(event)
          }
          return decrypted
        }
        case 'relay/objects/list': {
          const response = await relay.listObjects(group, deviceId, signal)
          const objects = []
          for (const entry of response.objects) {
            const aad = objectMetaAad(group.groupId, entry.objectKey)
            const plaintext = await decryptBytes(encKey, aad, entry.metaNonce, entry.metaCiphertext)
            let rawMeta: unknown
            try {
              rawMeta = JSON.parse(textDecoder.decode(plaintext))
            } catch {
              throw new Error('sync-decryption-failed')
            }
            let meta
            try {
              meta = parseObjectMeta(rawMeta)
            } catch {
              throw new Error('sync-decryption-failed')
            }
            const expectedKey = await deriveObjectKey(encKey, meta.kind, meta.id, meta.hash)
            if (expectedKey !== entry.objectKey) throw new Error('sync-decryption-failed')
            objects.push({ ...meta, complete: entry.complete })
          }
          return { chunkSize: CHUNK_SIZE, objects }
        }
        case 'relay/objects/init': {
          const meta = parseObjectMeta(payload.object)
          const objectKey = await deriveObjectKey(encKey, meta.kind, meta.id, meta.hash)
          const plaintext = textEncoder.encode(canonicalJson(meta))
          const aad = objectMetaAad(group.groupId, objectKey)
          const sealed = await encryptBytesDeterministic(encKey, aad, plaintext)
          const response = await relay.initObject(
            group,
            deviceId,
            objectKey,
            {
              metaNonce: sealed.nonce,
              metaCiphertext: sealed.ciphertext,
              chunkSize: CHUNK_SIZE,
            },
            signal,
          )
          return {
            complete: response.complete,
            received: response.received,
            chunkSize: CHUNK_SIZE,
          }
        }
        case 'relay/objects/write': {
          const meta = parseObjectMeta(payload.object)
          const offset = Number(payload.offset)
          const expectedLen = expectedChunkLength(meta.size, offset)
          const chunkHash = payload.chunkHash
          const dataB64 = payload.data
          if (
            typeof chunkHash !== 'string' ||
            !isValidHash(chunkHash) ||
            typeof dataB64 !== 'string'
          ) {
            throw new Error('sync-invalid-object')
          }
          const raw = decodeBase64(dataB64)
          if (raw.byteLength !== expectedLen || (await sha256Hex(raw)) !== chunkHash) {
            throw new Error('sync-hash-mismatch')
          }
          const objectKey = await deriveObjectKey(encKey, meta.kind, meta.id, meta.hash)
          const aad = objectChunkAad(group.groupId, objectKey, offset)
          const sealed = await encryptBytesDeterministic(encKey, aad, raw)
          const response = await relay.putChunk(
            group,
            deviceId,
            objectKey,
            { offset, nonce: sealed.nonce, ciphertext: sealed.ciphertext },
            signal,
          )
          return {
            complete: response.complete,
            received: response.received,
            chunkSize: CHUNK_SIZE,
          }
        }
        case 'relay/objects/read': {
          const meta = parseObjectMeta(payload.object)
          const offset = Number(payload.offset)
          const expectedLen = expectedChunkLength(meta.size, offset)
          const objectKey = await deriveObjectKey(encKey, meta.kind, meta.id, meta.hash)
          const response = await relay.getChunk(group, deviceId, objectKey, offset, signal)
          if (response.offset !== offset) throw new Error('sync-decryption-failed')
          const aad = objectChunkAad(group.groupId, objectKey, offset)
          const raw = await decryptBytes(encKey, aad, response.nonce, response.ciphertext)
          if (raw.byteLength !== expectedLen) throw new Error('sync-hash-mismatch')
          const chunkHash = await sha256Hex(raw)
          return { offset, data: encodeBase64(raw), chunkHash }
        }
        case 'relay/objects/finish': {
          const meta = parseObjectMeta(payload.object)
          const objectKey = await deriveObjectKey(encKey, meta.kind, meta.id, meta.hash)
          const chunkCount = chunkCountForSize(meta.size)
          const response = await relay.finishObject(group, deviceId, objectKey, chunkCount, signal)
          if (!response.complete) throw new Error('sync-object-incomplete')
          return { complete: true }
        }
        default:
          throw new Error('sync-invalid-method')
      }
    } catch (issue) {
      const code = toErrorCode(issue)
      recordError(code)
      throw new Error(code)
    }
  }

  async function runRequest(method: string, payload: Record<string, unknown>): Promise<unknown> {
    const journal = (await repository!.syncRequest('journal/status')) as {
      groupId: string | null
      clock: Record<string, number>
      pending: number
      receivedClock: Record<string, number>
    }
    if (journal.groupId !== activeGroupId) {
      cancelOperations()
      activeGroupId = journal.groupId
      paused = false
      errors = []
    }

    if (method === 'status') {
      return { transport: await transportStatus(), journal }
    }

    switch (method) {
      case 'start': {
        const groupId = typeof payload.groupId === 'string' ? payload.groupId : ''
        if (!isValidGroupId(groupId)) throw new Error('sync-invalid-group')
        const relayUrl =
          typeof payload.relayUrl === 'string' && payload.relayUrl.trim()
            ? validateRelayUrl(payload.relayUrl)
            : ''
        const accessToken =
          typeof payload.accessToken === 'string' && payload.accessToken.trim()
            ? validateAccessToken(payload.accessToken)
            : ''
        const wasUngrouped = journal.groupId === null
        await repository!.syncRequest('start', { groupId, deviceId })
        try {
          const existing = await loadGroup(groupId)
          const group: RelayGroupConfig = existing
            ? {
                ...existing,
                relayUrl: relayUrl || existing.relayUrl,
                accessToken:
                  accessToken ||
                  (relayUrl && existing.relayUrl && !sameRelayOrigin(existing.relayUrl, relayUrl)
                    ? ''
                    : existing.accessToken),
              }
            : { groupId, relayUrl, groupKey: generateGroupKey(), accessToken }
          await saveGroup(group)
        } catch (issue) {
          if (wasUngrouped) {
            await repository!.syncRequest('leave').catch(() => {})
          }
          throw issue
        }
        activeGroupId = groupId
        paused = false
        errors = []
        return transportStatus()
      }
      case 'configure': {
        if (!activeGroupId) throw new Error('sync-not-enabled')
        const relayUrl = validateRelayUrl(String(payload.relayUrl ?? ''))
        const clearAccessToken = payload.clearAccessToken === true
        const accessToken =
          !clearAccessToken && typeof payload.accessToken === 'string' && payload.accessToken.trim()
            ? validateAccessToken(payload.accessToken)
            : undefined
        const group = await loadGroup(activeGroupId)
        if (!group) throw new Error('sync-not-enabled')
        const originChanged = Boolean(group.relayUrl) && !sameRelayOrigin(group.relayUrl, relayUrl)
        group.relayUrl = relayUrl
        if (clearAccessToken) group.accessToken = ''
        else if (accessToken !== undefined) group.accessToken = accessToken
        else if (originChanged) group.accessToken = ''
        await saveGroup(group)
        cancelOperations()
        errors = []
        return transportStatus()
      }
      case 'check': {
        const existing = activeGroupId ? await loadGroup(activeGroupId) : null
        const explicitUrl =
          typeof payload.relayUrl === 'string' && payload.relayUrl.trim()
            ? validateRelayUrl(payload.relayUrl)
            : ''
        const url = explicitUrl || existing?.relayUrl || ''
        if (!url) throw new Error('sync-relay-required')
        const clearToken = payload.clearAccessToken === true
        const explicitToken =
          !clearToken && typeof payload.accessToken === 'string' && payload.accessToken.trim()
            ? validateAccessToken(payload.accessToken)
            : ''
        // Never leak a stored access token to a different relay URL (matches Rust device_sync.rs).
        const canReuseStoredToken = !clearToken && (!explicitUrl || existing?.relayUrl === url)
        const token = clearToken
          ? ''
          : explicitToken || (canReuseStoredToken ? existing?.accessToken || '' : '')
        try {
          return await relay.health(url, token, activeAbort.signal)
        } catch (issue) {
          const code = toErrorCode(issue)
          recordError(code)
          throw new Error(code)
        }
      }
      case 'join': {
        const group = validateInvitation(payload.invitation)
        const clearPristineStarter = payload.clearPristineStarter === true
        if (journal.groupId !== null) {
          throw new Error('sync-already-grouped')
        }
        await repository!.syncRequest('start', {
          groupId: group.groupId,
          deviceId,
          ...(clearPristineStarter ? { clearPristineStarter: true } : {}),
        })
        try {
          await saveGroup(group)
        } catch (issue) {
          await repository!.syncRequest('leave').catch(() => {})
          throw issue
        }
        cancelOperations()
        activeGroupId = group.groupId
        paused = false
        errors = []
        return transportStatus()
      }
      case 'invite': {
        if (paused) throw new Error('sync-paused')
        if (!activeGroupId) throw new Error('sync-not-enabled')
        const group = await loadGroup(activeGroupId)
        if (!group) throw new Error('sync-not-enabled')
        if (!group.relayUrl) throw new Error('sync-relay-required')
        return {
          version: PROTOCOL_VERSION,
          groupId: group.groupId,
          relayUrl: group.relayUrl,
          groupKey: encodeGroupKey(group.groupKey),
          ...(group.accessToken ? { accessToken: group.accessToken } : {}),
        }
      }
      case 'leave': {
        const leavingGroup = activeGroupId
        if (leavingGroup) {
          await repository!.syncRequest('leave')
          await repository!.deleteSyncConfig(groupStorageKey(leavingGroup))
        }
        cancelOperations()
        activeGroupId = null
        paused = false
        errors = []
        return transportStatus()
      }
      case 'pause':
        paused = true
        cancelOperations()
        return transportStatus()
      case 'resume':
        paused = false
        return transportStatus()
      case 'cancel':
        cancelOperations()
        return transportStatus()
      case 'deactivate':
        cancelOperations()
        activeGroupId = null
        paused = false
        errors = []
        return null
      case 'diagnostics': {
        const group = activeGroupId ? await loadGroup(activeGroupId) : null
        return {
          protocol: PROTOCOL_VERSION,
          mode: 'public-relay' as const,
          enabled: Boolean(group),
          paused,
          relayConfigured: Boolean(group?.relayUrl),
          hasAccessToken: Boolean(group?.accessToken),
          errors: [...errors],
        }
      }
      case 'relay/status':
      case 'relay/events/push':
      case 'relay/events/pull':
      case 'relay/objects/list':
      case 'relay/objects/init':
      case 'relay/objects/write':
      case 'relay/objects/read':
      case 'relay/objects/finish': {
        if (!activeGroupId) throw new Error('sync-not-enabled')
        return handleRelayRequest(activeGroupId, method, payload)
      }
      case 'snapshot':
      case 'journal/status':
      case 'journal/list':
      case 'journal/receive':
      case 'objects/info':
      case 'objects/read':
      case 'objects/write':
      case 'objects/finish':
        return repository!.syncRequest(method, payload)
      default:
        throw new Error('sync-invalid-method')
    }
  }

  async function request(method: string, rawPayload: unknown = {}): Promise<unknown> {
    const payload =
      rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
        ? (rawPayload as Record<string, unknown>)
        : {}
    if (LOCKED_METHODS.has(method)) {
      return withSyncLock(options.scope, activeAbort.signal, () => runRequest(method, payload))
    }
    return runRequest(method, payload)
  }

  return createSyncController({
    ...options,
    request,
    async afterApply() {
      if (!options.current()) return
      if (typeof localStorage !== 'undefined' && repository?.listSyncValues) {
        const values = await repository.listSyncValues('settings')
        for (const [key, value] of Object.entries(values)) {
          if (key.startsWith('plugin:') && typeof value === 'string') {
            localStorage.setItem(key, value)
          }
        }
        restorePluginPreferences()
      }
      await options.afterApply?.()
    },
  })
}
