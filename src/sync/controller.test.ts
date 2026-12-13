import { expect, it, vi } from 'vitest'
import { emptyLibrary } from '../core/model'
import { fixture } from '../core/test-fixtures'
import { snapshotFromLibrary } from './projection'
import { createSyncController, syncErrorMessage, type SyncRequest } from './controller'
import type { SyncClock, SyncEvent, SyncSnapshot } from './protocol'

const group = 'group-one'
const relayUrl = 'https://relay.example.com'
const event = (
  sequence: number,
  before: unknown = null,
  after: unknown = `value-${sequence}`,
  deviceId = 'other',
): SyncEvent => ({
  protocol: 1,
  groupId: group,
  deviceId,
  id: `${deviceId}:${sequence}`,
  sequence,
  clock: { [deviceId]: sequence - 1 },
  changes: [{ store: 'values:plugin:reader', id: `key-${sequence}`, before, after }],
})

function harness(pending: SyncEvent[] = []) {
  let revision = 4,
    clock: SyncClock = {},
    source: SyncSnapshot = snapshotFromLibrary(emptyLibrary())
  let blocked: string | null = null,
    current = true
  const transport = {
    protocol: 2,
    mode: 'public-relay' as const,
    deviceId: 'this-device',
    enabled: true,
    paused: false,
    group: group as string | null,
    relayUrl: relayUrl as string | null,
    hasAccessToken: false,
    errors: [] as string[],
  }
  const request = vi.fn<SyncRequest>(async (method, payload) => {
    if (method === 'status')
      return {
        transport,
        journal: { groupId: transport.group, clock, receivedClock: {}, pending: pending.length },
      }
    if (method === 'snapshot')
      return {
        snapshot: source,
        status: { groupId: transport.group, clock, pending: pending.length },
        revision,
      }
    if (method === 'journal/status')
      return { groupId: transport.group, clock, pending: pending.length, receivedClock: {} }
    if (method === 'journal/list') {
      const args = payload as { clock: SyncClock; limit: number }
      return pending
        .filter((entry) => entry.sequence > (args.clock[entry.deviceId] ?? 0))
        .slice(0, args.limit)
    }
    if (method === 'objects/info') return { objects: [], chunkSize: 262144 }
    if (method === 'cancel' || method === 'deactivate') return null
    throw new Error(`unexpected:${method}`)
  })
  const apply = vi.fn(async () => {})
  const controller = createSyncController({
    scope: 'library-one',
    current: () => current,
    blockedReason: () => blocked,
    request,
    apply,
  })
  return {
    controller,
    request,
    apply,
    transport,
    setRevision: (value: number) => {
      revision = value
    },
    setSnapshot: (value: SyncSnapshot) => {
      source = value
    },
    setBlocked: (value: string | null) => {
      blocked = value
    },
    setCurrent: (value: boolean) => {
      current = value
    },
    setClock: (value: SyncClock) => {
      clock = value
    },
  }
}

it('previews all pages without applying or advancing the journal clock, then commits explicitly', async () => {
  const test = harness(Array.from({ length: 130 }, (_, index) => event(index + 1)))
  await test.controller.run({ type: 'refresh' })
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.preview).toEqual({ changes: 130, events: 130 })
  expect(test.apply).not.toHaveBeenCalled()
  expect(test.request.mock.calls.filter(([method]) => method === 'journal/list')).toHaveLength(3)
  await test.controller.run({ type: 'apply' })
  expect(test.apply).toHaveBeenCalledOnce()
  const args = test.apply.mock.calls[0] as unknown as [
    string,
    number,
    unknown,
    {
      sync: {
        expectedClock: SyncClock
        clock: SyncClock
        appliedIds: string[]
        values: unknown
        retiredMedia: unknown
      }
    },
  ]
  expect(args[0]).toBe('library-one')
  expect(args[1]).toBe(4)
  expect(args[3].sync.expectedClock).toEqual({})
  expect(args[3].sync.clock).toEqual({ other: 130 })
  expect(args[3].sync.appliedIds).toHaveLength(130)
  expect(args[3].sync.retiredMedia).toEqual({})
  expect(test.request.mock.calls.some(([method]) => method === 'journal/receive')).toBe(false)
})

