// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import type { CollectionHostApi } from '../application/collection-host'
import SourcePanel from './SourcePanel.vue'
import { emptyLibrary } from '../core/model'
import { addSource, prepareSource, prepareSourceExcerpt, sourceExcerpt } from '../core/sources'
import { fixture, now } from '../core/test-fixtures'
import type { ReadingProgress } from '../composables/useReadingProgress'
import type { MaterialWorkbenchActions } from './material-workbench-actions'

const annotation = vi.hoisted(() => ({ canLeave: true }))
const readerLocation = vi.hoisted(() => vi.fn(async () => true))
const readerState = vi.hoisted(() => ({ ready: undefined as { value: boolean } | undefined }))
const collectionView = vi.hoisted(() => ({ show: vi.fn() }))
vi.mock('../composables/material-knowledge', () => ({
  createMaterialKnowledge: () => ({ dispose: vi.fn() }),
}))
vi.mock('./MaterialSearch.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./MaterialImport.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./CollectionImport.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['api', 'scope', 'busy'],
      setup(props, { expose }) {
        expose({ show: collectionView.show })
        return () =>
          h('div', { 'data-testid': 'collection-import', 'data-busy': String(props.busy) })
      },
    }),
  }
})
vi.mock('./SourceLinks.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./SourceMetadata.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./SourceAnnotations.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      setup(_, { expose }) {
        expose({
          flush: async () => annotation.canLeave,
          get dirty() {
            return !annotation.canLeave
          },
        })
        return () => h('div')
      },
    }),
  }
})
vi.mock('./SourceReader.vue', async () => {
  const { defineComponent, h, ref } = await import('vue')
  return {
    default: defineComponent({
      props: ['source', 'scope', 'text'],
      setup(props, { expose }) {
        const ready = ref(true)
        readerState.ready = ready
        expose({
          ready,
          locate: readerLocation,
          capture: () => ({
            sourceId: props.source.id,
            mediaId: props.source.mediaId,
            scope: props.scope,
            position: { offset: 0, fraction: 0, updatedAt: now.toISOString() },
          }),
        })
        return () => h('div', { 'data-testid': 'reader' }, props.text)
      },
    }),
  }
})
vi.mock('../plugins/manager', () => ({
  usePluginManager: () => ({ pluginRuntime: { installations: [] } }),
}))
vi.mock('./ui', async () => {
  const { defineComponent, h } = await import('vue')
  const passthrough = defineComponent({
    setup(_, { attrs, slots }) {
      return () => h('div', attrs, slots.default?.())
    },
  })
  const field = defineComponent({
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup(props, { attrs, emit }) {
      return () =>
        h('input', {
          ...attrs,
          value: props.modelValue,
          onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value),
        })
    },
  })
  return {
    UiButton: defineComponent({
      setup(_, { attrs, slots }) {
        return () => h('button', attrs, slots.default?.())
      },
    }),
    UiIconButton: defineComponent({
      props: ['label'],
      setup(props, { attrs, slots }) {
        return () => h('button', { ...attrs, 'aria-label': props.label }, slots.default?.())
      },
    }),
    UiInput: field,
    UiSelect: field,
    UiTextarea: field,
    UiCheckbox: field,
    UiCollapsible: passthrough,
  }
})

