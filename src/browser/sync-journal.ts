/**
 * Pure sync journal helpers shared by the IndexedDB repository and browser sync adapter.
 * Mirrors `crates/workspace-store/src/sync.rs` and `sync_objects.rs`.
 */
import type { RetiredNote } from '../desktop/retirement'
import {
  canonicalSyncValue,
  parseSyncClock,
  sameSyncValue,
  type SyncChange,
  type SyncClock,
  type SyncEvent,
  type SyncRow,
} from '../sync/protocol'
import { CHUNK_SIZE, MAX_OBJECT_BYTES } from './sync-crypto'

export interface SyncObjectMeta {
  kind: 'media' | 'document'
  id: string
  mime: string
  hash: string
  size: number
}

export interface SyncStateRecord {
  groupId: string
  deviceId: string
  clock: SyncClock
}

export interface SyncValueRecord {
  namespace: string
  id: string
  value: unknown
}

export interface SyncMediaBlobRecord {
  id: string
  mime: string
  hash: string
  size: number
  blob: Blob
}

export interface SyncChunkRecord {
  objectKey: string
  offset: number
  data: Uint8Array
}

export interface SyncDocumentRecord {
  hash: string
  size: number
  data: Uint8Array
}

export interface SyncIdentityConfig {
  id: string
}

export const SYNC_EVENT_SPLIT_TARGET_BYTES = 4 * 1024 * 1024
export const SYNC_EVENT_MAX_PLAINTEXT_BYTES = 10 * 1024 * 1024
export const SYNC_LIST_BATCH_MAX_BYTES = 8 * 1024 * 1024
export const SYNC_EVENT_MAX_CHANGES = 10_000
export const SYNC_DOCUMENT_MAX_BYTES = 2 * 1024 * 1024
export const SYNC_TEXT_MEDIA_MAX_BYTES = 1024 * 1024
export const SYNC_MEDIA_MAX_BYTES = 10 * 1024 * 1024

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEVICE_RE = /^[A-Za-z0-9_-]{1,100}$/
const GROUP_RE = /^[A-Za-z0-9_-]{1,128}$/
const HASH_RE = /^[a-f0-9]{64}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const ALLOWED_MEDIA_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/markdown',
  'text/plain',
  'text/html',
  'application/pdf',
  'application/epub+zip',
  'application/json',
  'application/octet-stream',
  'audio/mpeg',
  'audio/ogg',
  'audio/mp4',
  'audio/webm',
  'audio/flac',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
])

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value)
}

export function isValidGroupId(value: string): boolean {
  return GROUP_RE.test(value) && !FORBIDDEN_KEYS.has(value)
}

export function isValidDeviceId(value: string): boolean {
  return DEVICE_RE.test(value) && !FORBIDDEN_KEYS.has(value)
}

export function isValidHash(value: string): boolean {
  return HASH_RE.test(value)
}

export function objectStorageKey(meta: Pick<SyncObjectMeta, 'kind' | 'id' | 'hash'>): string {
  return `${meta.kind}:${meta.id}:${meta.hash}`
}

const LARGE_DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/epub+zip',
  'text/html',
  'application/octet-stream',
])

export function parseObjectMeta(raw: unknown): SyncObjectMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('sync-invalid-object')
  }
  const obj = raw as Record<string, unknown>
  const kind = obj.kind
  const id = obj.id
  const mime = obj.mime
  const hash = obj.hash
  const size = obj.size
  if (
    (kind !== 'media' && kind !== 'document') ||
    typeof id !== 'string' ||
    !id ||
    id.length > 150 ||
    typeof mime !== 'string' ||
    !mime ||
    mime.length > 256 ||
    typeof hash !== 'string' ||
    !isValidHash(hash) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > MAX_OBJECT_BYTES
  ) {
    throw new Error('sync-invalid-object')
  }
  if (kind === 'document') {
    if (mime !== 'text/markdown' || id !== hash || size > SYNC_DOCUMENT_MAX_BYTES) {
      throw new Error('sync-invalid-object')
    }
  } else {
    if (size <= 0 || !ALLOWED_MEDIA_MIMES.has(mime)) throw new Error('sync-invalid-object')
    const limit = LARGE_DOCUMENT_MIMES.has(mime)
      ? MAX_OBJECT_BYTES
      : mime.startsWith('text/')
        ? SYNC_TEXT_MEDIA_MAX_BYTES
        : SYNC_MEDIA_MAX_BYTES
    if (size > limit) throw new Error('sync-invalid-object')
  }
  return { kind, id, mime, hash, size }
}