it('keeps unresolved data and a selected choice until the explicit apply transaction', async () => {
  const test = harness([event(1, 'original', 'remote')])
  const snapshot = snapshotFromLibrary(emptyLibrary())
  snapshot.values['plugin:reader'] = { 'key-1': { value: 'local', position: 0 } }
  test.setSnapshot(snapshot)
  await test.controller.run({ type: 'refresh' })
  await test.controller.run({ type: 'preview' })
  const conflict = test.controller.state.value.conflicts[0]!
  expect(test.controller.state.value.preview).toBeNull()
  await test.controller.run({ type: 'apply' })
  expect(test.apply).not.toHaveBeenCalled()
  await test.controller.run({ type: 'resolve', id: conflict.id, choice: 'remote' })
  expect(test.controller.state.value.conflicts).toEqual([])
  expect(test.controller.state.value.preview?.events).toBe(1)
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.conflicts).toEqual([])
  expect(test.apply).not.toHaveBeenCalled()
  await test.controller.run({ type: 'apply' })
  const options = (test.apply.mock.calls[0] as unknown as unknown[])[3] as {
    sync: { values: unknown; resolutions: unknown[] }
  }
  expect(options.sync.values).toEqual({ 'plugin:reader': { 'key-1': 'remote' } })
  expect(options.sync.resolutions.length).toBeGreaterThan(0)
})

it('drops outdated conflict choices when a fresh preview has different local content', async () => {
  const test = harness([event(1, 'original', 'remote')])
  const source = snapshotFromLibrary(emptyLibrary())
  source.values['plugin:reader'] = { 'key-1': { value: 'local', position: 0 } }
  test.setSnapshot(source)
  await test.controller.run({ type: 'preview' })
  const conflict = test.controller.state.value.conflicts[0]!
  expect(conflict.label).toBe('key-1')
  await test.controller.run({ type: 'resolve', id: conflict.id, choice: 'remote' })
  source.values['plugin:reader']!['key-1']!.value = 'new local edit'
  test.setRevision(5)
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.error).toBeNull()
  expect(test.controller.state.value.conflicts[0]?.id).not.toBe(conflict.id)
  expect(test.controller.state.value.conflicts[0]?.local).toBe('new local edit')
  expect(test.apply).not.toHaveBeenCalled()
})

it('allows choosing concurrent conflicts in reverse order when an earlier choice changes a later conflict', async () => {
  const first = event(1, 'original', 'remote one')
  const second = {
    ...event(1, 'original', 'remote two'),
    deviceId: 'third',
    id: 'third:1',
    clock: { third: 0 },
  }
  const test = harness([first, second])
  const source = snapshotFromLibrary(emptyLibrary())
  source.values['plugin:reader'] = { 'key-1': { value: 'local', position: 0 } }
  test.setSnapshot(source)
  await test.controller.run({ type: 'preview' })
  const initial = [...test.controller.state.value.conflicts]
  expect(initial).toHaveLength(2)
  await test.controller.run({ type: 'resolve', id: initial[1]!.id, choice: 'remote' })
  await test.controller.run({ type: 'resolve', id: initial[0]!.id, choice: 'remote' })
  expect(test.controller.state.value.error).toBeNull()
  expect(test.controller.state.value.conflicts).toHaveLength(1)
  expect(test.controller.state.value.conflicts[0]!.local).toBe('remote one')
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.error).toBeNull()
  await test.controller.run({
    type: 'resolve',
    id: test.controller.state.value.conflicts[0]!.id,
    choice: 'remote',
  })
  expect(test.controller.state.value.preview?.events).toBe(2)
  expect(test.apply).not.toHaveBeenCalled()
})

it('does not keep an earlier success message when a new action fails', async () => {
  const test = harness([event(1)])
  await test.controller.run({ type: 'preview' })
  await test.controller.run({ type: 'apply' })
  expect(test.controller.state.value.message).toBe('同步更新已合入学习库。')
  test.request.mockRejectedValue(new Error('sync-batch-limit'))
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.message).toBeNull()
  expect(test.controller.state.value.error).toContain('本次未合入')
})

it('labels note conflicts with a readable question and unwraps the versions for display', async () => {
  const library = fixture({ front: '**植物**如何感知<span>光照</span>？' })
  const note = library.notes[0]!
  const pending = event(1)
  pending.changes = JSON.parse(
    JSON.stringify([
      {
        store: 'notes',
        id: note.id,
        before: { ...note, front: 'Original question' },
        after: { ...note, front: 'Remote question' },
      },
    ]),
  )
  const test = harness([pending])
  test.setSnapshot(snapshotFromLibrary(library))
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.conflicts[0]).toMatchObject({
    recordId: note.id,
    label: '植物如何感知光照？',
    fields: ['front'],
    local: '**植物**如何感知<span>光照</span>？',
    remote: 'Remote question',
  })
})