let app: App | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.replaceChildren()
  annotation.canLeave = true
  readerLocation.mockClear()
  readerState.ready = undefined
  collectionView.show.mockClear()
})
async function settle() {
  for (let i = 0; i < 7; i++) {
    await Promise.resolve()
    await nextTick()
  }
}
async function openDropdownMenu(trigger: HTMLButtonElement) {
  trigger.focus()
  trigger.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
  )
  await settle()
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}
it('opens first collection when background persistence begins between pointer down and pointer up', async () => {
  const library = emptyLibrary(),
    busy = ref(false),
    collection: CollectionHostApi = {
      snapshot: () => ({ revision: 1, workspaceScope: 'local:empty-collection' }),
      prepareCollection: vi.fn(async () => ({
        id: 'plan',
        revision: 1,
        candidates: [],
        skipped: [],
      })),
      commitCollection: vi.fn(async () => ({ sourceIds: [], revision: 2 })),
      discardCollection: vi.fn(),
      organizeInbox: vi.fn(async () => ({ revision: 2 })),
    },
    reading = {
      pending: new Map(),
      errors: new Map(),
      hold: () => () => {},
      record: vi.fn(),
      acknowledge: vi.fn(),
      flush: vi.fn(async () => true),
    } as unknown as ReadingProgress,
    host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () =>
      h(SourcePanel, {
        library,
        collection,
        scope: 'local:empty-collection',
        busy: busy.value,
        reading,
        now,
        canUndoReading: false,
        arrangeBatch: async () => true,
        undoReading: async () => true,
        read: async () => '',
        save: async () => true,
        updateDetails: async () => true,
        saveExcerpt: async () => true,
        remove: async () => true,
        arrange: async () => true,
        saveReading: async () => true,
      }),
  })
  app.mount(host)
  await settle()
  const button = [...host.querySelectorAll('button')].find(
    (element) => element.textContent?.trim() === '收集材料',
  )!
  expect(button).toBeDefined()
  expect(button.disabled).toBe(false)
  button.focus()
  button.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, isPrimary: true }),
  )
  busy.value = true
  await settle()
  expect(button.disabled).toBe(false)
  expect(document.activeElement).toBe(button)
  expect(host.querySelector('[data-testid="collection-import"]')?.getAttribute('data-busy')).toBe(
    'true',
  )
  button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, isPrimary: true }))
  button.click()
  await settle()
  expect(collectionView.show).toHaveBeenCalledOnce()
  expect(collection.prepareCollection).not.toHaveBeenCalled()
  expect(collection.commitCollection).not.toHaveBeenCalled()
  expect(library.sources).toHaveLength(0)
})
it('drops late old-scope text and prevents leaving a reader with unsaved annotations', async () => {
  const prepared = prepareSource(
    { title: 'Material', url: '', format: 'markdown', content: 'Original' },
    now,
  )
  const library = addSource(fixture(), prepared.source, prepared.asset),
    scope = ref('local:first'),
    panel = ref<InstanceType<typeof SourcePanel>>()
  let finish!: (text: string) => void
  const read = vi.fn(() =>
    scope.value === 'local:first'
      ? new Promise<string>((resolve) => {
          finish = resolve
        })
      : scope.value === 'local:read-error'
        ? Promise.reject(new Error('source failed'))
        : Promise.resolve('Current library text'),
  )
  const saveReading = vi.fn(async () => true)
  const reading = {
    pending: new Map(),
    errors: new Map(),
    hold: () => () => {},
    record: vi.fn(),
    acknowledge: vi.fn(),
    flush: vi.fn(async () => true),
  } as unknown as ReadingProgress
  const actions = {
    prepareEditor: vi.fn(),
    writeDraft: vi.fn(),
    discardDraft: vi.fn(),
    editContent: vi.fn(),
    annotate: vi.fn(),
    removeAnnotation: vi.fn(),
    createFolder: vi.fn(),
    renameFolder: vi.fn(),
    removeFolder: vi.fn(),
    move: vi.fn(),
  } as MaterialWorkbenchActions
  const host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () =>
      h(SourcePanel, {
        library,
        scope: scope.value,
        busy: false,
        reading,
        now,
        session: { sourceId: prepared.source.id, mediaId: prepared.source.mediaId },
        canUndoReading: false,
        arrangeBatch: async () => true,
        undoReading: async () => true,
        read,
        save: async () => true,
        updateDetails: async () => true,
        saveExcerpt: async () => true,
        remove: async () => true,
        arrange: async () => true,
        saveReading,
        workbench: actions,
        ref: panel,
      }),
  })
  app.mount(host)
  await settle()
  scope.value = 'local:second'
  await settle()
  expect(host.querySelector('[data-testid="reader"]')?.textContent).toBe('Current library text')
  readerState.ready!.value = false
  await settle()
  expect(panel.value!.locked).toBe(true)
  readerState.ready!.value = true
  await settle()
  expect(panel.value!.locked).toBe(false)
  finish('Stale library text')
  await settle()
  expect(host.querySelector('[data-testid="reader"]')?.textContent).toBe('Current library text')
  annotation.canLeave = false
  expect(await panel.value!.leaveSession()).toBe(false)
  expect(saveReading).not.toHaveBeenCalled()
  annotation.canLeave = true
  expect(await panel.value!.leaveSession()).toBe(true)
  expect(saveReading).toHaveBeenCalledOnce()
  scope.value = 'local:read-error'
  await settle()
  expect(panel.value!.locked).toBe(false)
  expect(await panel.value!.leaveSession()).toBe(true)
})

