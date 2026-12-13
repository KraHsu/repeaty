import { beforeEach, expect, it, vi } from 'vitest'
import type { PluginManifest } from './package'
import { createPluginApi } from './sdk'

const host = vi.hoisted(() => {
  vi.resetModules()
  return {
    callPluginHost: vi.fn(async (..._args: unknown[]) => ({ ok: true })),
    callPluginManage: vi.fn(async (..._args: unknown[]) => null),
    readPluginData: vi.fn(async (..._args: unknown[]) => ({ kept: true })),
    writePluginData: vi.fn(async (..._args: unknown[]) => {}),
  }
})

vi.mock('@repeaty-plugin-host', () => host)

function makeApi(permissions?: PluginManifest['permissions']) {
  let current = true
  const disposers: (() => void)[] = []
  const api = createPluginApi(
    {
      id: 'sample',
      name: 'Sample',
      version: '1.0.0',
      apiVersion: 1,
      dataVersion: 1,
      kind: 'local',
      permissions,
    },
    'local:workspace:demo',
    disposers,
    () => current,
  )
  return {
    api,
    dispose: () => disposers.forEach((stop) => stop()),
    switchScope: () => {
      current = false
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

it('enforces a strict allowlist on nativePlugin and gates every runtime capability by manifest permissions', async () => {
  const denied = makeApi({})
  for (const op of [
    'list',
    'trust-state',
    'read',
    'install',
    'remove',
    'trust',
    'network.authorize',
    'unknown',
    'files',
    'secrets',
    'http',
    'http.cancel',
    'http.dispose',
    'model.profiles.list',
  ]) {
    await expect(denied.api.nativePlugin(op, {})).rejects.toThrow('permission-denied')
  }
  await expect(denied.api.network.request({ url: 'https://example.org/' })).rejects.toThrow(
    'permission-denied',
  )
  expect(host.callPluginHost).not.toHaveBeenCalled()
  expect(host.callPluginManage).not.toHaveBeenCalled()

  const allowed = makeApi({
    files: true,
    secrets: true,
    models: true,
    origins: ['https://example.org'],
  })
  await allowed.api.nativePlugin('files', { action: 'read', path: 'draft.json' })
  await allowed.api.nativePlugin('secrets', { action: 'state' })
  await allowed.api.nativePlugin('http', { url: 'https://example.org/data' })
  await allowed.api.nativePlugin('http.cancel', { requestId: 'req-1' })
  await allowed.api.nativePlugin('model.profiles.list', {})
  expect(host.callPluginHost).toHaveBeenCalledTimes(5)
  expect(host.callPluginManage).not.toHaveBeenCalled()

  for (const managementOp of ['list', 'trust-state', 'read', 'install', 'remove', 'trust']) {
    await expect(allowed.api.nativePlugin(managementOp, {})).rejects.toThrow('permission-denied')
  }
  expect(host.callPluginHost).toHaveBeenCalledTimes(5)
})

it('awaits pluginData reads/writes with post-await lifetime guards and UTF-8 byte validation', async () => {
  const { api, dispose, switchScope } = makeApi({})

  // Non-JSON-serializable values must fail cleanly before invoking host storage.
  await expect(api.pluginData.set('fn', () => {}, 'local:workspace:demo')).rejects.toThrow(
    'invalid-data',
  )
  await expect(api.pluginData.set('sym', Symbol('x'), 'local:workspace:demo')).rejects.toThrow(
    'invalid-data',
  )
  // 700,000 CJK chars have UTF-16 length 700,002 (< 2 MiB) but UTF-8 byte length 2,100,002 (> 2 MiB).
  await expect(
    api.pluginData.set('wide', '汉'.repeat(700_000), 'local:workspace:demo'),
  ).rejects.toThrow('大小限制')
  expect(host.writePluginData).not.toHaveBeenCalled()

  let finishRead!: (value: unknown) => void
  host.readPluginData.mockImplementationOnce(
    () =>
      new Promise<unknown>((resolve) => {
        finishRead = resolve
      }) as Promise<{ kept: boolean }>,
  )
  const pendingRead = api.pluginData.get('card', 'local:workspace:demo')
  switchScope()
  finishRead({ stale: true })
  await expect(pendingRead).rejects.toThrow('插件已卸载')

  const second = makeApi({})
  let finishWrite!: () => void
  host.writePluginData.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishWrite = resolve
      }),
  )
  const pendingWrite = second.api.pluginData.set('card', { ok: 1 }, 'local:workspace:demo')
  second.dispose()
  finishWrite()
  await expect(pendingWrite).rejects.toThrow('插件已卸载')
  dispose()
})
