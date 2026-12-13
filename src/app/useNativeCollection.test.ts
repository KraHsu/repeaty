// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, effectScope, ref } from 'vue'
import type { CollectionHostApi } from '../application/collection-host'
import type { CaptureEvent, CapturePayload } from '../desktop/collection'
import type { useLibrary } from '../composables/useLibrary'
import { setLocale, t } from '../i18n'
import { useNativeCollection } from './useNativeCollection'

const bridge = vi.hoisted(() => ({
  bindCollectionScope: vi.fn(),
  onCapture: vi.fn(),
  takeCapture: vi.fn(),
  captureClipboard: vi.fn(),
  notify: vi.fn(),
}))
vi.mock('@repeaty-collection-platform', () => ({ nativeCollection: true, ...bridge }))
vi.mock('../notifications', () => ({ useNotifications: () => ({ notify: bridge.notify }) }))

let receive: (event: CaptureEvent) => void
const cleanups: (() => void)[] = []
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
function application() {
  const scope = ref('library-a'),
    ready = ref(true),
    owner = effectScope()
  const prepareCollection = vi.fn().mockResolvedValue({ id: 'plan', revision: 4 })
  const commitCollection = vi.fn().mockResolvedValue(undefined)
  const discardCollection = vi.fn()
  const api = {
    prepareCollection,
    commitCollection,
    discardCollection,
  } as unknown as CollectionHostApi
  const capture = owner.run(() =>
    useNativeCollection(
      { scope, ready } as unknown as ReturnType<typeof useLibrary>,
      computed(() => api),
    ),
  )!
  cleanups.push(() => owner.stop())
  return { scope, ready, owner, capture, prepareCollection, commitCollection, discardCollection }
}
const payload: CapturePayload = { mode: 'clipboard', text: 'Remember this', html: null, files: [] }

beforeEach(() => {
  vi.resetAllMocks()
  setLocale('en')
  bridge.bindCollectionScope.mockResolvedValue(undefined)
  bridge.onCapture.mockImplementation(async (callback) => {
    receive = callback
    return vi.fn()
  })
  bridge.takeCapture.mockResolvedValue(payload)
  bridge.captureClipboard.mockResolvedValue(payload)
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  await settle()
  setLocale('zh-CN')
})

it('ignores a failed old binding after a library switch and localizes current binding failures', async () => {
  const old = deferred<void>()
  bridge.bindCollectionScope.mockReturnValueOnce(old.promise)
  const { scope, ready, capture } = application()
  scope.value = 'library-b'
  old.reject('capture-unavailable')
  await settle()
  expect(capture.error.value).toBe('')
  bridge.bindCollectionScope.mockRejectedValueOnce('capture-config-invalid')
  ready.value = false
  await settle()
  expect(t(capture.error.value)).toBe(
    'Quick capture settings are invalid. Configure and save them again.',
  )
})

it('handles listener registration failure without an unhandled rejection', async () => {
  bridge.onCapture.mockRejectedValueOnce(new Error('event bridge offline'))
  const { capture } = application()
  await settle()
  expect(t(capture.error.value)).toBe('Could not start the capture listener. Reopen Repeaty.')
  expect(t(bridge.notify.mock.calls[0]![0])).toBe(
    'Could not start the capture listener. Reopen Repeaty.',
  )
})

it('disposes a listener that registers after unmount and ignores late binding errors', async () => {
  const registration = deferred<() => void>(),
    binding = deferred<void>(),
    dispose = vi.fn()
  bridge.onCapture.mockReturnValueOnce(registration.promise)
  bridge.bindCollectionScope.mockReturnValueOnce(binding.promise)
  const { owner, capture } = application()
  owner.stop()
  registration.resolve(dispose)
  binding.reject('capture-unavailable')
  await settle()
  expect(dispose).toHaveBeenCalledOnce()
  expect(capture.error.value).toBe('')
  expect(bridge.notify).not.toHaveBeenCalled()
  expect(bridge.bindCollectionScope).toHaveBeenLastCalledWith('')
})

it('does not take a capture whose original binding finished after switching away and back', async () => {
  const binding = deferred<void>()
  bridge.bindCollectionScope.mockReturnValueOnce(binding.promise)
  const { scope, capture } = application()
  receive({ scope: 'library-a', id: 'old', error: null })
  scope.value = 'library-b'
  scope.value = 'library-a'
  binding.resolve()
  await settle()
  expect(bridge.takeCapture).not.toHaveBeenCalled()
  expect(capture.pending.value).toBeUndefined()
})

it('ignores errors from an old capture request and events for a library that is not ready', async () => {
  const request = deferred<CapturePayload>()
  bridge.takeCapture.mockReturnValueOnce(request.promise)
  const { scope, ready, capture, prepareCollection } = application()
  receive({ scope: 'library-a', id: 'old', error: null })
  await settle()
  scope.value = 'library-b'
  request.reject('capture-expired')
  ready.value = false
  receive({ scope: 'library-b', id: 'not-ready', error: 'clipboard-empty' })
  await settle()
  expect(capture.error.value).toBe('')
  expect(bridge.notify).not.toHaveBeenCalled()
  expect(prepareCollection).not.toHaveBeenCalled()
})