it('rechecks study state, revision and clock at the apply boundary', async () => {
  const test = harness([event(1)])
  await test.controller.run({ type: 'preview' })
  test.setBlocked('editing')
  await test.controller.run({ type: 'apply' })
  expect(test.apply).not.toHaveBeenCalled()
  test.setBlocked(null)
  test.setRevision(5)
  await test.controller.run({ type: 'apply' })
  expect(test.apply).not.toHaveBeenCalled()
  expect(test.controller.state.value.error).toContain('重新预览')
  expect(test.controller.state.value.preview).toBeNull()
  await test.controller.run({ type: 'preview' })
  test.setClock({ new: 1 })
  await test.controller.run({ type: 'apply' })
  expect(test.apply).not.toHaveBeenCalled()
})

it('can preview an offline backlog larger than 2048 events without silently truncating it', async () => {
  const test = harness(Array.from({ length: 2049 }, (_, index) => event(index + 1)))
  await test.controller.run({ type: 'preview' })
  expect(test.controller.state.value.error).toBeNull()
  expect(test.controller.state.value.preview?.events).toBe(2049)
  expect(test.apply).not.toHaveBeenCalled()
})

it('rejects a preview when the group changes without a library revision change', async () => {
  const test = harness([event(1)]),
    original = test.request.getMockImplementation()!
  await test.controller.run({ type: 'preview' })
  test.request.mockImplementation(async (method, payload) => {
    const result = await original(method, payload)
    return method === 'snapshot'
      ? { ...(result as object), status: { groupId: 'new-group', clock: {}, pending: 1 } }
      : result
  })
  await test.controller.run({ type: 'apply' })
  expect(test.apply).not.toHaveBeenCalled()
  expect(test.controller.state.value.preview).toBeNull()
  expect(test.controller.state.value.error).toContain('重新预览')
})

it('does not cancel a transaction that has entered the commit boundary', async () => {
  const test = harness([event(1)])
  let finish!: () => void
  test.apply.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  await test.controller.run({ type: 'preview' })
  const applying = test.controller.run({ type: 'apply' })
  await vi.waitFor(() => expect(test.apply).toHaveBeenCalledOnce())
  await test.controller.run({ type: 'cancel' })
  expect(test.request.mock.calls.some(([method]) => method === 'cancel')).toBe(false)
  expect(test.controller.state.value.message).toContain('正在提交合入')
  finish()
  await applying
  expect(test.controller.state.value.message).toBe('同步更新已合入学习库。')
})

it('clears invitations, relay state, and previews when leaving without replacing learning data', async () => {
  const test = harness([event(1)]),
    original = test.request.getMockImplementation()!
  let left = false
  test.request.mockImplementation(async (method, payload) => {
    if (method === 'leave') {
      left = true
      return null
    }
    if (method === 'invite')
      return {
        version: 2,
        groupId: group,
        relayUrl,
        groupKey: 'k'.repeat(43),
      }
    if (method === 'status' && left)
      return {
        transport: {
          ...test.transport,
          group: null,
          enabled: false,
          relayUrl: null,
          hasAccessToken: false,
        },
        journal: { groupId: null, clock: {}, pending: 0, receivedClock: {} },
      }
    return original(method, payload)
  })
  await test.controller.run({ type: 'preview' })
  await test.controller.run({ type: 'invite' })
  expect(test.controller.state.value.invite).not.toBeNull()
  await test.controller.run({ type: 'leave' })
  expect(test.controller.state.value.invite).toBeNull()
  expect(test.controller.state.value.preview).toBeNull()
  expect(test.controller.state.value.groupId).toBeNull()
  expect(test.controller.state.value.relayUrl).toBe('')
  expect(test.controller.state.value.hasAccessToken).toBe(false)
  expect(test.apply).not.toHaveBeenCalled()
})

it('does not revive historical transport errors and clears old invitations if the group changes', async () => {
  const test = harness([event(1)]),
    original = test.request.getMockImplementation()!
  let nextGroup = group
  test.request.mockImplementation(async (method, payload) => {
    if (method === 'invite')
      return {
        version: 2,
        groupId: group,
        relayUrl,
        groupKey: 'k'.repeat(43),
      }
    if (method === 'status')
      return {
        transport: { ...test.transport, group: nextGroup, errors: ['sync-disconnected'] },
        journal: { groupId: nextGroup, clock: {}, pending: 1, receivedClock: {} },
      }
    return original(method, payload)
  })
  await test.controller.run({ type: 'refresh' })
  expect(test.controller.state.value.error).toBeNull()
  await test.controller.run({ type: 'preview' })
  await test.controller.run({ type: 'invite' })
  nextGroup = 'replacement-group'
  await test.controller.refresh()
  expect(test.controller.state.value.invite).toBeNull()
  expect(test.controller.state.value.preview).toBeNull()
  expect(test.controller.state.value.error).toBeNull()
})

