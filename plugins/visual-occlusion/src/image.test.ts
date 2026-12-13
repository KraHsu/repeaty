import { describe, it, expect } from 'vitest'
import { png } from '../test/fixtures'
import { imageInfo, inspectImage } from './image'
describe('image import bounds', () => {
  it('inspects PNG, GIF and JPEG dimensions without decoding pixels', () => {
    expect(imageInfo(png())).toEqual({ width: 600, height: 400, type: 'image/png' })
    expect(imageInfo(new Uint8Array([71, 73, 70, 56, 57, 97, 120, 0, 80, 0]))).toEqual({
      width: 120,
      height: 80,
      type: 'image/gif',
    })
    expect(imageInfo(new Uint8Array([255, 216, 255, 192, 0, 8, 8, 0, 80, 0, 120, 3]))).toEqual({
      width: 120,
      height: 80,
      type: 'image/jpeg',
    })
  })
  it('rejects corrupt, huge, missing and cancelled inputs', async () => {
    expect(() => imageInfo(png(20001, 1))).toThrow('20000')
    expect(() => imageInfo(png(10000, 10000))).toThrow('4000')
    expect(() => imageInfo(new Uint8Array(24))).toThrow('无法读取')
    expect(() => imageInfo(new Uint8Array([255, 216, 0, 1, 2, 3]))).toThrow('损坏')
    await expect(inspectImage(new Blob())).rejects.toThrow('10 MiB')
    const controller = new AbortController()
    controller.abort()
    await expect(
      inspectImage(new Blob([png().buffer as ArrayBuffer]), controller.signal),
    ).rejects.toThrow()
  })
  it('handles truncated JPEG fill bytes without RangeError and inspects JPEGs with SOF past 512 KiB', async () => {
    for (const truncated of [
      new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xc0]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00]),
    ]) {
      expect(() => imageInfo(truncated)).toThrow('无法读取图片尺寸')
    }
    // Build a valid JPEG with >512 KiB of APP1 metadata segments before SOF0.
    const segmentPayloadSize = 60_000
    const segmentCount = 10
    const segmentLen = segmentPayloadSize + 2
    const chunks: Uint8Array[] = [new Uint8Array([0xff, 0xd8])]
    for (let i = 0; i < segmentCount; i++) {
      const seg = new Uint8Array(2 + segmentLen)
      seg[0] = 0xff
      seg[1] = 0xe1
      seg[2] = (segmentLen >> 8) & 0xff
      seg[3] = segmentLen & 0xff
      chunks.push(seg)
    }
    chunks.push(new Uint8Array([0xff, 0xc0, 0x00, 0x08, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03]))
    const blob = new Blob(chunks as BlobPart[], { type: 'image/jpeg' })
    expect(blob.size).toBeGreaterThan(512 * 1024)
    await expect(inspectImage(blob)).resolves.toEqual({
      width: 200,
      height: 100,
      type: 'image/jpeg',
    })
  })
})