it.each([
  [undefined, true],
  ['markdown', true],
  ['md', true],
  ['plain', true],
  ['text', true],
  ['txt', true],
  ['pdf', false],
  ['epub', false],
  ['study-json', false],
] as const)('offers body editing for text format %s only: %s', async (format, editable) => {
  const prepared = prepareSource(
    { title: 'Material', url: '', format: 'markdown', content: 'Original' },
    now,
  )
  if (format)
    prepared.source.document = {
      schemaVersion: 1,
      providerId: 'test-importer',
      format,
      originalMediaId: prepared.source.mediaId,
    }
  const library = addSource(fixture(), prepared.source, prepared.asset)
  const reading = {
    pending: new Map(),
    errors: new Map(),
    hold: () => () => {},
    record: vi.fn(),
    acknowledge: vi.fn(),
    flush: vi.fn(async () => true),
  } as unknown as ReadingProgress
  const actions = {
    prepareEditor: vi.fn(),
    writeDraft: vi.fn(),
    discardDraft: vi.fn(),
    editContent: vi.fn(),
    annotate: vi.fn(),
    removeAnnotation: vi.fn(),
    createFolder: vi.fn(),
    renameFolder: vi.fn(),
    removeFolder: vi.fn(),
    move: vi.fn(),
  } as MaterialWorkbenchActions
  const host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () =>
      h(SourcePanel, {
        library,
        scope: `local:text-format-${format ?? 'builtin'}`,
        busy: false,
        reading,
        now,
        canUndoReading: false,
        arrangeBatch: async () => true,
        undoReading: async () => true,
        read: async () => 'Original',
        save: async () => true,
        updateDetails: async () => true,
        saveExcerpt: async () => true,
        remove: async () => true,
        arrange: async () => true,
        saveReading: async () => true,
        workbench: actions,
      }),
  })
  app.mount(host)
  await settle()
  expect(host.querySelector('[data-testid="reader"]')).not.toBeNull()
  const actionsTrigger = host.querySelector<HTMLButtonElement>('[aria-label="材料操作"]')!
  expect(actionsTrigger).not.toBeNull()
  const items = await openDropdownMenu(actionsTrigger)
  expect(items.some((item) => item.textContent?.includes('编辑正文'))).toBe(editable)
})

it('keeps read-only excerpt location enabled and focused during background persistence', async () => {
  const text = 'Original quoted text',
    prepared = prepareSource(
      { title: 'Material', url: '', format: 'markdown', content: text },
      now,
    ),
    excerpt = prepareSourceExcerpt(
      prepared.source,
      text,
      sourceExcerpt(prepared.source, text, 9, 15),
      'Quote',
      now,
    ),
    library = addSource(
      addSource(fixture(), prepared.source, prepared.asset),
      excerpt.source,
      excerpt.asset,
    ),
    busy = ref(false)
  const reading = {
    savingId: ref<string>(),
    pending: new Map(),
    errors: new Map(),
    hold: () => () => {},
    record: vi.fn(),
    acknowledge: vi.fn(),
    flush: vi.fn(async () => true),
  } as unknown as ReadingProgress
  const host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () =>
      h(SourcePanel, {
        library,
        scope: 'local:locate',
        busy: busy.value,
        reading,
        now,
        session: { sourceId: prepared.source.id, mediaId: prepared.source.mediaId },
        canUndoReading: false,
        arrangeBatch: async () => true,
        undoReading: async () => true,
        read: async () => text,
        save: async () => true,
        updateDetails: async () => true,
        saveExcerpt: async () => true,
        remove: async () => true,
        arrange: async () => true,
        saveReading: async () => true,
      }),
  })
  app.mount(host)
  await settle()
  const locate = host.querySelector<HTMLButtonElement>('[aria-label="定位「Quote」的原文"]')!,
    open = host.querySelector<HTMLButtonElement>('[aria-label="打开摘录「Quote」"]')!
  expect(locate.disabled).toBe(false)
  locate.focus()
  busy.value = true
  await settle()
  expect(locate.disabled).toBe(false)
  expect(document.activeElement).toBe(locate)
  expect(open.disabled).toBe(true)
  locate.click()
  await settle()
  expect(readerLocation).toHaveBeenCalledExactlyOnceWith(excerpt.source.origin)
  readerState.ready!.value = false
  await settle()
  expect(locate.disabled).toBe(true)
  locate.click()
  expect(readerLocation).toHaveBeenCalledOnce()
})