it('exchanges events and resumable chunked objects bidirectionally through the public relay', async () => {
  const localEvent = event(1, null, 'local-change', 'this-device')
  const remoteEvent = event(1, null, 'remote-change', 'other')
  const test = harness([localEvent])
  const original = test.request.getMockImplementation()!
  const localObject = {
    kind: 'media' as const,
    id: 'local-attachment',
    mime: 'application/pdf',
    hash: 'a'.repeat(64),
    size: 262144 * 2 + 5,
  }
  const remoteObject = {
    kind: 'media' as const,
    id: 'remote-attachment',
    mime: 'image/png',
    hash: 'c'.repeat(64),
    size: 262144 + 12,
  }
  const incompleteRemoteObject = {
    kind: 'media' as const,
    id: 'incomplete-attachment',
    mime: 'image/png',
    hash: 'd'.repeat(64),
    size: 128,
  }
  const pushedEventIds: string[] = []
  const pushedChunkOffsets: number[] = []
  const pulledEventIds: string[] = []
  const pulledChunkOffsets: number[] = []
  const finishedLocalIds: string[] = []
  let pulledOnce = false

  test.request.mockImplementation(async (method, payload) => {
    if (method === 'relay/status') return { groupId: group, receivedClock: {} }
    if (method === 'relay/events/push') {
      const batch = (payload as { events: SyncEvent[] }).events
      pushedEventIds.push(...batch.map((entry) => entry.id))
      return { receivedClock: { 'this-device': 1 } }
    }
    if (method === 'objects/info') {
      const args = payload as { object?: typeof remoteObject }
      if (!args.object) return { objects: [localObject], chunkSize: 262144 }
      expect(args.object).toEqual(remoteObject)
      return { complete: false, received: [0], chunkSize: 262144 }
    }
    if (method === 'relay/objects/init') {
      expect((payload as { object: typeof localObject }).object).toEqual(localObject)
      return { complete: false, received: [1], chunkSize: 262144 }
    }
    if (method === 'objects/read') {
      const offset = (payload as { offset: number }).offset
      return { offset, data: 'eA==', chunkHash: 'b'.repeat(64) }
    }
    if (method === 'relay/objects/write') {
      pushedChunkOffsets.push((payload as { offset: number }).offset)
      return { complete: false, received: [0, 1, 2], chunkSize: 262144 }
    }
    if (method === 'relay/objects/finish') return { complete: true }
    if (method === 'relay/events/pull') {
      if (pulledOnce) return []
      pulledOnce = true
      return [remoteEvent]
    }
    if (method === 'journal/receive') {
      pulledEventIds.push(...(payload as { events: SyncEvent[] }).events.map((entry) => entry.id))
      return { receivedClock: { other: 1 } }
    }
    if (method === 'relay/objects/list')
      return {
        chunkSize: 262144,
        objects: [
          { ...remoteObject, complete: true },
          { ...incompleteRemoteObject, complete: false },
        ],
      }
    if (method === 'relay/objects/read') {
      const offset = (payload as { offset: number }).offset
      return { offset, data: 'eQ==', chunkHash: 'e'.repeat(64) }
    }
    if (method === 'objects/write') {
      pulledChunkOffsets.push((payload as { offset: number }).offset)
      return { complete: false, received: [0, 1], chunkSize: 262144 }
    }
    if (method === 'objects/finish') {
      finishedLocalIds.push((payload as { object: { id: string } }).object.id)
      return { complete: true }
    }
    return original(method, payload)
  })

  await test.controller.run({ type: 'exchange' })
  expect(test.controller.state.value.error).toBeNull()
  expect(pushedEventIds).toEqual(['this-device:1'])
  expect(pushedChunkOffsets).toEqual([0, 524288])
  expect(pulledEventIds).toEqual(['other:1'])
  expect(pulledChunkOffsets).toEqual([262144])
  expect(finishedLocalIds).toEqual(['remote-attachment'])
  expect(test.apply).not.toHaveBeenCalled()
  expect(test.controller.state.value.preview).toBeNull()
})

it('rejects relay exchange when relay URL is missing, sync is paused, or sync is disabled', async () => {
  const test = harness()
  test.transport.relayUrl = null
  await test.controller.run({ type: 'exchange' })
  expect(test.controller.state.value.error).toBe(syncErrorMessage('sync-relay-required'))

  test.transport.relayUrl = relayUrl
  test.transport.paused = true
  await test.controller.run({ type: 'exchange' })
  expect(test.controller.state.value.error).toBe(syncErrorMessage('sync-paused'))

  test.transport.paused = false
  test.transport.enabled = false
  await test.controller.run({ type: 'exchange' })
  expect(test.controller.state.value.error).toBe(syncErrorMessage('sync-not-enabled'))
})

