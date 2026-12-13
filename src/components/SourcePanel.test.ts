// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, shallowRef, type App, type VNode } from 'vue'
import { createPinia } from 'pinia'
import SourcePanel from './SourcePanel.vue'
import { emptyLibrary, type Library } from '../core/model'
import { addSource, prepareSource } from '../core/sources'
import { fixture, now } from '../core/test-fixtures'
import type { ReadingProgress } from '../composables/useReadingProgress'
import type { MaterialWorkbenchActions } from './material-workbench-actions'
import type { MenuAction } from '../input/menus'

const readerMock = vi.hoisted(() => ({
  ready: undefined as { value: boolean } | undefined,
  actions: [] as MenuAction[],
  emitSelect: undefined as ((sourceId: string, start: number, end: number) => void) | undefined,
  restart: vi.fn(),
}))

vi.mock('../composables/material-knowledge', () => ({
  createMaterialKnowledge: () => ({ dispose: vi.fn() }),
}))
vi.mock('./MaterialSearch.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./SourceLinks.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./SourceMetadata.vue', () => ({ default: { template: '<div />' } }))
vi.mock('./SourceAnnotations.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      setup(_, { expose }) {
        expose({ flush: async () => true, dirty: false })
        return () => h('div')
      },
    }),
  }
})
vi.mock('./AppModal.vue', () => ({
  default: {
    props: ['title', 'busy', 'error', 'wide'],
    emits: ['close'],
    setup(props: { title: string }, { slots }: { slots: { default?: () => VNode[] } }) {
      return () =>
        h('section', { role: 'dialog', 'aria-label': props.title }, [
          h('h2', props.title),
          slots.default?.(),
        ])
    },
  },
}))
vi.mock('./SourceReader.vue', async () => {
  const { defineComponent, h, ref, watchEffect } = await import('vue')
  return {
    default: defineComponent({
      props: ['source', 'scope', 'text', 'actions'],
      emits: ['select', 'position'],
      setup(props, { emit, expose }) {
        const ready = ref(true)
        readerMock.ready = ready
        readerMock.emitSelect = (sourceId: string, start: number, end: number) =>
          emit('select', sourceId, start, end)
        watchEffect(() => {
          readerMock.actions = (props.actions ?? []) as MenuAction[]
        })
        expose({
          ready,
          restart: readerMock.restart,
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
  usePluginManager: () => ({
    pluginRuntime: {
      installations: [
        {
          plugin: { id: 'pdf-plugin' },
          importers: [{ id: 'pdf', title: 'PDF 文档', extensions: ['.pdf'] }],
        },
      ],
    },
    materialApiFor: () => undefined,
  }),
}))

let app: App | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.replaceChildren()
  readerMock.ready = undefined
  readerMock.actions = []
  readerMock.emitSelect = undefined
  readerMock.restart.mockClear()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeReadingProgress(pending = new Map()): ReadingProgress {
  return {
    savingId: ref(''),
    pending,
    errors: new Map(),
    hold: () => () => {},
    holdForAction: () => () => {},
    record: vi.fn(),
    acknowledge: vi.fn(),
    flush: vi.fn(async () => true),
  } as unknown as ReadingProgress
}

function makeWorkbench(withPriority = true): MaterialWorkbenchActions {
  return {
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
    ...(withPriority ? { setPriority: vi.fn(async () => true) } : {}),
  } as MaterialWorkbenchActions
}

function mountSourcePanel(options: {
  library: Library
  scope?: string
  busy?: boolean
  canShare?: boolean
  reading?: ReadingProgress
  workbench?: MaterialWorkbenchActions
  read?: () => Promise<string>
}) {
  const library = shallowRef(options.library)
  const busy = ref(options.busy ?? false)
  const scope = ref(options.scope ?? 'local:reading-ux')
  const reading = options.reading ?? makeReadingProgress()
  const panel = ref<InstanceType<typeof SourcePanel>>()
  const host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () =>
      h(SourcePanel, {
        ref: panel,
        library: library.value,
        scope: scope.value,
        busy: busy.value,
        reading,
        now,
        canShare: options.canShare ?? true,
        canUndoReading: false,
        arrangeBatch: async () => true,
        undoReading: async () => true,
        read: options.read ?? (async () => 'Sample reading body text for excerpts.'),
        save: async () => true,
        updateDetails: async () => true,
        saveExcerpt: async () => true,
        remove: async () => true,
        arrange: async () => true,
        saveReading: async () => true,
        workbench: options.workbench,
      }),
  })
  app.use(createPinia())
  app.mount(host)
  return { host, panel, library, busy, scope, reading }
}

describe('SourcePanel UX & layout', () => {
  it('shows empty-state 导入材料 primary CTA and unifies header import without 插件导入', async () => {
    const { host, panel } = mountSourcePanel({ library: emptyLibrary() })
    await settle()

    // Empty state has <h2>, description, and primary 导入材料 CTA.
    const emptyState = host.querySelector('.empty-state')
    expect(emptyState).not.toBeNull()
    expect(emptyState!.querySelector('h2')?.textContent).toBe('还没有学习材料')
    const emptyCta = [...emptyState!.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('导入材料'),
    )
    expect(emptyCta).toBeDefined()

    // Header has unified 导入材料 CTA and 开始今日阅读 (no 插件导入 or 开始一轮阅读).
    expect(host.textContent).not.toContain('插件导入')
    expect(host.textContent).not.toContain('开始一轮阅读')
    expect(host.textContent).toContain('开始今日阅读')

    // Sync K6 invariant: empty library is neither studying nor locked.
    expect(panel.value!.studying).toBe(false)
    expect(panel.value!.locked).toBe(false)

    // Clicking empty-state CTA opens the single unified MaterialImport modal.
    emptyCta!.click()
    await settle()
    const dialogs = host.querySelectorAll('[role="dialog"]')
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0]!.getAttribute('aria-label')).toBe('导入材料')
    expect(host.querySelector('#material-importer')).not.toBeNull()

    // Workbench empty state (SourceEmptyState queue-empty) also provides a primary 导入材料 CTA.
    app?.unmount()
    document.body.replaceChildren()
    const wbEmpty = mountSourcePanel({ library: emptyLibrary(), workbench: makeWorkbench(true) })
    await settle()
    const wbEmptySection = wbEmpty.host.querySelector('.source-queue-empty')
    expect(wbEmptySection?.querySelector('h2')?.textContent).toBe('还没有学习材料')
    const wbEmptyCta = [
      ...(wbEmptySection?.querySelectorAll<HTMLButtonElement>('button') ?? []),
    ].find((btn) => btn.textContent?.includes('导入材料'))
    expect(wbEmptyCta).toBeDefined()
    wbEmptyCta!.click()
    await settle()
    expect(wbEmpty.host.querySelector('[role="dialog"][aria-label="导入材料"]')).not.toBeNull()
  })

  it('places unified 优先级 under 属性 in right Context Sidebar for both basic and workbench modes', async () => {
    const prepared = prepareSource(
      { title: 'Article', url: '', format: 'markdown', content: 'Body text' },
      now,
    )
    const lib = addSource(fixture(), prepared.source, prepared.asset)

    // Basic mode (no workbench.setPriority) -> #source-reading-priority inside Context Sidebar.
    const basic = mountSourcePanel({ library: lib })
    await settle()
    const basicSidebar = basic.host.querySelector('aside.source-context-panel')!
    expect(basicSidebar).not.toBeNull()
    expect(basicSidebar.querySelector('.source-context-heading')?.textContent).toBe('属性')
    const basicLabel = basicSidebar.querySelector('label[for="source-reading-priority"]')
    expect(basicLabel?.textContent).toBe('优先级')
    expect(basic.host.querySelector('.source-reader #source-reading-priority')).toBeNull()

    app?.unmount()
    document.body.replaceChildren()

    // Workbench mode (with workbench.setPriority) -> #source-study-priority in the exact same section with the exact same label.
    const wb = mountSourcePanel({ library: lib, workbench: makeWorkbench(true) })
    await settle()
    const wbSidebar = wb.host.querySelector('aside.source-context-panel')!
    expect(wbSidebar.querySelector('.source-context-heading')?.textContent).toBe('属性')
    const wbLabel = wbSidebar.querySelector('label[for="source-study-priority"]')
    expect(wbLabel?.textContent).toBe('优先级')
    expect(wb.host.querySelector('.source-reader #source-study-priority')).toBeNull()
  })

  it('removes permanent manual 保存阅读位置 button, shows 重试 only on error, uses sticky fallback excerpt bar, and removes MCP/FSRS jargon', async () => {
    const prepared = prepareSource(
      {
        title: 'Article',
        url: '',
        format: 'markdown',
        content: 'Sample reading body text for excerpts.',
      },
      now,
    )
    prepared.source.adaptiveReading = {
      intervalDays: 3,
      factor: 2,
      lastReadOn: '2026-10-14',
      readCount: 1,
      feedback: 'good',
    }
    const lib = addSource(fixture(), prepared.source, prepared.asset)
    const pending = new Map()
    const reading = makeReadingProgress(pending)
    const { host } = mountSourcePanel({ library: lib, reading, canShare: true })
    await settle()

    // No permanent manual 保存阅读位置 button; compact auto-saved status text remains.
    expect(host.textContent).not.toContain('保存阅读位置')
    expect(host.querySelector('.reading-progress')?.textContent).toContain('阅读位置会自动保存。')
    expect(
      [...host.querySelectorAll('.reading-progress button')].find(
        (btn) => btn.textContent?.trim() === '重试',
      ),
    ).toBeUndefined()

    // Bottom static excerpt bar is hidden when no text is selected.
    expect(host.querySelector('.source-excerpt-action')).toBeNull()

    // Selection actions use plain-language AI assistant label instead of MCP jargon.
    expect(readerMock.actions.map((action) => action.title)).toContain('发送给 AI 助手制卡')
    expect(readerMock.actions.map((action) => action.title)).not.toContain('通过 MCP 制卡')

    // Once text is selected, the compact sticky fallback bar appears with plain-language label.
    readerMock.emitSelect?.(prepared.source.id, 0, 14)
    await settle()
    const selectionDock = host.querySelector('.source-selection-dock')
    const fallbackBar = host.querySelector('.source-excerpt-action')
    expect(selectionDock).not.toBeNull()
    expect(fallbackBar).not.toBeNull()
    expect(selectionDock!.contains(fallbackBar)).toBe(true)
    expect(fallbackBar!.textContent).toContain('发送给 AI 助手制卡')
    expect(fallbackBar!.textContent).not.toContain('通过 MCP 制卡')

    // Opening the schedule modal shows 读完 · 安排下次 and has zero FSRS jargon.
    const scheduleBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '读完 · 安排下次',
    )!
    expect(scheduleBtn).toBeDefined()
    scheduleBtn.click()
    await settle()
    const scheduleDialog = host.querySelector('[role="dialog"][aria-label="读完 · 安排下次"]')
    expect(scheduleDialog).not.toBeNull()
    expect(scheduleDialog!.textContent).toContain('卡片仍按各自的复习计划安排')
    expect(scheduleDialog!.textContent).not.toContain('FSRS')

    // When a reading save error occurs, show 重试 button wired to reading.flush().
    app?.unmount()
    document.body.replaceChildren()
    const errorMap = new Map([[prepared.source.id, { error: new Error('保存失败') }]])
    const errorReading = makeReadingProgress(errorMap)
    const errored = mountSourcePanel({ library: lib, reading: errorReading })
    await settle()
    const retryBtn = [
      ...errored.host.querySelectorAll<HTMLButtonElement>('.reading-progress button'),
    ].find((btn) => btn.textContent?.trim() === '重试')
    expect(retryBtn).toBeDefined()
    retryBtn!.click()
    expect(errorReading.flush).toHaveBeenCalledOnce()
  })

  it('preserves exposed locked and studying invariants across reader ready, busy, and error states (sync K6)', async () => {
    const prepared = prepareSource(
      { title: 'Article', url: '', format: 'markdown', content: 'Body text' },
      now,
    )
    const lib = addSource(fixture(), prepared.source, prepared.asset)
    const shouldFail = ref(false)
    const { panel, busy, scope } = mountSourcePanel({
      library: lib,
      read: async () => {
        if (shouldFail.value) throw new Error('Read failed')
        return 'Body text'
      },
    })
    await settle()

    expect(panel.value!.studying).toBe(true)
    expect(panel.value!.locked).toBe(false)

    // Reader becoming unready locks panel while still studying.
    readerMock.ready!.value = false
    await settle()
    expect(panel.value!.studying).toBe(true)
    expect(panel.value!.locked).toBe(true)

    readerMock.ready!.value = true
    await settle()
    expect(panel.value!.locked).toBe(false)

    // Busy locks panel.
    busy.value = true
    await settle()
    expect(panel.value!.locked).toBe(true)
    busy.value = false
    await settle()
    expect(panel.value!.locked).toBe(false)

    // Read error clears both studying and locked so sync/navigation is never stuck.
    shouldFail.value = true
    scope.value = 'local:errored'
    await settle()
    expect(panel.value!.studying).toBe(false)
    expect(panel.value!.locked).toBe(false)
  })
})
