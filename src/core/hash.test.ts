import { describe, expect, it } from 'vitest'
import { bytesToHex, sha256Bytes, sha256Hex } from './hash'

describe('core sha256 helpers', () => {
  it('computes RFC SHA-256 hex for full buffers and subarray views', async () => {
    const emptyHex = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    expect(await sha256Hex(new Uint8Array())).toBe(emptyHex)

    const abcHex = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    const full = new TextEncoder().encode('abc')
    expect(await sha256Hex(full)).toBe(abcHex)
    expect(bytesToHex(await sha256Bytes(full))).toBe(abcHex)

    const padded = new TextEncoder().encode('__abc__')
    const slice = padded.subarray(2, 5)
    expect(await sha256Hex(slice)).toBe(abcHex)
  })
})