it('retains a failed capture for retry and keeps its error translatable', async () => {
  const { capture, commitCollection, discardCollection } = application()
  commitCollection.mockRejectedValueOnce('capture-size-limit')
  receive({ scope: 'library-a', id: 'captured', error: null })
  await settle()
  expect(capture.pending.value?.payload.text).toBe(payload.text)
  expect(capture.saving.value).toBe(false)
  expect(t(capture.error.value)).toBe(
    'The capture exceeds the size limit. Reduce its size and retry.',
  )
  setLocale('zh-CN')
  expect(t(capture.error.value)).toBe('收集内容超过大小限制，请减少内容后重试。')
  expect(t(bridge.notify.mock.calls[0]![0])).toContain('收集未保存：收集内容超过大小限制')
  await capture.retry()
  expect(commitCollection).toHaveBeenCalledTimes(2)
  expect(discardCollection).toHaveBeenCalledTimes(2)
  expect(capture.pending.value).toBeUndefined()
  expect(capture.error.value).toBe('')
})

it('rejects a stale clipboard result even when the same library is ready again', async () => {
  const clipboard = deferred<CapturePayload>()
  bridge.captureClipboard.mockReturnValueOnce(clipboard.promise)
  const { ready, capture } = application()
  const read = capture.readClipboard!()
  const rejected = expect(read).rejects.toThrow('The library has changed. Please try again.')
  await settle()
  ready.value = false
  ready.value = true
  clipboard.resolve(payload)
  await rejected
})

it('translates native clipboard failures for the collection dialog', async () => {
  bridge.captureClipboard.mockRejectedValueOnce('clipboard-empty')
  const { capture } = application()
  await expect(capture.readClipboard!()).rejects.toThrow('The clipboard has no content to capture.')
})

it('serializes back-to-back capture events in FIFO order without overwriting pending payloads', async () => {
  const firstTake = deferred<CapturePayload>()
  const secondTake = deferred<CapturePayload>()
  const firstCommit = deferred<void>()
  bridge.takeCapture.mockReturnValueOnce(firstTake.promise).mockReturnValueOnce(secondTake.promise)
  const { capture, prepareCollection, commitCollection } = application()
  commitCollection.mockReturnValueOnce(firstCommit.promise).mockResolvedValueOnce(undefined)

  // Both hotkeys arrive before the first takeCapture resolves.
  receive({ scope: 'library-a', id: 'cap-1', error: null })
  receive({ scope: 'library-a', id: 'cap-2', error: null })
  await settle()

  // Second capture must not be popped from native storage until the first finishes saving.
  expect(bridge.takeCapture).toHaveBeenCalledTimes(1)
  expect(bridge.takeCapture).toHaveBeenCalledWith('library-a', 'cap-1')

  firstTake.resolve({ mode: 'clipboard', text: 'First clip', html: null, files: [] })
  await settle()
  expect(capture.saving.value).toBe(true)
  expect(bridge.takeCapture).toHaveBeenCalledTimes(1)

  firstCommit.resolve()
  await settle()
  expect(bridge.takeCapture).toHaveBeenCalledTimes(2)
  expect(bridge.takeCapture).toHaveBeenLastCalledWith('library-a', 'cap-2')

  secondTake.resolve({ mode: 'clipboard', text: 'Second clip', html: null, files: [] })
  await settle()
  expect(prepareCollection.mock.calls.map(([arg]) => arg.text?.text)).toEqual([
    'First clip',
    'Second clip',
  ])
  expect(commitCollection).toHaveBeenCalledTimes(2)
  expect(capture.pending.value).toBeUndefined()
  expect(capture.saving.value).toBe(false)
})

it('preserves queued captures after a failure and drains them once the failed capture is retried', async () => {
  const firstCommit = deferred<void>()
  bridge.takeCapture
    .mockResolvedValueOnce({ mode: 'clipboard', text: 'First clip', html: null, files: [] })
    .mockResolvedValueOnce({ mode: 'clipboard', text: 'Second clip', html: null, files: [] })
  const { capture, prepareCollection, commitCollection } = application()
  commitCollection.mockReturnValueOnce(firstCommit.promise).mockResolvedValue(undefined)

  receive({ scope: 'library-a', id: 'cap-1', error: null })
  await settle()
  // Second capture arrives while first is committing.
  receive({ scope: 'library-a', id: 'cap-2', error: null })
  firstCommit.reject('capture-size-limit')
  await settle()

  // First remains parked for retry; second stays queued until retry succeeds.
  expect(capture.pending.value?.payload.text).toBe('First clip')
  expect(bridge.takeCapture).toHaveBeenCalledTimes(1)

  // A third capture arriving while a failed capture is parked gets the standard warning.
  receive({ scope: 'library-a', id: 'cap-3', error: null })
  expect(bridge.notify).toHaveBeenLastCalledWith(
    '上一条收集尚未保存，请先在设置中处理。',
    'warning',
    'collection',
  )

  await capture.retry()
  await settle()
  expect(prepareCollection.mock.calls.map(([arg]) => arg.text?.text)).toEqual([
    'First clip',
    'First clip',
    'Second clip',
  ])
  expect(capture.pending.value).toBeUndefined()
})