it('stages relay config before group creation, configures and clears token on active groups, and checks relay health', async () => {
  const test = harness()
  test.transport.group = null
  test.transport.enabled = false
  test.transport.relayUrl = null
  const original = test.request.getMockImplementation()!
  test.request.mockImplementation(async (method, payload) => {
    if (method === 'start') {
      const args = payload as { groupId: string; relayUrl?: string; accessToken?: string }
      test.transport.group = args.groupId
      test.transport.enabled = true
      test.transport.relayUrl = args.relayUrl ?? null
      test.transport.hasAccessToken = Boolean(args.accessToken)
      return test.transport
    }
    if (method === 'configure') {
      const args = payload as {
        relayUrl: string
        accessToken?: string
        clearAccessToken?: boolean
      }
      test.transport.relayUrl = args.relayUrl
      if (args.clearAccessToken) test.transport.hasAccessToken = false
      else if (args.accessToken) test.transport.hasAccessToken = true
      return test.transport
    }
    if (method === 'check') return { protocol: 2, status: 'ok' }
    return original(method, payload)
  })

  await test.controller.run({ type: 'refresh' })
  await test.controller.run({
    type: 'configure',
    relayUrl: 'http://relay.example.com',
  })
  expect(test.controller.state.value.error).toBe(syncErrorMessage('sync-invalid-relay-url'))

  await test.controller.run({
    type: 'configure',
    relayUrl: 'https://relay.example.com',
    accessToken: 'secret-bearer-token',
  })
  expect(test.controller.state.value.error).toBeNull()
  expect(test.controller.state.value.relayUrl).toBe('https://relay.example.com')
  expect(test.controller.state.value.hasAccessToken).toBe(true)
  expect(JSON.stringify(test.controller.state.value)).not.toContain('secret-bearer-token')

  await test.controller.run({ type: 'check' })
  expect(test.request).toHaveBeenCalledWith('check', {
    relayUrl: 'https://relay.example.com',
    accessToken: 'secret-bearer-token',
  })
  expect(test.controller.state.value.message).toContain('中继连接正常')

  await test.controller.run({ type: 'start' })
  expect(test.request).toHaveBeenCalledWith(
    'start',
    expect.objectContaining({
      relayUrl: 'https://relay.example.com',
      accessToken: 'secret-bearer-token',
    }),
  )
  expect(test.controller.state.value.enabled).toBe(true)
  expect(test.controller.state.value.hasAccessToken).toBe(true)

  await test.controller.run({
    type: 'configure',
    relayUrl: 'https://relay-2.example.com',
    clearAccessToken: true,
  })
  expect(test.request).toHaveBeenCalledWith('configure', {
    relayUrl: 'https://relay-2.example.com',
    clearAccessToken: true,
  })
  expect(test.controller.state.value.relayUrl).toBe('https://relay-2.example.com')
  expect(test.controller.state.value.hasAccessToken).toBe(false)
})

it('joins directly via v2 invitation and keeps invitation secrets and relay URLs out of errors and diagnostics', async () => {
  const test = harness()
  const original = test.request.getMockImplementation()!
  test.request.mockImplementation(async (method, payload) => {
    if (method === 'join') return test.transport
    if (method === 'diagnostics')
      return {
        protocol: 2,
        mode: 'public-relay',
        enabled: true,
        paused: false,
        relayConfigured: true,
        hasAccessToken: true,
        errors: ['sync-rate-limited'],
      }
    return original(method, payload)
  })

  await test.controller.run({
    type: 'join',
    invite: JSON.stringify({
      version: 2,
      groupId: group,
      relayUrl,
      groupKey: 'private-group-key-material',
      accessToken: 'private-access-token',
    }),
  })
  expect(test.request).toHaveBeenCalledWith('join', {
    invitation: {
      version: 2,
      groupId: group,
      relayUrl,
      groupKey: 'private-group-key-material',
      accessToken: 'private-access-token',
    },
  })
  expect(JSON.stringify(test.controller.state.value)).not.toContain('private-group-key-material')
  expect(JSON.stringify(test.controller.state.value)).not.toContain('private-access-token')

  await test.controller.run({ type: 'diagnostics' })
  expect(test.controller.state.value.message).toContain('同步诊断完成')
  expect(test.controller.state.value.message).not.toContain('{')
  expect(test.controller.state.value.message).not.toContain(relayUrl)
  expect(test.controller.state.value.diagnostics).toMatchObject({
    protocol: 2,
    mode: 'public-relay',
    enabled: true,
    paused: false,
    relayConfigured: true,
    hasAccessToken: true,
    issues: [syncErrorMessage('sync-rate-limited')],
  })
  const report = JSON.parse(test.controller.state.value.diagnostics!.rawJson)
  expect(report).toEqual({
    protocol: 2,
    mode: 'public-relay',
    enabled: true,
    paused: false,
    relayConfigured: true,
    hasAccessToken: true,
    issues: [syncErrorMessage('sync-rate-limited')],
  })
  expect(test.controller.state.value.diagnostics!.rawJson).not.toContain(relayUrl)
  expect(test.controller.state.value.diagnostics!.rawJson).not.toContain(
    'private-group-key-material',
  )
  expect(test.controller.state.value.diagnostics!.rawJson).not.toContain('private-access-token')

  test.request.mockImplementation(async () => {
    throw new Error('private-secret-from-relay-transport')
  })
  await test.controller.run({ type: 'invite' })
  expect(test.controller.state.value.error).not.toContain('private-secret')
})