/** Validates assembled object bytes against size and fatal UTF-8 rules for documents and text/* media. */
export function validateObjectContent(meta: SyncObjectMeta, bytes: Uint8Array): void {
  if (bytes.byteLength !== meta.size) {
    throw new Error('sync-hash-mismatch')
  }
  if (meta.kind === 'document' || meta.mime.startsWith('text/')) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new Error('sync-invalid-object')
    }
  }
}

export function chunkCountForSize(size: number): number {
  return Math.ceil(size / CHUNK_SIZE)
}

export function expectedChunkLength(size: number, offset: number): number {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % CHUNK_SIZE !== 0 || offset >= size) {
    throw new Error('sync-invalid-object')
  }
  return Math.min(CHUNK_SIZE, size - offset)
}

export function retiredNoteToSyncMap(
  note: RetiredNote | undefined,
): Map<string, { store: string; id: string; row: SyncRow }> {
  const result = new Map<string, { store: string; id: string; row: SyncRow }>()
  if (!note) return result
  const add = (store: string, id: string, value: unknown, position = 0) => {
    const encoded = `retired:${store}`
    result.set(`${encoded}\0${id}`, {
      store: encoded,
      id,
      row: { position, value: JSON.parse(JSON.stringify(value)) },
    })
  }
  if (note.note) add('notes', note.note.id, note.note, 0)
  for (const card of note.cards) add('cards', card.id, card, 0)
  note.reviews.forEach((review, index) => add('reviews', review.id, review, index))
  note.practices.forEach((practice, index) => add('practices', practice.id, practice, index))
  note.attempts.forEach((attempt, index) => add('attempts', attempt.id, attempt, index))
  for (const media of note.media) add('media', media.id, media, 0)
  if (note.document) {
    add(
      'documents',
      note.document.id,
      {
        id: note.document.id,
        kind: 'note',
        path: note.document.path,
        hash: note.document.hash,
      },
      0,
    )
  }
  return result
}

export function diffRetiredNoteMaps(
  before: Map<string, { store: string; id: string; row: SyncRow }>,
  after: Map<string, { store: string; id: string; row: SyncRow }>,
): SyncChange[] {
  const changes: SyncChange[] = []
  const keys = new Set([...before.keys(), ...after.keys()])
  for (const key of [...keys].sort()) {
    const prev = before.get(key)
    const next = after.get(key)
    if (prev && next) {
      if (
        !sameSyncValue(prev.row.value, next.row.value) ||
        prev.row.position !== next.row.position
      ) {
        changes.push({
          store: next.store,
          id: next.id,
          before: prev.row.value,
          after: next.row.value,
          position: next.row.position,
        })
      }
    } else if (next) {
      changes.push({
        store: next.store,
        id: next.id,
        before: null,
        after: next.row.value,
        position: next.row.position,
      })
    } else if (prev) {
      changes.push({
        store: prev.store,
        id: prev.id,
        before: prev.row.value,
        after: null,
      })
    }
  }
  return changes
}

