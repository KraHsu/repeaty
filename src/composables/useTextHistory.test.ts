// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { matchTextHistoryShortcut, useTextHistory } from './useTextHistory'

function createTextarea(initial = '') {
  const el = document.createElement('textarea')
  el.value = initial
  el.setSelectionRange(initial.length, initial.length)
  document.body.appendChild(el)
  return el
}

function dispatchBeforeInput(el: HTMLTextAreaElement, inputType: string) {
  const event = new Event('beforeinput', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'inputType', { value: inputType })
  el.dispatchEvent(event)
  return event
}

describe('useTextHistory', () => {
  it('coalesces consecutive typing bursts and splits after pauses or direction changes', async () => {
    const scope = effectScope()
    const el = createTextarea('')
    const text = ref('')
    let clock = 1000
    const history = scope.run(() =>
      useTextHistory({
        element: () => el,
        get: () => text.value,
        set: (value) => {
          text.value = value
          el.value = value
        },
        now: () => clock,
      }),
    )!

    for (const [index, ch] of ['a', 'b', 'c'].entries()) {
      clock = 1000 + index * 100
      el.setSelectionRange(index, index)
      dispatchBeforeInput(el, 'insertText')
      text.value += ch
      el.value = text.value
      el.setSelectionRange(index + 1, index + 1)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }

    clock = 2500
    el.setSelectionRange(3, 3)
    dispatchBeforeInput(el, 'insertText')
    text.value += 'd'
    el.value = text.value
    el.setSelectionRange(4, 4)
    el.dispatchEvent(new Event('input', { bubbles: true }))

    expect(history.canUndo.value).toBe(true)
    expect(history.undo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('abc')
    expect(el.selectionStart).toBe(3)

    expect(history.undo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('')
    expect(history.canUndo.value).toBe(false)

    expect(history.redo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('abc')

    expect(history.redo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('abcd')
    expect(history.canRedo.value).toBe(false)

    scope.stop()
    el.remove()
  })

  it('restores a deleted block of text and its exact selection on undo', async () => {
    const scope = effectScope()
    const el = createTextarea('你好世界，这是一段测试文字')
    const text = ref(el.value)
    const history = scope.run(() =>
      useTextHistory({
        element: () => el,
        get: () => text.value,
        set: (value) => {
          text.value = value
          el.value = value
        },
      }),
    )!

    el.setSelectionRange(5, 13)
    dispatchBeforeInput(el, 'deleteContentBackward')
    text.value = '你好世界，'
    el.value = text.value
    el.setSelectionRange(5, 5)
    el.dispatchEvent(new Event('input', { bubbles: true }))

    expect(history.undo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('你好世界，这是一段测试文字')
    expect(el.selectionStart).toBe(5)
    expect(el.selectionEnd).toBe(13)

    expect(history.redo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('你好世界，')
    expect(el.selectionStart).toBe(5)

    scope.stop()
    el.remove()
  })

  it('records programmatic formatting edits cleanly and supports IME composition + reset', async () => {
    const scope = effectScope()
    const el = createTextarea('hello world')
    const text = ref(el.value)
    const history = scope.run(() =>
      useTextHistory({
        element: () => el,
        get: () => text.value,
        set: (value) => {
          text.value = value
          el.value = value
        },
      }),
    )!

    history.record('hello **world**', 8, 13, { start: 6, end: 11 })
    text.value = 'hello **world**'
    el.value = text.value

    expect(history.undo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('hello world')
    expect(el.selectionStart).toBe(6)
    expect(el.selectionEnd).toBe(11)

    // IME composition should produce a single atomic undo step
    el.setSelectionRange(11, 11)
    el.dispatchEvent(new Event('compositionstart'))
    el.value = 'hello worldn'
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.value = 'hello world你好'
    text.value = el.value
    el.setSelectionRange(13, 13)
    el.dispatchEvent(new Event('compositionend'))

    expect(history.undo()).toBe(true)
    await nextTick()
    expect(text.value).toBe('hello world')

    history.reset('fresh card')
    text.value = 'fresh card'
    el.value = 'fresh card'
    expect(history.canUndo.value).toBe(false)
    expect(history.canRedo.value).toBe(false)

    scope.stop()
    el.remove()
  })

  it('matches Ctrl/Cmd+Z for undo and Shift+Z / Ctrl+Y for redo', () => {
    expect(
      matchTextHistoryShortcut(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })),
    ).toBe('undo')
    expect(
      matchTextHistoryShortcut(new KeyboardEvent('keydown', { key: 'Z', metaKey: true })),
    ).toBe('undo')
    expect(
      matchTextHistoryShortcut(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true }),
      ),
    ).toBe('redo')
    expect(
      matchTextHistoryShortcut(
        new KeyboardEvent('keydown', { key: 'Z', metaKey: true, shiftKey: true }),
      ),
    ).toBe('redo')
    expect(
      matchTextHistoryShortcut(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true })),
    ).toBe('redo')
    expect(
      matchTextHistoryShortcut(new KeyboardEvent('keydown', { key: 'y', metaKey: true })),
    ).toBe(null)
  })

  it('invalidates pending restoreSnapshot nextTick on reset() and immediately clears applying', async () => {
    const el = document.createElement('textarea')
    document.body.append(el)
    const text = ref('old text')
    el.value = text.value
    const scope = effectScope()
    const history = scope.run(() =>
      useTextHistory({
        element: () => el,
        get: () => text.value,
        set: (value) => {
          text.value = value
        },
      }),
    )!

    history.record('edited text', 11, 11, { start: 0, end: 8 })
    text.value = 'edited text'
    el.value = 'edited text'

    // Undo schedules a nextTick restoring 'old text'; immediately reset to a brand new card!
    expect(history.undo()).toBe(true)
    history.reset('new card')
    text.value = 'new card'
    el.value = 'new card'

    // Input immediately after reset must NOT be swallowed by stale applying=true
    el.value = 'new card!'
    el.setSelectionRange(9, 9)
    el.dispatchEvent(new Event('input'))
    expect(history.canUndo.value).toBe(true)

    await nextTick()
    // The stale nextTick from undo() must NOT overwrite el.value with 'old text'
    expect(el.value).toBe('new card!')

    scope.stop()
    el.remove()
  })
})