it('translates all public relay error codes cleanly and redacts unknown messages', () => {
  for (const code of [
    'sync-relay-required',
    'sync-invalid-relay-url',
    'sync-invalid-token',
    'sync-relay-unavailable',
    'sync-rate-limited',
    'sync-decryption-failed',
    'sync-equivocation',
    'sync-crypto-error',
    'sync-storage-error',
    'sync-wrong-group',
    'sync-authentication-failed',
  ]) {
    const message = syncErrorMessage(code)
    expect(message).not.toBe(syncErrorMessage('unknown-code'))
    expect(message).not.toContain(code)
  }
  expect(syncErrorMessage('leaked-token=abc123')).not.toContain('abc123')
})

it('invalidates in-flight replies on cancellation and disposes native resources once', async () => {
  const test = harness()
  const original = test.request.getMockImplementation()!
  let complete!: (value: unknown) => void
  test.request.mockImplementation((method, payload) =>
    method === 'status'
      ? new Promise((resolve) => {
          complete = resolve
        })
      : original(method, payload),
  )
  const reading = test.controller.run({ type: 'refresh' })
  await test.controller.run({ type: 'cancel' })
  complete({ transport: test.transport, journal: { groupId: 'stale', clock: {}, pending: 5 } })
  await reading
  expect(test.controller.state.value.groupId).toBeNull()
  expect(test.controller.state.value.pending).toBe(0)
  await Promise.all([test.controller.dispose(), test.controller.dispose()])
  expect(test.request.mock.calls.filter(([method]) => method === 'deactivate')).toHaveLength(1)
  expect(test.controller.state.value.available).toBe(false)
})

it('drains a cancelled in-flight task and an active refresh before executing the next command (R8)', async () => {
  const test = harness()
  const original = test.request.getMockImplementation()!
  const calls: string[] = []
  let finishFirstStatus!: (value: unknown) => void
  let finishRefreshStatus!: (value: unknown) => void
  let statusCall = 0
  test.request.mockImplementation((method, payload) => {
    calls.push(method)
    if (method === 'status') {
      statusCall += 1
      if (statusCall === 1) {
        return new Promise((resolve) => {
          finishFirstStatus = resolve
        })
      }
      if (statusCall === 2) {
        return new Promise((resolve) => {
          finishRefreshStatus = resolve
        })
      }
    }
    return original(method, payload)
  })

  // 1. Start a command, cancel it while still pending, and immediately invoke the next command.
  const first = test.controller.run({ type: 'refresh' })
  await test.controller.run({ type: 'cancel' })
  const second = test.controller.run({ type: 'pause' })
  await Promise.resolve()
  // `pause` must not execute until the cancelled task finishes unwinding.
  expect(calls.includes('pause')).toBe(false)

  finishFirstStatus({
    transport: test.transport,
    journal: { groupId: null, clock: {}, pending: 0 },
  })
  await first
  await second
  expect(calls.includes('pause')).toBe(true)

  // 2. Start a background refresh(), then invoke `resume` while refresh() is still awaiting status.
  const background = test.controller.refresh()
  const next = test.controller.run({ type: 'resume' })
  await Promise.resolve()
  expect(calls.includes('resume')).toBe(false)

  finishRefreshStatus({
    transport: test.transport,
    journal: { groupId: null, clock: {}, pending: 0 },
  })
  await Promise.all([background, next])
  expect(calls.includes('resume')).toBe(true)
})

