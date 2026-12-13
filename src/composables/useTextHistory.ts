import { computed, nextTick, ref, watch } from 'vue'

export interface TextSnapshot {
  text: string
  start: number
  end: number
}

export interface TextHistoryOptions {
  element: () => HTMLTextAreaElement | undefined
  get: () => string
  set: (value: string) => void
  maxEntries?: number
  coalesceMs?: number
  now?: () => number
}

const DEFAULT_MAX_ENTRIES = 200
const DEFAULT_COALESCE_MS = 600

export function matchTextHistoryShortcut(event: KeyboardEvent): 'undo' | 'redo' | null {
  if (event.altKey) return null
  const primary = event.ctrlKey || event.metaKey
  if (!primary) return null
  const key = event.key.toLowerCase()
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
  if (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo'
  return null
}

function isDiscreteInputType(inputType: string): boolean {
  if (!inputType) return false
  return (
    inputType === 'insertLineBreak' ||
    inputType === 'insertParagraph' ||
    inputType === 'insertFromPaste' ||
    inputType === 'insertFromDrop' ||
    inputType === 'insertReplacementText' ||
    inputType === 'insertFromYank' ||
    inputType === 'deleteByCut' ||
    inputType === 'deleteByDrag' ||
    inputType === 'deleteSoftLineBackward' ||
    inputType === 'deleteHardLineBackward' ||
    inputType === 'deleteSoftLineForward' ||
    inputType === 'deleteHardLineForward' ||
    inputType === 'deleteWordBackward' ||
    inputType === 'deleteWordForward' ||
    inputType === 'deleteEntireSoftLine'
  )
}

export function useTextHistory(options: TextHistoryOptions) {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  const coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS
  const now = options.now ?? (() => Date.now())

  const initial = options.get()
  let present: TextSnapshot = { text: initial, start: initial.length, end: initial.length }
  const past: TextSnapshot[] = []
  const future: TextSnapshot[] = []
  const canUndo = ref(false)
  const canRedo = ref(false)

  let burst: { kind: 'insert' | 'delete'; at: number } | null = null
  let composing = false
  let compositionStart: TextSnapshot | null = null
  let pendingBefore: { start: number; end: number } | null = null
  let pendingInputType = ''
  let applying = false
  let generation = 0

  function syncFlags() {
    canUndo.value = past.length > 0
    canRedo.value = future.length > 0
  }

  function pushPast(entry: TextSnapshot) {
    past.push({ ...entry })
    if (past.length > maxEntries) past.splice(0, past.length - maxEntries)
  }

  function restoreSnapshot(snapshot: TextSnapshot) {
    const expected = ++generation
    applying = true
    present = { ...snapshot }
    burst = null
    pendingBefore = null
    pendingInputType = ''
    options.set(snapshot.text)
    syncFlags()
    void nextTick(() => {
      if (generation !== expected) return
      const el = options.element()
      if (el) {
        if (el.value !== snapshot.text) el.value = snapshot.text
        el.focus()
        const max = el.value.length
        el.setSelectionRange(
          Math.max(0, Math.min(snapshot.start, max)),
          Math.max(0, Math.min(snapshot.end, max)),
        )
      }
      applying = false
    })
  }

  function commitUserChange(el: HTMLTextAreaElement, explicitInputType?: string) {
    if (applying) return
    const nextText = el.value
    const nextStart = el.selectionStart ?? nextText.length
    const nextEnd = el.selectionEnd ?? nextStart
    const inputType = explicitInputType ?? pendingInputType
    const beforeSelection = compositionStart
      ? { start: compositionStart.start, end: compositionStart.end }
      : pendingBefore
    pendingBefore = null
    pendingInputType = ''

    if (nextText === present.text) {
      present = { text: nextText, start: nextStart, end: nextEnd }
      return
    }

    const prevText = present.text
    const beforeStart = beforeSelection?.start ?? present.start
    const beforeEnd = beforeSelection?.end ?? present.end
    const delta = nextText.length - prevText.length
    const timestamp = now()

    const hadSelection = beforeStart !== beforeEnd
    const insertedNewline =
      delta > 0 && nextText.slice(Math.max(0, nextStart - delta), nextStart).includes('\n')
    const kind: 'insert' | 'delete' | null = delta === 1 ? 'insert' : delta === -1 ? 'delete' : null
    const contiguous =
      kind === 'insert'
        ? beforeStart === present.start && nextStart === present.start + 1
        : kind === 'delete'
          ? (beforeStart === present.start && nextStart === present.start - 1) ||
            (beforeStart === present.start && nextStart === present.start)
          : false

    const canCoalesce =
      !compositionStart &&
      !hadSelection &&
      !insertedNewline &&
      !isDiscreteInputType(inputType) &&
      kind !== null &&
      burst !== null &&
      burst.kind === kind &&
      timestamp - burst.at <= coalesceMs &&
      contiguous

    if (!canCoalesce) {
      pushPast({ text: prevText, start: beforeStart, end: beforeEnd })
    }
    future.length = 0
    present = { text: nextText, start: nextStart, end: nextEnd }
    burst =
      !compositionStart &&
      !hadSelection &&
      !insertedNewline &&
      !isDiscreteInputType(inputType) &&
      kind !== null
        ? { kind, at: timestamp }
        : null
    syncFlags()
  }

  function record(
    nextText: string,
    nextStart: number,
    nextEnd: number,
    beforeSelection?: { start: number; end: number },
  ) {
    const el = options.element()
    const currentText = present.text
    const start = beforeSelection?.start ?? el?.selectionStart ?? present.start
    const end = beforeSelection?.end ?? el?.selectionEnd ?? present.end
    if (nextText === currentText) return
    pushPast({ text: currentText, start, end })
    future.length = 0
    present = { text: nextText, start: nextStart, end: nextEnd }
    burst = null
    pendingBefore = null
    pendingInputType = ''
    syncFlags()
  }

  function undo(): boolean {
    const previous = past.pop()
    if (!previous) return false
    const el = options.element()
    const currentText = options.get()
    future.push({
      text: currentText,
      start: el?.selectionStart ?? present.start,
      end: el?.selectionEnd ?? present.end,
    })
    restoreSnapshot(previous)
    return true
  }

  function redo(): boolean {
    const next = future.pop()
    if (!next) return false
    const el = options.element()
    const currentText = options.get()
    pushPast({
      text: currentText,
      start: el?.selectionStart ?? present.start,
      end: el?.selectionEnd ?? present.end,
    })
    restoreSnapshot(next)
    return true
  }

  function reset(text = options.get()) {
    generation++
    applying = false
    past.length = 0
    future.length = 0
    burst = null
    composing = false
    compositionStart = null
    pendingBefore = null
    pendingInputType = ''
    present = { text, start: text.length, end: text.length }
    syncFlags()
  }

  watch(
    () => options.element(),
    (el, _, onCleanup) => {
      if (!el) return
      const onBeforeInput = (event: Event) => {
        const inputEvent = event as InputEvent
        if (inputEvent.inputType === 'historyUndo') {
          inputEvent.preventDefault()
          undo()
          return
        }
        if (inputEvent.inputType === 'historyRedo') {
          inputEvent.preventDefault()
          redo()
          return
        }
        if (composing) return
        pendingInputType = inputEvent.inputType ?? ''
        pendingBefore = {
          start: el.selectionStart ?? present.start,
          end: el.selectionEnd ?? present.end,
        }
      }
      const onInput = () => {
        if (composing) return
        commitUserChange(el)
      }
      const onCompositionStart = () => {
        composing = true
        compositionStart = {
          text: present.text,
          start: el.selectionStart ?? present.start,
          end: el.selectionEnd ?? present.end,
        }
      }
      const onCompositionEnd = () => {
        composing = false
        commitUserChange(el, 'insertCompositionText')
        compositionStart = null
      }
      el.addEventListener('beforeinput', onBeforeInput)
      el.addEventListener('input', onInput)
      el.addEventListener('compositionstart', onCompositionStart)
      el.addEventListener('compositionend', onCompositionEnd)
      onCleanup(() => {
        el.removeEventListener('beforeinput', onBeforeInput)
        el.removeEventListener('input', onInput)
        el.removeEventListener('compositionstart', onCompositionStart)
        el.removeEventListener('compositionend', onCompositionEnd)
      })
    },
    { immediate: true },
  )

  return {
    canUndo: computed(() => canUndo.value),
    canRedo: computed(() => canRedo.value),
    record,
    undo,
    redo,
    reset,
  }
}
