// @vitest-environment happy-dom
import { effectScope, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useResizablePane } from './useResizablePane'

describe('useResizablePane', () => {
  const scopes: Array<ReturnType<typeof effectScope>> = []

  afterEach(() => {
    scopes.splice(0).forEach((s) => s.stop())
    vi.restoreAllMocks()
  })

  function makePointerTarget() {
    return {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
      focus: vi.fn(),
    } as unknown as HTMLElement
  }

  function pointer(
    target: HTMLElement,
    coords: { clientX?: number; clientY?: number },
    overrides: Partial<PointerEvent> = {},
  ) {
    return {
      button: 0,
      isPrimary: true,
      pointerId: 3,
      clientX: coords.clientX ?? 0,
      clientY: coords.clientY ?? 0,
      currentTarget: target,
      preventDefault: vi.fn(),
      ...overrides,
    } as unknown as PointerEvent
  }

  it('supports vertical reverse-direction drag, keyboard stepping, clamping, and settings persistence', () => {
    const store = new Map<string, string>()
    const settings = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, value)
      }),
    }
    const max = ref(400)
    const scope = effectScope()
    scopes.push(scope)
    const pane = scope.run(() =>
      useResizablePane({
        axis: 'y',
        direction: -1,
        min: 100,
        max,
        defaultSize: 200,
        step: 20,
        storageKey: 'test.pane.height',
        settings,
      }),
    )!

    const target = makePointerTarget()
    pane.startResize(pointer(target, { clientY: 500 }))
    expect(pane.resizing.value).toBe(true)
    pane.moveResize(pointer(target, { clientY: 420 }))
    expect(pane.size.value).toBe(280)
    expect(settings.setItem).not.toHaveBeenCalled()

    pane.endResize(pointer(target, { clientY: 420 }))
    expect(pane.resizing.value).toBe(false)
    expect(store.get('test.pane.height')).toBe('280')

    pane.resizeWithKeyboard(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    expect(pane.size.value).toBe(300)
    pane.resizeWithKeyboard(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    expect(pane.size.value).toBe(280)
    pane.resizeWithKeyboard(new KeyboardEvent('keydown', { key: 'End' }))
    expect(pane.size.value).toBe(400)
    pane.resizeWithKeyboard(new KeyboardEvent('keydown', { key: 'Home' }))
    expect(pane.size.value).toBe(100)

    pane.resetSize()
    expect(pane.size.value).toBe(200)
  })

  it('cancels an active gesture and rolls back when disabled or disposed', async () => {
    const enabled = ref(true)
    const onCommit = vi.fn()
    const scope = effectScope()
    scopes.push(scope)
    const pane = scope.run(() =>
      useResizablePane({
        axis: 'x',
        direction: 1,
        min: 100,
        max: 300,
        defaultSize: 150,
        enabled,
        onCommit,
      }),
    )!

    const target = makePointerTarget()
    pane.startResize(pointer(target, { clientX: 100 }))
    pane.moveResize(pointer(target, { clientX: 220 }))
    expect(pane.size.value).toBe(270)

    enabled.value = false
    await nextTick()
    expect(pane.resizing.value).toBe(false)
    expect(pane.size.value).toBe(150)
    expect(onCommit).not.toHaveBeenCalled()
  })
})