it('adaptively halves batch limit on sync-message-limit during push and pull', async () => {
  const localEvents = Array.from({ length: 6 }, (_, i) =>
    event(i + 1, null, `local-${i + 1}`, 'this-device'),
  )
  const remoteEvents = Array.from({ length: 5 }, (_, i) =>
    event(i + 1, null, `remote-${i + 1}`, 'other'),
  )
  const test = harness(localEvents)
  const original = test.request.getMockImplementation()!
  const pushBatchSizes: number[] = []
  const pullLimits: number[] = []
  const pushedIds: string[] = []
  const pulledIds: string[] = []

  test.request.mockImplementation(async (method, payload) => {
    if (method === 'relay/status') return { groupId: group, receivedClock: {} }
    if (method === 'relay/events/push') {
      const batch = (payload as { events: SyncEvent[] }).events
      pushBatchSizes.push(batch.length)
      if (batch.length > 2) throw new Error('sync-message-limit')
      pushedIds.push(...batch.map((e) => e.id))
      return { receivedClock: { 'this-device': batch.at(-1)!.sequence } }
    }
    if (method === 'relay/events/pull') {
      const args = payload as { clock: SyncClock; limit: number }
      pullLimits.push(args.limit)
      if (args.limit > 2) throw new Error('sync-message-limit')
      return remoteEvents
        .filter((e) => e.sequence > (args.clock[e.deviceId] ?? 0))
        .slice(0, args.limit)
    }
    if (method === 'journal/receive') {
      const batch = (payload as { events: SyncEvent[] }).events
      pulledIds.push(...batch.map((e) => e.id))
      return { receivedClock: { other: batch.at(-1)!.sequence } }
    }
    if (method === 'relay/objects/list') return { chunkSize: 262144, objects: [] }
    return original(method, payload)
  })

  await test.controller.run({ type: 'exchange' })
  expect(test.controller.state.value.error).toBeNull()
  expect(pushedIds).toEqual(localEvents.map((e) => e.id))
  expect(pulledIds).toEqual(remoteEvents.map((e) => e.id))
  expect(pushBatchSizes[0]).toBe(6)
  expect(pushBatchSizes).toContain(3)
  expect(pullLimits.slice(0, 7)).toEqual([128, 64, 32, 16, 8, 4, 2])
})

it('forwards clearAccessToken on check and clears invite on configure, pause, and clearInvite', async () => {
  const test = harness()
  const original = test.request.getMockImplementation()!
  test.request.mockImplementation(async (method, payload) => {
    if (method === 'invite') {
      return {
        version: 2,
        groupId: group,
        relayUrl,
        groupKey: 'k'.repeat(43),
      }
    }
    if (method === 'configure' || method === 'pause') return test.transport
    if (method === 'check') return { protocol: 2, status: 'ok' }
    return original(method, payload)
  })

  await test.controller.run({ type: 'refresh' })
  await test.controller.run({ type: 'invite' })
  expect(test.controller.state.value.invite).toBeTruthy()

  await test.controller.run({ type: 'configure', relayUrl: 'https://relay-next.example.com' })
  expect(test.controller.state.value.invite).toBeNull()

  await test.controller.run({ type: 'invite' })
  expect(test.controller.state.value.invite).toBeTruthy()
  await test.controller.run({ type: 'pause' })
  expect(test.controller.state.value.invite).toBeNull()

  await test.controller.run({ type: 'invite' })
  expect(test.controller.state.value.invite).toBeTruthy()
  await test.controller.run({ type: 'clearInvite' })
  expect(test.controller.state.value.invite).toBeNull()

  await test.controller.run({
    type: 'check',
    relayUrl,
    clearAccessToken: true,
  })
  expect(test.request).toHaveBeenCalledWith('check', {
    relayUrl,
    clearAccessToken: true,
  })
})