export function computeReceivedClock(events: readonly SyncEvent[]): SyncClock {
  const grouped = new Map<string, number[]>()
  for (const event of events) {
    const list = grouped.get(event.deviceId)
    if (list) list.push(event.sequence)
    else grouped.set(event.deviceId, [event.sequence])
  }
  const clock: SyncClock = Object.create(null)
  for (const [deviceId, sequences] of [...grouped.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    sequences.sort((a, b) => a - b)
    let contiguous = 0
    for (const seq of sequences) {
      if (seq === contiguous + 1) contiguous = seq
    }
    if (contiguous > 0) clock[deviceId] = contiguous
  }
  return clock
}

export function buildLocalEvent(
  groupId: string,
  deviceId: string,
  currentClock: SyncClock,
  changes: SyncChange[],
): { event: SyncEvent; nextClock: SyncClock } {
  if (!isValidDeviceId(deviceId)) throw new Error('sync-device-required')
  const beforeClock: SyncClock = { ...currentClock }
  const prevSeq = beforeClock[deviceId] ?? 0
  const sequence = prevSeq + 1
  if (!Number.isSafeInteger(sequence)) throw new Error('sync-invalid-event')
  beforeClock[deviceId] = prevSeq
  const event: SyncEvent = {
    protocol: 1,
    groupId,
    id: `${deviceId}:${sequence}`,
    deviceId,
    sequence,
    clock: beforeClock,
    changes,
  }
  const serialized = canonicalSyncValue(event)
  if (new TextEncoder().encode(serialized).byteLength > SYNC_EVENT_MAX_PLAINTEXT_BYTES) {
    throw new Error('sync-event-limit')
  }
  const nextClock: SyncClock = { ...beforeClock, [deviceId]: sequence }
  return { event, nextClock }
}

export function splitBaselineChanges(changes: SyncChange[]): SyncChange[][] {
  const chunks: SyncChange[][] = []
  let current: SyncChange[] = []
  let bytes = 0
  const encoder = new TextEncoder()
  for (const change of changes) {
    const size = encoder.encode(JSON.stringify(change)).byteLength
    if (size > SYNC_EVENT_MAX_PLAINTEXT_BYTES) throw new Error('sync-event-limit')
    if (
      current.length &&
      (bytes + size > SYNC_EVENT_SPLIT_TARGET_BYTES || current.length >= SYNC_EVENT_MAX_CHANGES)
    ) {
      chunks.push(current)
      current = []
      bytes = 0
    }
    bytes += size
    current.push(change)
  }
  if (current.length) chunks.push(current)
  return chunks
}

export function selectSyncEventsBatch(
  events: readonly SyncEvent[],
  limit: number,
  maxBytes = SYNC_LIST_BATCH_MAX_BYTES,
): SyncEvent[] {
  const selected: SyncEvent[] = []
  let bytes = 0
  const encoder = new TextEncoder()
  for (const event of events) {
    if (selected.length >= limit) break
    const size = encoder.encode(JSON.stringify(event)).byteLength
    if (bytes + size > maxBytes && selected.length > 0) break
    bytes += size
    selected.push(event)
  }
  return selected
}

export function validateAppliedClock(
  currentClock: SyncClock,
  expectedClock: SyncClock,
  appliedEvents: readonly SyncEvent[],
  targetClock: SyncClock,
): SyncClock {
  const current = parseSyncClock(currentClock)
  const expected = parseSyncClock(expectedClock)
  if (!sameSyncValue(current, expected)) throw new Error('sync-preview-stale')
  const next: SyncClock = { ...current }
  for (const event of appliedEvents) {
    const deps = parseSyncClock(event.clock)
    for (const [device, seq] of Object.entries(deps)) {
      if ((next[device] ?? 0) < seq) throw new Error('sync-missing-dependency')
    }
    if (event.sequence !== (next[event.deviceId] ?? 0) + 1) {
      throw new Error('sync-invalid-clock')
    }
    next[event.deviceId] = event.sequence
  }
  const target = parseSyncClock(targetClock)
  if (!sameSyncValue(next, target)) throw new Error('sync-invalid-clock')
  return next
}
