import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { createRepository } from '../core/storage'
import { emptyLibrary, saveNote, type Deck, type MediaUpload } from '../core/model'
import { createBrowserDeviceSync } from './device-sync'
import {
  SYNC_EVENT_MAX_PLAINTEXT_BYTES,
  SYNC_EVENT_SPLIT_TARGET_BYTES,
  SYNC_LIST_BATCH_MAX_BYTES,
  buildLocalEvent,
  parseObjectMeta,
  selectSyncEventsBatch,
  splitBaselineChanges,
  validateObjectContent,
} from './sync-journal'
import {
  CHUNK_SIZE,
  PROTOCOL_VERSION,
  canonicalJson,
  decryptBytes,
  deriveEncKey,
  encryptBytesDeterministic,
  eventAad,
} from './sync-crypto'

function createInMemoryRelay(accessToken = 'relay-secret-token') {
  const groups = new Map<
    string,
    {
      auth: string
      events: { deviceId: string; sequence: number; nonce: string; ciphertext: string }[]
      objects: Map<
        string,
        {
          metaNonce: string
          metaCiphertext: string
          complete: boolean
          chunks: Map<number, { offset: number; nonce: string; ciphertext: string }>
        }
      >
    }
  >()

  function receivedClock(events: { deviceId: string; sequence: number }[]) {
    const byDevice = new Map<string, number[]>()
    for (const ev of events) {
      const list = byDevice.get(ev.deviceId) ?? []
      list.push(ev.sequence)
      byDevice.set(ev.deviceId, list)
    }
    const clock: Record<string, number> = {}
    for (const [dev, seqs] of byDevice) {
      seqs.sort((a, b) => a - b)
      let c = 0
      for (const s of seqs) if (s === c + 1) c = s
      if (c > 0) clock[dev] = c
    }
    return clock
  }

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    if (headers.get('X-Repeaty-Protocol') !== String(PROTOCOL_VERSION)) {
      return new Response(JSON.stringify({ error: 'bad_protocol' }), { status: 400 })
    }
    if (accessToken && headers.get('Authorization') !== `Bearer ${accessToken}`) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
    }
    if (url.pathname === '/v1/health') {
      return new Response(JSON.stringify({ protocol: PROTOCOL_VERSION, status: 'ok' }), {
        status: 200,
      })
    }
    const match = url.pathname.match(/^\/v1\/groups\/([^/]+)(\/.*)$/)
    if (!match) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
    const groupId = decodeURIComponent(match[1]!)
    const rest = match[2]!
    const auth = headers.get('X-Repeaty-Group-Auth') ?? ''
    let group = groups.get(groupId)
    if (!group) {
      group = { auth, events: [], objects: new Map() }
      groups.set(groupId, group)
    } else if (group.auth !== auth) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
    }

    if (rest === '/status' && init?.method === 'GET') {
      return new Response(
        JSON.stringify({
          protocol: PROTOCOL_VERSION,
          groupId,
          receivedClock: receivedClock(group.events),
        }),
        { status: 200 },
      )
    }
    if (rest === '/events' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as {
        events: { deviceId: string; sequence: number; nonce: string; ciphertext: string }[]
      }
      for (const ev of body.events) {
        const existing = group.events.find(
          (item) => item.deviceId === ev.deviceId && item.sequence === ev.sequence,
        )
        if (existing) {
          if (existing.nonce !== ev.nonce || existing.ciphertext !== ev.ciphertext) {
            return new Response(JSON.stringify({ error: 'equivocation' }), { status: 409 })
          }
        } else {
          group.events.push(ev)
        }
      }
      return new Response(JSON.stringify({ receivedClock: receivedClock(group.events) }), {
        status: 200,
      })
    }
    if (rest === '/events/pull' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as {
        clock: Record<string, number>
        limit: number
      }
      const events = group.events
        .filter((ev) => ev.sequence > (body.clock[ev.deviceId] ?? 0))
        .sort((a, b) => a.deviceId.localeCompare(b.deviceId) || a.sequence - b.sequence)
        .slice(0, body.limit)
      return new Response(JSON.stringify({ events }), { status: 200 })
    }
    if (rest === '/objects' && init?.method === 'GET') {
      const objects = [...group.objects.entries()].map(([objectKey, obj]) => ({
        objectKey,
        metaNonce: obj.metaNonce,
        metaCiphertext: obj.metaCiphertext,
        complete: obj.complete,
      }))
      return new Response(JSON.stringify({ chunkSize: CHUNK_SIZE, objects }), { status: 200 })
    }
    const initMatch = rest.match(/^\/objects\/([^/]+)\/init$/)
    if (initMatch && init?.method === 'POST') {
      const key = decodeURIComponent(initMatch[1]!)
      const body = JSON.parse(String(init.body)) as { metaNonce: string; metaCiphertext: string }
      let obj = group.objects.get(key)
      if (!obj) {
        obj = {
          metaNonce: body.metaNonce,
          metaCiphertext: body.metaCiphertext,
          complete: false,
          chunks: new Map(),
        }
        group.objects.set(key, obj)
      }
      return new Response(
        JSON.stringify({
          complete: obj.complete,
          received: [...obj.chunks.keys()].map((offset) => offset / CHUNK_SIZE),
          chunkSize: CHUNK_SIZE,
        }),
        { status: 200 },
      )
    }
    const chunkMatch = rest.match(/^\/objects\/([^/]+)\/chunks\/(\d+)$/)
    if (chunkMatch) {
      const key = decodeURIComponent(chunkMatch[1]!)
      const offset = Number(chunkMatch[2]!)
      const obj = group.objects.get(key)
      if (!obj) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          offset: number
          nonce: string
          ciphertext: string
        }
        obj.chunks.set(offset, body)
        return new Response(
          JSON.stringify({
            complete: obj.complete,
            received: [...obj.chunks.keys()].map((off) => off / CHUNK_SIZE),
            chunkSize: CHUNK_SIZE,
          }),
          { status: 200 },
        )
      }
      if (init?.method === 'GET') {
        const chunk = obj.chunks.get(offset)
        if (!chunk) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
        return new Response(JSON.stringify(chunk), { status: 200 })
      }
    }
    const finishMatch = rest.match(/^\/objects\/([^/]+)\/finish$/)
    if (finishMatch && init?.method === 'POST') {
      const key = decodeURIComponent(finishMatch[1]!)
      const obj = group.objects.get(key)
      if (!obj) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
      obj.complete = true
      return new Response(JSON.stringify({ complete: true }), { status: 200 })
    }
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })
  }

  return { fetchImpl: fetchImpl as unknown as typeof fetch, groups }
}