it('handles non-resolvable structure conflicts without crashing and recovers via resetChoices', async () => {
  // Build a library with a deck and note; local deletes the deck while remote adds a card in that deck
  // (or local creates a choice combination whose result triggers a structure conflict).
  const base = fixture()
  const deck = base.decks[0]!
  const note = base.notes[0]!
  const card = base.cards[0]!

  // Remote event deletes the deck while keeping the note/card referencing it -> triggers structure conflict!
  // Make note front also conflict so the user can choose a bad combination, then resetChoices!
  const localLib = structuredClone(base)
  localLib.decks = localLib.decks.map((d) => (d.id === deck.id ? { ...d, name: 'Local Deck' } : d))
  const remoteEvent: SyncEvent = {
    protocol: 1,
    groupId: group,
    deviceId: 'other',
    id: 'other:1',
    sequence: 1,
    clock: { other: 0 },
    changes: JSON.parse(
      JSON.stringify([
        {
          store: 'decks',
          id: deck.id,
          before: deck,
          after: null,
        },
        {
          store: 'notes',
          id: note.id,
          before: note,
          after: { ...note, deckId: deck.id },
        },
        {
          store: 'cards',
          id: card.id,
          before: card,
          after: { ...card, deckId: deck.id },
        },
      ]),
    ),
  }

  const test = harness([remoteEvent])
  test.setSnapshot(snapshotFromLibrary(localLib))
  await test.controller.run({ type: 'preview' })
  // Initially there is a resolvable delete-edit conflict on the deck
  expect(test.controller.state.value.error).toBeNull()
  const deckConflict = test.controller.state.value.conflicts[0]!
  expect(deckConflict.store).toBe('decks')
  expect(deckConflict.resolvable).toBe(true)

  // Choosing 'remote' deletes the deck still referenced by note/card -> triggers library structure conflict!
  await test.controller.run({ type: 'resolve', id: deckConflict.id, choice: 'remote' })
  expect(test.controller.state.value.error).toBeNull()
  expect(test.controller.state.value.preview).toBeNull()
  const structureConflict = test.controller.state.value.conflicts.find(
    (entry) => entry.store === 'library' && entry.kind === 'structure',
  )
  expect(structureConflict).toBeDefined()
  expect(structureConflict?.resolvable).toBe(false)
  expect(structureConflict?.label).toBe('关联记录存在冲突')

  // Resolving a structure conflict directly is rejected without crashing
  await test.controller.run({ type: 'resolve', id: structureConflict!.id, choice: 'local' })
  expect(test.controller.state.value.error).toBe(syncErrorMessage('sync-structure-conflict'))

  // resetChoices clears prior choices so the user can pick the valid 'local' option
  await test.controller.run({ type: 'resetChoices' })
  expect(test.controller.state.value.error).toBeNull()
  expect(test.controller.state.value.conflicts).toHaveLength(1)
  expect(test.controller.state.value.conflicts[0]!.id).toBe(deckConflict.id)
  expect(test.controller.state.value.conflicts[0]!.resolvable).toBe(true)
})

it('skips objects already complete on relay during push and skips objects/finish when already complete locally', async () => {
  const test = harness([])
  const original = test.request.getMockImplementation()!
  const alreadyOnRelay = {
    kind: 'media' as const,
    id: 'media-1',
    mime: 'image/png',
    hash: 'a'.repeat(64),
    size: 128,
  }
  const missingOnRelay = {
    kind: 'media' as const,
    id: 'media-2',
    mime: 'image/png',
    hash: 'b'.repeat(64),
    size: 64,
  }
  const initIds: string[] = []
  const finishLocalIds: string[] = []

  test.request.mockImplementation(async (method, payload) => {
    if (method === 'relay/status') return { groupId: group, receivedClock: {} }
    if (method === 'relay/events/pull') return []
    if (method === 'objects/info') {
      const args = (payload ?? {}) as { object?: typeof alreadyOnRelay }
      if (!args.object) return { objects: [alreadyOnRelay, missingOnRelay], chunkSize: 262144 }
      // Both objects are already complete locally
      return { complete: true, received: [0], chunkSize: 262144 }
    }
    if (method === 'relay/objects/list') {
      return {
        chunkSize: 262144,
        objects: [{ ...alreadyOnRelay, complete: true }],
      }
    }
    if (method === 'relay/objects/init') {
      initIds.push((payload as { object: { id: string } }).object.id)
      return { complete: false, received: [], chunkSize: 262144 }
    }
    if (method === 'objects/read') {
      return { offset: 0, data: 'eA==', chunkHash: 'c'.repeat(64) }
    }
    if (method === 'relay/objects/write')
      return { complete: false, received: [0], chunkSize: 262144 }
    if (method === 'relay/objects/finish') return { complete: true }
    if (method === 'objects/finish') {
      finishLocalIds.push((payload as { object: { id: string } }).object.id)
      return { complete: true }
    }
    return original(method, payload)
  })

  await test.controller.run({ type: 'exchange' })
  expect(test.controller.state.value.error).toBeNull()
  expect(initIds).toEqual(['media-2'])
  expect(finishLocalIds).toEqual([])
})

it('drains in-flight activeTask and refreshTask before deactivate resolves in dispose()', async () => {
  const test = harness()
  const original = test.request.getMockImplementation()!
  const order: string[] = []
  let finishInflight!: () => void
  test.request.mockImplementation((method, payload) => {
    order.push(method)
    if (method === 'status') {
      return new Promise((resolve) => {
        finishInflight = () => {
          order.push('status:done')
          resolve({
            transport: test.transport,
            journal: { groupId: group, clock: {}, pending: 0, receivedClock: {} },
          })
        }
      })
    }
    return original(method, payload)
  })

  const active = test.controller.run({ type: 'refresh' })
  const disposing = test.controller.dispose()
  await Promise.resolve()
  await Promise.resolve()
  // Cancel has been sent, but deactivate MUST wait for the in-flight status task to settle.
  expect(order).toContain('cancel')
  expect(order).not.toContain('deactivate')

  finishInflight()
  await Promise.all([active, disposing])
  expect(order.indexOf('status:done')).toBeLessThan(order.indexOf('deactivate'))
})