it('resets arranging state on scope change and keeps mobile reader open when stopRound fails to save', async () => {
  const originalMatchMedia = window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 720px'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
  try {
    const prepared = prepareSource(
      { title: 'Material', url: '', format: 'markdown', content: 'Original text' },
      now,
    )
    const library = addSource(fixture(), prepared.source, prepared.asset)
    const scope = ref('local:scope-a')
    const autoStart = ref(true)
    let resolveArrange!: (value: boolean) => void
    const arrange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveArrange = resolve
        }),
    )
    const saveReading = vi.fn(async () => false)
    const reading = {
      pending: new Map(),
      errors: new Map(),
      hold: () => () => {},
      record: vi.fn(),
      acknowledge: vi.fn(),
      flush: vi.fn(async () => true),
    } as unknown as ReadingProgress
    const host = document.createElement('div')
    document.body.append(host)
    app = createApp({
      render: () =>
        h(SourcePanel, {
          library,
          scope: scope.value,
          busy: false,
          reading,
          now,
          autoStart: autoStart.value,
          canUndoReading: false,
          arrangeBatch: async () => true,
          undoReading: async () => true,
          read: async () => 'Original text',
          save: async () => true,
          updateDetails: async () => true,
          saveExcerpt: async () => true,
          remove: async () => true,
          arrange,
          saveReading,
        }),
    })
    app.mount(host)
    await settle()

    // 1) On mobile, closing the reader during an active round must stay open if stopRound fails to save.
    const backBtn = host.querySelector<HTMLButtonElement>('.source-mobile-back')
    expect(backBtn).not.toBeNull()
    backBtn!.click()
    await settle()
    expect(saveReading).toHaveBeenCalled()
    expect(host.querySelector('[data-testid="reader"]')).not.toBeNull()

    // 2) Start an in-flight arrange action, then switch workspace scope before it resolves.
    const scheduleMenuTrigger =
      host.querySelector<HTMLButtonElement>('[aria-label="更多阅读安排"]')!
    expect(scheduleMenuTrigger).not.toBeNull()
    expect(scheduleMenuTrigger.disabled).toBe(false)
    const scheduleItems = await openDropdownMenu(scheduleMenuTrigger)
    const archiveItem = scheduleItems.find((item) => item.textContent?.trim() === '归档材料')
    expect(archiveItem).toBeDefined()
    archiveItem!.focus()
    archiveItem!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await settle()
    expect(arrange).toHaveBeenCalledOnce()
    expect(scheduleMenuTrigger.disabled).toBe(true)

    autoStart.value = false
    scope.value = 'local:scope-b'
    await settle()
    autoStart.value = true
    await settle()
    const scheduleMenuTriggerAfter =
      host.querySelector<HTMLButtonElement>('[aria-label="更多阅读安排"]')!
    expect(scheduleMenuTriggerAfter).not.toBeNull()
    // Arranging flag must reset on scope change instead of staying permanently disabled.
    expect(scheduleMenuTriggerAfter.disabled).toBe(false)
    const scheduleItemsAfter = await openDropdownMenu(scheduleMenuTriggerAfter)
    const archiveItemAfter = scheduleItemsAfter.find(
      (item) => item.textContent?.trim() === '归档材料',
    )
    expect(archiveItemAfter).toBeDefined()
    expect(archiveItemAfter!.getAttribute('aria-disabled')).not.toBe('true')
    resolveArrange(false)
    await settle()
  } finally {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    })
  }
})
