import { createCipheriv, createDecipheriv, createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  decodeGroupKey,
  decryptBytes,
  deriveAuthToken,
  deriveEncKey,
  deriveObjectKey,
  encodeGroupKey,
  encryptBytesDeterministic,
  eventAad,
  generateDeviceId,
  generateGroupKey,
  objectChunkAad,
  objectMetaAad,
  sha256Hex,
} from './sync-crypto'

describe('browser E2EE sync crypto', () => {
  it('encodes and decodes 32-byte group keys with unpadded base64url', () => {
    const key = generateGroupKey()
    expect(key).toHaveLength(32)
    const encoded = encodeGroupKey(key)
    expect(encoded).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(decodeGroupKey(encoded)).toEqual(key)
    expect(() => decodeGroupKey('short')).toThrow('sync-invalid-invitation')
    expect(() => decodeGroupKey(`${encoded}=`)).toThrow('sync-invalid-invitation')
  })

  it('derives domain-separated keys matching the Rust protocol specification', async () => {
    const groupKey = new Uint8Array(32).fill(0x42)
    const groupId = '11111111-2222-4333-8444-555555555555'
    const authToken = await deriveAuthToken(groupKey, groupId)
    const encKey = await deriveEncKey(groupKey, groupId)
    const encKeyOtherGroup = await deriveEncKey(groupKey, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')

    expect(authToken).toMatch(/^[a-f0-9]{64}$/)
    expect(encKey).toHaveLength(32)
    expect(encKey).not.toEqual(encKeyOtherGroup)
    expect(await sha256Hex(encKey)).not.toBe(authToken)

    const objKey = await deriveObjectKey(encKey, 'media', 'img-1', 'a'.repeat(64))
    const objKeyOther = await deriveObjectKey(encKey, 'media', 'img-2', 'a'.repeat(64))
    expect(objKey).toMatch(/^[a-f0-9]{64}$/)
    expect(objKey).not.toBe(objKeyOther)
    expect(generateDeviceId()).toMatch(/^[a-f0-9]{64}$/)
  })

  it('encrypts and decrypts payloads with strict AAD and tag authentication', async () => {
    const groupKey = generateGroupKey()
    const groupId = '11111111-2222-4333-8444-555555555555'
    const encKey = await deriveEncKey(groupKey, groupId)
    const aad = eventAad(groupId, 'dev1', 1)
    const plaintext = new TextEncoder().encode(JSON.stringify({ hello: '你好，Repeaty' }))

    const sealed = await encryptBytesDeterministic(encKey, aad, plaintext)
    const opened = await decryptBytes(encKey, aad, sealed.nonce, sealed.ciphertext)
    expect(opened).toEqual(plaintext)

    await expect(
      decryptBytes(encKey, eventAad(groupId, 'dev1', 2), sealed.nonce, sealed.ciphertext),
    ).rejects.toThrow('sync-decryption-failed')
    await expect(
      decryptBytes(encKey, objectMetaAad(groupId, 'f'.repeat(64)), sealed.nonce, sealed.ciphertext),
    ).rejects.toThrow('sync-decryption-failed')
    await expect(
      decryptBytes(
        encKey,
        objectChunkAad(groupId, 'f'.repeat(64), 0),
        sealed.nonce,
        sealed.ciphertext,
      ),
    ).rejects.toThrow('sync-decryption-failed')

    // Flip a character in ciphertext
    const tampered = (sealed.ciphertext[0] === 'A' ? 'B' : 'A') + sealed.ciphertext.slice(1)
    await expect(decryptBytes(encKey, aad, sealed.nonce, tampered)).rejects.toThrow(
      'sync-decryption-failed',
    )
  })

  it('matches Rust ring::aead::AES_256_GCM + sha2 wire format byte-for-byte', async () => {
    const groupKey = Uint8Array.from({ length: 32 }, (_, i) => i)
    const groupId = '11111111-2222-4333-8444-555555555555'
    const expectedAuth = createHash('sha256')
      .update('repeaty-relay-auth/v1\0')
      .update(groupKey)
      .update('\0')
      .update(groupId)
      .digest('hex')
    const expectedEnc = createHash('sha256')
      .update('repeaty-relay-enc/v1\0')
      .update(groupKey)
      .update('\0')
      .update(groupId)
      .digest()
    const expectedObj = createHash('sha256')
      .update('repeaty-relay-obj/v1\0')
      .update(expectedEnc)
      .update('\0media\0m1\0')
      .update('b'.repeat(64))
      .digest('hex')

    expect(await deriveAuthToken(groupKey, groupId)).toBe(expectedAuth)
    const encKey = await deriveEncKey(groupKey, groupId)
    expect(Buffer.from(encKey)).toEqual(expectedEnc)
    expect(await deriveObjectKey(encKey, 'media', 'm1', 'b'.repeat(64))).toBe(expectedObj)

    // Encrypt with Node AES-256-GCM (ciphertext || 16-byte tag, identical to Rust ring)
    const nonce = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    const aad = Buffer.from(`repeaty-sync-event/v1\u0000${groupId}\u0000devA\u00007`, 'utf8')
    const plain = Buffer.from('{"compat":"rust-to-web"}', 'utf8')
    const cipher = createCipheriv('aes-256-gcm', expectedEnc, nonce)
    cipher.setAAD(aad)
    const rustSealed = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])

    const openedByWeb = await decryptBytes(
      encKey,
      eventAad(groupId, 'devA', 7),
      nonce.toString('base64'),
      rustSealed.toString('base64'),
    )
    expect(Buffer.from(openedByWeb)).toEqual(plain)

    // And encrypt with Web Crypto, verify Node/Rust opens it with exact 16-byte appended tag
    const webSealed = await encryptBytesDeterministic(encKey, eventAad(groupId, 'devA', 8), plain)
    const webNonce = Buffer.from(webSealed.nonce, 'base64')
    const webCombined = Buffer.from(webSealed.ciphertext, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', expectedEnc, webNonce)
    decipher.setAAD(Buffer.from(`repeaty-sync-event/v1\u0000${groupId}\u0000devA\u00008`, 'utf8'))
    decipher.setAuthTag(webCombined.subarray(webCombined.length - 16))
    const openedByNode = Buffer.concat([
      decipher.update(webCombined.subarray(0, webCombined.length - 16)),
      decipher.final(),
    ])
    expect(openedByNode).toEqual(plain)
  })

  it('produces cross-platform deterministic SIV-style nonces and canonical JSON matching Rust byte-for-byte', async () => {
    const groupKey = Uint8Array.from({ length: 32 }, (_, i) => i)
    const groupId = '11111111-2222-4333-8444-555555555555'
    const encKey = await deriveEncKey(groupKey, groupId)
    const aad = eventAad(groupId, 'devA', 7)

    const payloadA = { z: 1, nested: { b: true, a: null, skipped: undefined }, a: '你好' }
    const payloadB = { a: '你好', z: 1, nested: { a: null, b: true } }
    const canonical = canonicalJson(payloadA)
    expect(canonical).toBe('{"a":"你好","nested":{"a":null,"b":true},"z":1}')
    expect(canonicalJson(payloadB)).toBe(canonical)

    const bytes = new TextEncoder().encode(canonical)
    const sealed1 = await encryptBytesDeterministic(encKey, aad, bytes)
    const sealed2 = await encryptBytesDeterministic(encKey, aad, bytes)
    expect(sealed1).toEqual(sealed2)
    // Golden cross-platform vector shared with src-tauri/src/device_sync/tests.rs
    expect(sealed1.nonce).toBe('2wrPWdGxwYYfzfjX')
    expect(sealed1.ciphertext).toBe(
      'ItRcMbfYbAEk8JssmphYiq7rhZ0ddludD9TkKH8JkePUPAx7Q+rkqf99T/I8W2gETPqQZdq84I+/QrccRRs6FvI=',
    )
    expect(await decryptBytes(encKey, aad, sealed1.nonce, sealed1.ciphertext)).toEqual(bytes)

    // Different plaintext under the same AAD must yield a different nonce (no GCM nonce reuse)
    const modified = new TextEncoder().encode(canonicalJson({ ...payloadB, z: 2 }))
    const sealedDiff = await encryptBytesDeterministic(encKey, aad, modified)
    expect(sealedDiff.nonce).not.toBe(sealed1.nonce)
    expect(sealedDiff.ciphertext).not.toBe(sealed1.ciphertext)
  })
})