describe('browser E2EE device sync end-to-end', () => {
  it('syncs notes, media blobs, and bidirectional incremental edits between two IndexedDB repositories through an encrypted relay', async () => {
    const relay = createInMemoryRelay('tok-private-123')
    const repoA = createRepository(`sync-a-${crypto.randomUUID()}`, undefined, {
      compactHistory: true,
    })
    const repoB = createRepository(`sync-b-${crypto.randomUUID()}`, undefined, {
      compactHistory: true,
    })

    let snapA = await repoA.load()
    let snapB = await repoB.load()

    // Populate repo A with a deck, a note, and a PNG image attachment
    const deck: Deck = {
      id: 'deck-sync-1',
      name: '跨端同步测试',
      description: '',
      color: 'sage',
      newLimit: 20,
      reviewLimit: 200,
      burySiblings: true,
      leechThreshold: 8,
      desiredRetention: 0.9,
      createdAt: '2026-12-11T00:00:00.000Z',
    }
    const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6])
    const upload: MediaUpload = {
      meta: {
        id: 'media-sync-1',
        name: 'diagram.png',
        type: 'image/png',
        size: imageBytes.byteLength,
        createdAt: '2026-12-11T00:00:00.000Z',
      },
      blob: new Blob([imageBytes], { type: 'image/png' }),
    }
    const libWithNote = saveNote(
      { ...emptyLibrary(), decks: [deck], media: [upload.meta] },
      {
        deckId: deck.id,
        type: 'basic',
        format: 'markdown',
        front: '端到端加密问题',
        back: '',
        tags: ['sync'],
        frontMedia: [],
        backMedia: [upload.meta.id],
      },
    )
    snapA = await repoA.save(libWithNote, snapA.revision, { assets: [upload] })

    const syncA = await createBrowserDeviceSync(
      {
        scope: repoA.scope(),
        current: () => true,
        blockedReason: () => null,
        apply: async (_scope, rev, next, opts) => {
          snapA = await repoA.save(next, rev, { retired: opts.retired, sync: opts.sync })
        },
      },
      repoA,
      relay.fetchImpl,
    )
    const syncB = await createBrowserDeviceSync(
      {
        scope: repoB.scope(),
        current: () => true,
        blockedReason: () => null,
        apply: async (_scope, rev, next, opts) => {
          snapB = await repoB.save(next, rev, { retired: opts.retired, sync: opts.sync })
        },
      },
      repoB,
      relay.fetchImpl,
    )

    // Device A configures relay, checks health, starts sync group, generates v2 invite, and pushes
    await syncA.run({
      type: 'configure',
      relayUrl: 'https://repeaty.krahsu.top',
      accessToken: 'tok-private-123',
    })
    await syncA.run({ type: 'check' })
    expect(syncA.state.value.error).toBeNull()
    await syncA.run({ type: 'start' })
    await syncA.run({ type: 'invite' })
    const inviteJson = syncA.state.value.invite
    expect(inviteJson).toBeTruthy()
    await syncA.run({ type: 'exchange' })
    expect(syncA.state.value.error).toBeNull()

    // Ensure relay only holds opaque ciphertexts (no plaintext leak)
    const relayDump = JSON.stringify([...relay.groups.values()])
    expect(relayDump).not.toContain('端到端加密问题')
    expect(relayDump).not.toContain('diagram.png')

    // Device B joins via invite and exchanges: conflict-free auto-apply is ON by default
    expect(syncB.state.value.autoApply).toBe(true)
    await syncB.run({ type: 'join', invite: inviteJson! })
    await syncB.run({ type: 'exchange' })
    expect(syncB.state.value.error).toBeNull()
    expect(syncB.state.value.pending).toBe(0)
    expect(syncB.state.value.conflicts).toHaveLength(0)
    expect(snapB.library.notes).toHaveLength(1)
    expect(snapB.library.notes[0]!.front).toBe('端到端加密问题')
    const syncedBlob = await repoB.getMedia('media-sync-1')
    expect(syncedBlob).toBeTruthy()
    expect(new Uint8Array(await syncedBlob!.arrayBuffer())).toEqual(imageBytes)

    // Device B edits the note locally -> Device A disables auto-apply and runs manual staging/apply
    await syncA.run({ type: 'setAutoApply', enabled: false })
    expect(syncA.state.value.autoApply).toBe(false)
    const editedOnB = saveNote(
      snapB.library,
      { ...snapB.library.notes[0]!, back: '来自浏览器的补充答案' },
      snapB.library.notes[0]!.id,
    )
    snapB = await repoB.save(editedOnB, snapB.revision)
    await syncB.run({ type: 'exchange' })

    await syncA.run({ type: 'exchange' })
    expect(syncA.state.value.pending).toBeGreaterThan(0)
    expect(syncA.state.value.conflicts).toHaveLength(0)
    expect(syncA.state.value.preview).toBeTruthy()
    expect(snapA.library.notes[0]!.back).toBe('')
    await syncA.run({ type: 'preview' })
    await syncA.run({ type: 'apply' })
    expect(syncA.state.value.error).toBeNull()
    expect(syncA.state.value.pending).toBe(0)
    expect(snapA.library.notes[0]!.back).toBe('来自浏览器的补充答案')

    // Concurrent conflicting edits on A and B -> conflict detected (never auto-applied even on B), resolved with 'remote', synced back
    snapA = await repoA.save(
      saveNote(
        snapA.library,
        { ...snapA.library.notes[0]!, front: 'A 端修改' },
        snapA.library.notes[0]!.id,
      ),
      snapA.revision,
    )
    snapB = await repoB.save(
      saveNote(
        snapB.library,
        { ...snapB.library.notes[0]!, front: 'B 端修改' },
        snapB.library.notes[0]!.id,
      ),
      snapB.revision,
    )
    await syncA.run({ type: 'exchange' })
    await syncB.run({ type: 'exchange' })
    expect(syncB.state.value.conflicts.length).toBeGreaterThan(0)
    expect(snapB.library.notes[0]!.front).toBe('B 端修改')
    const conflictId = syncB.state.value.conflicts[0]!.id
    await syncB.run({ type: 'resolve', id: conflictId, choice: 'remote' })
    await syncB.run({ type: 'apply' })
    expect(snapB.library.notes[0]!.front).toBe('A 端修改')

    // Leaving sync preserves local data and clears group binding
    await syncB.run({ type: 'leave' })
    expect(syncB.state.value.groupId).toBeNull()
    expect(syncB.state.value.enabled).toBe(false)
    expect((await repoB.load()).library.notes).toHaveLength(1)

    await syncA.dispose()
    await syncB.dispose()
    await repoA.close()
    await repoB.close()
  })

  it('stays strictly unavailable when scope belongs to a read-only local workspace trial', async () => {
    const repo = createRepository(`sync-ro-${crypto.randomUUID()}`)
    const controller = await createBrowserDeviceSync(
      {
        scope: 'local:web-workspace:1234',
        current: () => true,
        blockedReason: () => null,
        apply: async () => {},
      },
      repo,
    )
    expect(controller.state.value.available).toBe(false)
    await controller.refresh()
    expect(controller.state.value.available).toBe(false)
    await controller.dispose()
    await repo.close()
  })

  it('re-pushes events idempotently after a dropped relay response without false equivocation', async () => {
    const relay = createInMemoryRelay('retry-token')
    let postEventsCount = 0
    let staleStatusResponses = 2
    const flakyFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/status') && init?.method === 'GET' && staleStatusResponses > 0) {
        staleStatusResponses -= 1
        const match = url.pathname.match(/^\/v1\/groups\/([^/]+)\/status$/)
        return new Response(
          JSON.stringify({
            protocol: PROTOCOL_VERSION,
            groupId: decodeURIComponent(match![1]!),
            receivedClock: {},
          }),
          { status: 200 },
        )
      }
      const isPostEvents = url.pathname.endsWith('/events') && init?.method === 'POST'
      const response = await relay.fetchImpl(input, init)
      if (isPostEvents) {
        postEventsCount += 1
        if (postEventsCount === 1) {
          // Event was already persisted on the relay, but the response was lost in transit.
          throw new TypeError('network reset after server commit')
        }
      }
      return response
    }

    const repo = createRepository(`sync-retry-${crypto.randomUUID()}`)
    const deck: Deck = {
      id: 'deck-retry',
      name: 'Retry Deck',
      description: '',
      color: 'sage',
      newLimit: 20,
      reviewLimit: 100,
      burySiblings: false,
      leechThreshold: 8,
      desiredRetention: 0.9,
      createdAt: '2026-12-11T00:00:00.000Z',
    }
    const initial = await repo.load()
    await repo.save(
      saveNote(
        { ...emptyLibrary(), decks: [deck] },
        {
          deckId: deck.id,
          type: 'basic',
          front: 'Q',
          back: 'A',
          tags: [],
          frontMedia: [],
          backMedia: [],
        },
      ),
      initial.revision,
    )

    const sync = await createBrowserDeviceSync(
      {
        scope: repo.scope(),
        current: () => true,
        blockedReason: () => null,
        apply: async () => {},
      },
      repo,
      flakyFetch,
    )
    await sync.run({
      type: 'configure',
      relayUrl: 'https://relay.example.test',
      accessToken: 'retry-token',
    })
    await sync.run({ type: 'start' })

    // First exchange fails after relay stored event #1; retry must re-encrypt identically and succeed.
    await sync.run({ type: 'exchange' })
    expect(postEventsCount).toBe(1)
    expect(sync.state.value.error).toBeTruthy()

    // Second exchange re-pushes event #1 against the relay that already holds it.
    await sync.run({ type: 'exchange' })
    expect(postEventsCount).toBe(2)
    expect(sync.state.value.error).toBeNull()
    expect(sync.state.value.phase).toBe('idle')

    await sync.dispose()
    await repo.close()
  })

  it('uses navigator.locks per scope to serialize concurrent browser sync requests', async () => {
    const relay = createInMemoryRelay('lock-token')
    const acquired: string[] = []
    let active = 0
    let maxOverlap = 0
    let chain = Promise.resolve()
    const fakeLocks = {
      request: async <T>(name: string, _options: unknown, cb: () => Promise<T>): Promise<T> => {
        const previous = chain
        let release!: () => void
        chain = new Promise<void>((r) => {
          release = r
        })
        await previous
        acquired.push(name)
        active += 1
        maxOverlap = Math.max(maxOverlap, active)
        try {
          return await cb()
        } finally {
          active -= 1
          release()
        }
      },
    }
    const previousDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: fakeLocks,
    })

    const repo = createRepository(`sync-lock-${crypto.randomUUID()}`)
    await repo.load()
    try {
      const sync = await createBrowserDeviceSync(
        {
          scope: repo.scope(),
          current: () => true,
          blockedReason: () => null,
          apply: async () => {},
        },
        repo,
        relay.fetchImpl,
      )
      await sync.run({
        type: 'configure',
        relayUrl: 'https://relay.example.test',
        accessToken: 'lock-token',
      })
      await sync.run({ type: 'start' })
      await sync.run({ type: 'exchange' })
      expect(acquired.every((name) => name === `repeaty-sync:${repo.scope()}`)).toBe(true)
      expect(acquired.length).toBeGreaterThanOrEqual(2)
      expect(maxOverlap).toBe(1)
      await sync.dispose()
    } finally {
      if (previousDescriptor) Object.defineProperty(navigator, 'locks', previousDescriptor)
      else Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'locks')
      await repo.close()
    }
  })

  it('matches Rust RFC 8785 canonical JSON, deterministic nonce, and ciphertext for floats and non-BMP keys', async () => {
    const groupKey = Uint8Array.from({ length: 32 }, (_, i) => i)
    const groupId = '11111111-2222-4333-8444-555555555555'
    const encKey = await deriveEncKey(groupKey, groupId)
    const aad = eventAad(groupId, 'devJCS', 42)

    const payload = {
      '\uE000': 'bmp-private-use',
      '\u{10000}': 'non-bmp-linear-b',
      '\u{1F600}': 'non-bmp-emoji',
      f_small: 0.000005,
      f_e_minus_7: 1e-7,
      f_e_minus_6: 1e-6,
      f_1e16: 1e16,
      f_1e20: 1e20,
      f_1e21: 1e21,
      f_one: 1.0,
      f_neg_zero: -0.0,
      f_sum: 0.1 + 0.2,
    }
    const canonical = canonicalJson(payload)
    const expectedCanonical =
      '{"f_1e16":10000000000000000,"f_1e20":100000000000000000000,"f_1e21":1e+21,"f_e_minus_6":0.000001,"f_e_minus_7":1e-7,"f_neg_zero":0,"f_one":1,"f_small":0.000005,"f_sum":0.30000000000000004,"\u{10000}":"non-bmp-linear-b","\u{1F600}":"non-bmp-emoji","\uE000":"bmp-private-use"}'
    expect(canonical).toBe(expectedCanonical)

    const bytes = new TextEncoder().encode(canonical)
    const sealed = await encryptBytesDeterministic(encKey, aad, bytes)
    expect(sealed.nonce).toBe('cZiDP3O3JzQBuznZ')
    expect(sealed.ciphertext).toBe(
      '1waJ4abaxSwIeNdOP0ZdFA9MCrOPSO5KfeMlogXXembSmVR+iq8/BxnaVAlzxj56e4BK4VI/F+U68ZkkeR+7CXaLR4a3bxxvdF5g1TIrB7D6G+15ciFCN0XWTDONWrRQ/V36070OjhcBPwEmt8LTuFty/UyDXmU9DDHRBCcaj/z0sRRuvUL2UOq11yug86LMMdaio88IgdGH0SnG8hkGHtJYmH7Ew+3r43U9KYwYg8i9oHgTXGxex81+p33yZjKMQvCuwIf0egHEkpmYFB6JLYZDwpWDhYVY4yiApocrAyC+awtBz0jQ9nnbef9xzpD7EUpQ6YUmfYRvmhffcT/pu5ot4kg9rH2IU/VN5EezfSYP9caRWA==',
    )
    expect(await decryptBytes(encKey, aad, sealed.nonce, sealed.ciphertext)).toEqual(bytes)
    expect(() => canonicalJson(Number.NaN)).toThrow('sync-invalid-data')
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow('sync-invalid-data')
  })

  it('enforces aligned 4 MiB split, 10 MiB event cap, and 8 MiB list batch limits in sync-journal', () => {
    expect(SYNC_EVENT_SPLIT_TARGET_BYTES).toBe(4 * 1024 * 1024)
    expect(SYNC_EVENT_MAX_PLAINTEXT_BYTES).toBe(10 * 1024 * 1024)
    expect(SYNC_LIST_BATCH_MAX_BYTES).toBe(8 * 1024 * 1024)

    const big = 'a'.repeat(1_500_000)
    const changes = Array.from({ length: 4 }, (_, i) => ({
      store: 'values:plugin:sample',
      id: `k-${i}`,
      before: null,
      after: big,
      position: 0,
    }))
    const chunks = splitBaselineChanges(changes)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toHaveLength(2)
    expect(chunks[1]).toHaveLength(2)

    const groupId = '11111111-2222-4333-8444-555555555555'
    expect(() =>
      buildLocalEvent(groupId, 'dev1', {}, [
        {
          store: 'values:plugin:sample',
          id: 'too-large',
          before: null,
          after: 'b'.repeat(SYNC_EVENT_MAX_PLAINTEXT_BYTES + 1024),
        },
      ]),
    ).toThrow('sync-event-limit')

    const ev1 = buildLocalEvent(groupId, 'dev1', {}, chunks[0]!).event
    const ev2 = buildLocalEvent(groupId, 'dev1', { dev1: 1 }, chunks[1]!).event
    const ev3 = buildLocalEvent(groupId, 'dev1', { dev1: 2 }, chunks[0]!).event
    // 3 * ~3 MiB = ~9 MiB > 8 MiB list cap -> first batch must hold 2 events
    expect(selectSyncEventsBatch([ev1, ev2, ev3], 128)).toHaveLength(2)
    // Single 9 MiB event still returned (always at least 1 event)
    const evNineMib = buildLocalEvent(groupId, 'dev1', { dev1: 3 }, [
      {
        store: 'values:plugin:sample',
        id: 'nine',
        before: null,
        after: 'c'.repeat(9 * 1024 * 1024),
      },
    ]).event
    expect(selectSyncEventsBatch([evNineMib], 128)).toHaveLength(1)
  })

  it('never leaks stored Bearer token on check to a different relay URL and clears token on origin change', async () => {
    const observedAuthByOrigin: Array<{ origin: string; auth: string | null }> = []
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      observedAuthByOrigin.push({ origin: url.origin, auth: headers.get('Authorization') })
      return new Response(JSON.stringify({ protocol: PROTOCOL_VERSION, status: 'ok' }), {
        status: 200,
      })
    }

    const repo = createRepository(`sync-tok-leak-${crypto.randomUUID()}`)
    await repo.load()
    const sync = await createBrowserDeviceSync(
      {
        scope: repo.scope(),
        current: () => true,
        blockedReason: () => null,
        apply: async () => {},
      },
      repo,
      fetchImpl as unknown as typeof fetch,
    )
    await sync.run({
      type: 'configure',
      relayUrl: 'https://relay-a.example.com',
      accessToken: 'relay-a-secret',
    })
    await sync.run({ type: 'start' })
    expect(sync.state.value.hasAccessToken).toBe(true)

    // Checking the SAME URL reuses stored token
    await sync.run({ type: 'check', relayUrl: 'https://relay-a.example.com/' })
    expect(observedAuthByOrigin.at(-1)).toEqual({
      origin: 'https://relay-a.example.com',
      auth: 'Bearer relay-a-secret',
    })

    // Checking with clearAccessToken does NOT send stored token
    await sync.run({
      type: 'check',
      relayUrl: 'https://relay-a.example.com',
      clearAccessToken: true,
    })
    expect(observedAuthByOrigin.at(-1)).toEqual({
      origin: 'https://relay-a.example.com',
      auth: null,
    })

    // Checking a DIFFERENT relay URL must NEVER send stored token
    await sync.run({ type: 'check', relayUrl: 'https://attacker.example.com' })
    expect(observedAuthByOrigin.at(-1)).toEqual({
      origin: 'https://attacker.example.com',
      auth: null,
    })

    // Updating path on SAME origin preserves stored token
    await sync.run({ type: 'configure', relayUrl: 'https://relay-a.example.com/subpath' })
    expect(sync.state.value.hasAccessToken).toBe(true)

    // Changing relayUrl to a DIFFERENT origin without explicit accessToken clears stored token
    await sync.run({ type: 'configure', relayUrl: 'https://relay-b.example.com' })
    expect(sync.state.value.hasAccessToken).toBe(false)
    await sync.run({ type: 'check' })
    expect(observedAuthByOrigin.at(-1)).toEqual({
      origin: 'https://relay-b.example.com',
      auth: null,
    })

    await sync.dispose()
    await repo.close()
  })

  it('rejects join when already grouped (even same groupId), runs leave DB-first, and rolls back start/join on saveGroup failure', async () => {
    const relay = createInMemoryRelay('tok')
    const repo = createRepository(`sync-atomic-${crypto.randomUUID()}`)
    await repo.load()

    const sync = await createBrowserDeviceSync(
      {
        scope: repo.scope(),
        current: () => true,
        blockedReason: () => null,
        apply: async () => {},
      },
      repo,
      relay.fetchImpl,
    )
    await sync.run({
      type: 'configure',
      relayUrl: 'https://relay.example.test',
      accessToken: 'tok',
    })
    await sync.run({ type: 'start' })
    await sync.run({ type: 'invite' })
    const sameGroupInvite = sync.state.value.invite!
    expect(sameGroupInvite).toBeTruthy()

    // Joining ANY group (even the SAME groupId) must fail with sync-already-grouped
    await sync.run({ type: 'join', invite: sameGroupInvite })
    expect(sync.state.value.error).toContain('已加入其他同步组')

    const parsed = JSON.parse(sameGroupInvite) as Record<string, unknown>
    const otherGroupInvite = JSON.stringify({ ...parsed, groupId: crypto.randomUUID() })
    await sync.run({ type: 'join', invite: otherGroupInvite })
    expect(sync.state.value.error).toContain('已加入其他同步组')

    // Verify leave runs repository.syncRequest('leave') BEFORE deleteSyncConfig
    const order: string[] = []
    const origSyncReq = repo.syncRequest.bind(repo)
    const origDelCfg = repo.deleteSyncConfig.bind(repo)
    const origWriteCfg = repo.writeSyncConfig.bind(repo)
    const leaveSpy = vi.spyOn(repo, 'syncRequest').mockImplementation(async (method, payload) => {
      if (method === 'leave') order.push('db:leave')
      return origSyncReq(method, payload)
    })
    const delSpy = vi.spyOn(repo, 'deleteSyncConfig').mockImplementation(async (key) => {
      order.push(`cfg:delete:${key}`)
      return origDelCfg(key)
    })
    await sync.run({ type: 'leave' })
    expect(order[0]).toBe('db:leave')
    expect(order[1]).toMatch(/^cfg:delete:/)
    leaveSpy.mockRestore()
    delSpy.mockRestore()

    // Now ungrouped: inject writeSyncConfig failure on start -> workspace DB must roll back to ungrouped!
    const writeFailSpy = vi
      .spyOn(repo, 'writeSyncConfig')
      .mockRejectedValueOnce(new Error('quota-exceeded'))
    await sync.run({ type: 'start' })
    expect(sync.state.value.error).toBeTruthy()
    const journalAfterStartFail = (await repo.syncRequest('journal/status')) as {
      groupId: string | null
    }
    expect(journalAfterStartFail.groupId).toBeNull()
    writeFailSpy.mockRestore()

    // Inject writeSyncConfig failure on join -> workspace DB must roll back to ungrouped!
    const writeFailJoinSpy = vi
      .spyOn(repo, 'writeSyncConfig')
      .mockRejectedValueOnce(new Error('quota-exceeded'))
    await sync.run({ type: 'join', invite: otherGroupInvite })
    expect(sync.state.value.error).toBeTruthy()
    const journalAfterJoinFail = (await repo.syncRequest('journal/status')) as {
      groupId: string | null
    }
    expect(journalAfterJoinFail.groupId).toBeNull()
    writeFailJoinSpy.mockRestore()

    // Restore original writeSyncConfig and verify clean join succeeds
    vi.spyOn(repo, 'writeSyncConfig').mockImplementation(origWriteCfg)
    await sync.run({ type: 'join', invite: otherGroupInvite })
    expect(sync.state.value.error).toBeNull()
    expect(sync.state.value.groupId).toBeTruthy()

    await sync.dispose()
    await repo.close()
  })

  it('aligns ObjectMeta size limits and text/* UTF-8 validation with desktop workspace-store', () => {
    const hash = 'a'.repeat(64)
    expect(
      parseObjectMeta({
        kind: 'document',
        id: hash,
        mime: 'text/markdown',
        hash,
        size: 2 * 1024 * 1024,
      }).size,
    ).toBe(2 * 1024 * 1024)
    expect(() =>
      parseObjectMeta({
        kind: 'document',
        id: hash,
        mime: 'text/markdown',
        hash,
        size: 2 * 1024 * 1024 + 1,
      }),
    ).toThrow('sync-invalid-object')

    expect(() =>
      parseObjectMeta({
        kind: 'media',
        id: 'x'.repeat(151),
        mime: 'image/png',
        hash,
        size: 16,
      }),
    ).toThrow('sync-invalid-object')
    expect(() =>
      parseObjectMeta({
        kind: 'media',
        id: 'txt-too-big',
        mime: 'text/plain',
        hash,
        size: 1024 * 1024 + 1,
      }),
    ).toThrow('sync-invalid-object')
    expect(() =>
      parseObjectMeta({
        kind: 'media',
        id: 'img-too-big',
        mime: 'image/png',
        hash,
        size: 10 * 1024 * 1024 + 1,
      }),
    ).toThrow('sync-invalid-object')
    expect(
      parseObjectMeta({
        kind: 'media',
        id: 'pdf-ok',
        mime: 'application/pdf',
        hash,
        size: 64 * 1024 * 1024,
      }).size,
    ).toBe(64 * 1024 * 1024)

    const textMeta = parseObjectMeta({
      kind: 'media',
      id: 'txt-ok',
      mime: 'text/plain',
      hash,
      size: 3,
    })
    expect(() => validateObjectContent(textMeta, new Uint8Array([0x61, 0x62, 0x63]))).not.toThrow()
    expect(() => validateObjectContent(textMeta, new Uint8Array([0xff, 0xfe, 0xfd]))).toThrow(
      'sync-invalid-object',
    )
    expect(() => validateObjectContent(textMeta, new Uint8Array([0x61]))).toThrow(
      'sync-hash-mismatch',
    )
    const binMeta = parseObjectMeta({
      kind: 'media',
      id: 'bin-ok',
      mime: 'application/octet-stream',
      hash,
      size: 3,
    })
    expect(() => validateObjectContent(binMeta, new Uint8Array([0xff, 0xfe, 0xfd]))).not.toThrow()
  })
})
