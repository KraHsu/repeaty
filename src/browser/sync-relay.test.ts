import { describe, expect, it, vi } from 'vitest'
import { BrowserRelayClient, validateAccessToken, validateRelayUrl } from './sync-relay'
import { deriveAuthToken, generateGroupKey } from './sync-crypto'

describe('browser sync relay client', () => {
  it('validates HTTPS relay URLs, loopback HTTP exceptions, and access tokens', () => {
    expect(validateRelayUrl('https://repeaty.krahsu.top/')).toBe('https://repeaty.krahsu.top')
    expect(validateRelayUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787')
    expect(validateRelayUrl('http://localhost:8787')).toBe('http://localhost:8787')
    expect(() => validateRelayUrl('http://relay.example.com')).toThrow('sync-invalid-relay-url')
    expect(() => validateRelayUrl('https://user:pass@relay.example.com')).toThrow(
      'sync-invalid-relay-url',
    )
    expect(() => validateRelayUrl('https://relay.example.com?a=1')).toThrow(
      'sync-invalid-relay-url',
    )
    expect(() => validateRelayUrl('https://relay.example.com?')).toThrow('sync-invalid-relay-url')
    expect(() => validateRelayUrl('https://relay.example.com#')).toThrow('sync-invalid-relay-url')
    expect(() => validateRelayUrl('https://:@relay.example.com')).toThrow('sync-invalid-relay-url')
    expect(() => validateRelayUrl('https:relay.example.com')).toThrow('sync-invalid-relay-url')
    expect(() => validateRelayUrl('http://127.0.0.2:8787')).toThrow('sync-invalid-relay-url')
    expect(validateAccessToken('  secret-token-123  ')).toBe('secret-token-123')
    expect(() => validateAccessToken('has space')).toThrow('sync-invalid-token')
    expect(() => validateAccessToken('tok\u0080')).toThrow('sync-invalid-token')
    expect(() => validateAccessToken('tok中文')).toThrow('sync-invalid-token')
  })

  it('sends protocol v2 headers and maps relay status codes cleanly', async () => {
    const groupKey = generateGroupKey()
    const group = {
      groupId: '11111111-2222-4333-8444-555555555555',
      relayUrl: 'https://repeaty.krahsu.top',
      groupKey,
      accessToken: 'tok-abc',
    }
    const expectedAuth = await deriveAuthToken(groupKey, group.groupId)

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      expect(headers['X-Repeaty-Protocol']).toBe('2')
      expect(headers.Authorization).toBe('Bearer tok-abc')
      if (url.endsWith('/v1/health')) {
        return new Response(JSON.stringify({ protocol: 2, status: 'ok' }), { status: 200 })
      }
      if (url.endsWith('/status')) {
        expect(headers['X-Repeaty-Group-Auth']).toBe(expectedAuth)
        expect(headers['X-Repeaty-Device-Id']).toBe('dev-1')
        return new Response(
          JSON.stringify({ protocol: 2, groupId: group.groupId, receivedClock: { 'dev-1': 3 } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/events')) {
        return new Response(JSON.stringify({ error: 'equivocation' }), { status: 409 })
      }
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
    })

    const client = new BrowserRelayClient(fetchMock as unknown as typeof fetch)
    expect(await client.health('https://repeaty.krahsu.top/', 'tok-abc')).toEqual({
      protocol: 2,
      status: 'ok',
    })
    expect(await client.groupStatus(group, 'dev-1')).toEqual({
      protocol: 2,
      groupId: group.groupId,
      receivedClock: { 'dev-1': 3 },
    })
    await expect(client.pushEvents(group, 'dev-1', [])).rejects.toThrow('sync-equivocation')
    await expect(client.listObjects(group, 'dev-1')).rejects.toThrow('sync-authentication-failed')
  })

  it('honors AbortSignal cancellation cleanly', async () => {
    const controller = new AbortController()
    controller.abort()
    const client = new BrowserRelayClient(vi.fn() as unknown as typeof fetch)
    await expect(
      client.health('https://repeaty.krahsu.top', '', controller.signal),
    ).rejects.toThrow('sync-cancelled')
  })

  it('stream-enforces response byte limits and cancels oversized streams without full buffering', async () => {
    let chunksPulled = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1
        // Emit 300 KiB chunks with no Content-Length header; 4th chunk crosses 1 MiB health cap
        controller.enqueue(new Uint8Array(300 * 1024).fill(0x61))
        if (chunksPulled >= 20) controller.close()
      },
      cancel() {
        cancelled = true
      },
    })
    const fetchMock = vi.fn(async () => new Response(stream, { status: 200 }))
    const client = new BrowserRelayClient(fetchMock as unknown as typeof fetch)
    await expect(client.health('https://repeaty.krahsu.top', '')).rejects.toThrow(
      'sync-message-limit',
    )
    expect(cancelled).toBe(true)
    expect(chunksPulled).toBeLessThanOrEqual(5)

    // Invalid UTF-8 bytes map to sync-invalid-message rather than sync-disconnected
    const badUtf8Fetch = vi.fn(
      async () => new Response(new Uint8Array([0xff, 0xfe, 0xfd]), { status: 200 }),
    )
    const badUtf8Client = new BrowserRelayClient(badUtf8Fetch as unknown as typeof fetch)
    await expect(badUtf8Client.health('https://repeaty.krahsu.top', '')).rejects.toThrow(
      'sync-invalid-message',
    )
  })
})
