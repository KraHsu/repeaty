/**
 * Browser Web Crypto implementation of Repeaty public relay E2EE (protocol v2).
 * Mirrors `src-tauri/src/device_sync/crypto.rs` byte-for-byte.
 */

const textEncoder = new TextEncoder()

export const PROTOCOL_VERSION = 2
export const CHUNK_SIZE = 256 * 1024
export const MAX_OBJECT_BYTES = 64 * 1024 * 1024
const NONCE_LEN = 12

export function generateGroupKey(): Uint8Array {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return bytes
}

export function generateDeviceId(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return bytesToHex(bytes)
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

export function decodeBase64(encoded: string): Uint8Array {
  try {
    const binary = atob(encoded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    throw new Error('sync-decryption-failed')
  }
}

export function encodeGroupKey(groupKey: Uint8Array): string {
  if (groupKey.byteLength !== 32) throw new Error('sync-crypto-error')
  return encodeBase64(groupKey).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeGroupKey(encoded: string): Uint8Array {
  if (encoded.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
    throw new Error('sync-invalid-invitation')
  }
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='
  let bytes: Uint8Array
  try {
    bytes = decodeBase64(padded)
  } catch {
    throw new Error('sync-invalid-invitation')
  }
  if (bytes.byteLength !== 32) throw new Error('sync-invalid-invitation')
  return bytes
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0
  for (const part of parts) total += part.byteLength
  const buffer = new ArrayBuffer(total)
  const out = new Uint8Array(buffer)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

export async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBufferView(bytes))
  return new Uint8Array(digest)
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(bytes))
}

export async function deriveAuthToken(groupKey: Uint8Array, groupId: string): Promise<string> {
  const input = concatBytes([
    textEncoder.encode('repeaty-relay-auth/v1\0'),
    groupKey,
    textEncoder.encode('\0'),
    textEncoder.encode(groupId),
  ])
  return sha256Hex(input)
}

export async function deriveEncKey(groupKey: Uint8Array, groupId: string): Promise<Uint8Array> {
  const input = concatBytes([
    textEncoder.encode('repeaty-relay-enc/v1\0'),
    groupKey,
    textEncoder.encode('\0'),
    textEncoder.encode(groupId),
  ])
  return sha256Bytes(input)
}

export async function deriveObjectKey(
  encKey: Uint8Array,
  kind: string,
  id: string,
  hash: string,
): Promise<string> {
  const input = concatBytes([
    textEncoder.encode('repeaty-relay-obj/v1\0'),
    encKey,
    textEncoder.encode('\0'),
    textEncoder.encode(kind),
    textEncoder.encode('\0'),
    textEncoder.encode(id),
    textEncoder.encode('\0'),
    textEncoder.encode(hash),
  ])
  return sha256Hex(input)
}

export function eventAad(groupId: string, deviceId: string, sequence: number): Uint8Array {
  return textEncoder.encode(`repeaty-sync-event/v1\0${groupId}\0${deviceId}\0${sequence}`)
}

export function objectMetaAad(groupId: string, objectKey: string): Uint8Array {
  return textEncoder.encode(`repeaty-sync-obj-meta/v1\0${groupId}\0${objectKey}`)
}

export function objectChunkAad(groupId: string, objectKey: string, offset: number): Uint8Array {
  return textEncoder.encode(`repeaty-sync-obj-chunk/v1\0${groupId}\0${objectKey}\0${offset}`)
}

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('sync-invalid-data')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return (
      '[' +
      value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',') +
      ']'
    )
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
    return (
      '{' +
      keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',') +
      '}'
    )
  }
  throw new Error('sync-invalid-data')
}

export async function deriveDeterministicNonce(
  encKey: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  if (encKey.byteLength !== 32) throw new Error('sync-crypto-error')
  const plaintextHash = await sha256Bytes(plaintext)
  const input = concatBytes([
    textEncoder.encode('repeaty-sync-nonce/v1\0'),
    encKey,
    textEncoder.encode('\0'),
    aad,
    textEncoder.encode('\0'),
    plaintextHash,
  ])
  const digest = await sha256Bytes(input)
  const nonce = new Uint8Array(new ArrayBuffer(NONCE_LEN))
  nonce.set(digest.subarray(0, NONCE_LEN))
  return nonce
}

export async function encryptBytesDeterministic(
  encKey: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Promise<{ nonce: string; ciphertext: string }> {
  const key = await importAesKey(encKey, ['encrypt'])
  const nonce = await deriveDeterministicNonce(encKey, aad, plaintext)
  try {
    const sealed = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: nonce,
        additionalData: toArrayBufferView(aad),
        tagLength: 128,
      },
      key,
      toArrayBufferView(plaintext),
    )
    return {
      nonce: encodeBase64(nonce),
      ciphertext: encodeBase64(new Uint8Array(sealed)),
    }
  } catch {
    throw new Error('sync-crypto-error')
  }
}

async function importAesKey(encKey: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  if (encKey.byteLength !== 32) throw new Error('sync-crypto-error')
  try {
    return await crypto.subtle.importKey(
      'raw',
      toArrayBufferView(encKey),
      { name: 'AES-GCM', length: 256 },
      false,
      usages,
    )
  } catch {
    throw new Error('sync-crypto-error')
  }
}

export async function encryptBytes(
  encKey: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Promise<{ nonce: string; ciphertext: string }> {
  const key = await importAesKey(encKey, ['encrypt'])
  const nonce = new Uint8Array(new ArrayBuffer(NONCE_LEN))
  crypto.getRandomValues(nonce)
  try {
    const sealed = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: nonce,
        additionalData: toArrayBufferView(aad),
        tagLength: 128,
      },
      key,
      toArrayBufferView(plaintext),
    )
    return {
      nonce: encodeBase64(nonce),
      ciphertext: encodeBase64(new Uint8Array(sealed)),
    }
  } catch {
    throw new Error('sync-crypto-error')
  }
}

export async function decryptBytes(
  encKey: Uint8Array,
  aad: Uint8Array,
  nonceB64: string,
  ciphertextB64: string,
): Promise<Uint8Array> {
  const nonce = decodeBase64(nonceB64)
  if (nonce.byteLength !== NONCE_LEN) throw new Error('sync-decryption-failed')
  const ciphertext = decodeBase64(ciphertextB64)
  if (ciphertext.byteLength < 16) throw new Error('sync-decryption-failed')
  const key = await importAesKey(encKey, ['decrypt'])
  try {
    const opened = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBufferView(nonce),
        additionalData: toArrayBufferView(aad),
        tagLength: 128,
      },
      key,
      toArrayBufferView(ciphertext),
    )
    return new Uint8Array(opened)
  } catch {
    throw new Error('sync-decryption-failed')
  }
}
