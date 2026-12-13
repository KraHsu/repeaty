// @vitest-environment happy-dom
import { createPinia, disposePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, effectScope, h, nextTick, ref } from 'vue'
import { useLogs } from '../../logs'
import { resetNavigationPreferences, setNavigationPreference } from '../../navigation-preferences'
import LogPanel from '../../components/logs/LogPanel.vue'
import { useMobileShell } from '../useMobileShell'
import MobileCommandBar from './MobileCommandBar.vue'
import MobileTopBar from './MobileTopBar.vue'

const mockState = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
  workspaceBrowser: {} as unknown,
  workspacePendingCount: { value: 0 },
  workspaceDetectionError: { value: false },
}))

vi.mock('../context', () => ({ useApplication: () => mockState.application }))
vi.mock('../../edition', () => ({ desktopEdition: false }))
vi.mock('@repeaty-platform', async () => {
  const { ref } = await import('vue')
  mockState.workspacePendingCount = ref(0)
  mockState.workspaceDetectionError = ref(false)
  return {
    get WorkspaceBrowser() {
      return mockState.workspaceBrowser
    },
    get workspacePendingCount() {
      return mockState.workspacePendingCount
    },
    get workspaceDetectionError() {
      return mockState.workspaceDetectionError
    },
    createExportFile: undefined,
  }
})

const cleanups: Array<() => void> = []

afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  mockState.workspaceBrowser = {}
  mockState.workspacePendingCount.value = 0
  mockState.workspaceDetectionError.value = false
  resetNavigationPreferences()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function createApplicationMock(overrides: Record<string, unknown> = {}) {
  const tab = ref<
    | 'overview'
    | 'cards'
    | 'sources'
    | 'history'
    | 'data'
    | 'workspace'
    | 'plugins'
    | 'settings'
    | 'plugin-page'
  >('overview')
  const review = ref<unknown>(undefined)
  const mixed = ref<unknown>(undefined)
  const modal = ref<string | null>(null)
  const selectedDeck = ref('deck-1')
  const library = ref({
    decks: [
      { id: 'deck-1', name: '英语词汇' },
      { id: 'deck-2', name: '历史常识' },
    ],
    notes: [],
    cards: [],
    sources: [],
    practices: [{ id: 'p-1' }],
    reviews: [],
  })
  const cards = ref([{ id: 'c-1' }, { id: 'c-2' }])
  const due = ref([
    { id: 'c-1', deckId: 'deck-1' },
    { id: 'c-2', deckId: 'deck-1' },
    { id: 'c-3', deckId: 'deck-2' },
    { id: 'c-4', deckId: 'deck-2' },
    { id: 'c-5', deckId: 'deck-2' },
  ])
  const deckStates = ref(
    new Map([
      [
        'deck-1',
        {
          total: 2,
          newTotal: 0,
          newReady: 0,
          learningReady: 0,
          reviewReady: 2,
          ready: 2,
          future: 0,
          limited: 0,
          suspended: 0,
          buried: 0,
        },
      ],
      [
        'deck-2',
        {
          total: 3,
          newTotal: 0,
          newReady: 0,
          learningReady: 0,
          reviewReady: 3,
          ready: 3,
          future: 0,
          limited: 0,
          suspended: 0,
          buried: 0,
        },
      ],
    ]),
  )
  const readyReading = ref<Array<{ id: string }>>([])
  const pluginPages = ref<
    Array<{
      key: string
      pluginId: string
      contribution: { id: string; title: string; description?: string }
    }>
  >([
    {
      key: 'review-history/answers',
      pluginId: 'review-history',
      contribution: { id: 'answers', title: '答题历史' },
    },
  ])
  const activePluginPage = ref<unknown>(undefined)
  const canUndoAction = ref(true)
  const canRedoAction = ref(false)
  const shortcutLocked = ref(false)

  const app = {
    library,
    busy: ref(false),
    tab,
    review,
    mixed,
    modal,
    selectedDeck,
    cards,
    due,
    deckStates,
    readyReading,
    pluginPages,
    activePluginPage,
    pageTitle: ref('学习概览'),
    shortcutLocked,
    canUndoAction,
    undoTitle: ref('撤销：评分 · Ctrl / ⌘ Z'),
    canRedoAction,
    redoTitle: ref('重做：评分 · Ctrl / ⌘ Shift Z'),
    navigate: vi.fn((next: typeof tab.value, after?: () => void) => {
      tab.value = next
      after?.()
    }),
    openDeck: vi.fn(),
    openHistory: vi.fn(() => {
      tab.value = 'history'
    }),
    openPluginPage: vi.fn(),
    startReading: vi.fn(),
    startReview: vi.fn(),
    editDeck: vi.fn(),
    editCard: vi.fn(),
    undoLastAction: vi.fn(),
    redoLastAction: vi.fn(),
    ...overrides,
  }
  mockState.application = app
  return app
}

function mountShell(initialOpen = false) {
  const pinia = createPinia()
  const logs = useLogs(pinia)
  const open = ref(initialOpen)
  const host = document.createElement('div')
  document.body.append(host)

  const Root = defineComponent({
    setup() {
      return () =>
        h('div', { class: 'app-layout mobile-shell' }, [
          h(MobileTopBar, {
            pageGridOpen: open.value,
            onTogglePageGrid: () => {
              open.value = !open.value
            },
          }),
          h(MobileCommandBar, {
            open: open.value,
            teleport: true,
            onToggle: () => {
              open.value = !open.value
            },
            onClose: () => {
              open.value = false
            },
          }),
        ])
    },
  })

  const app = createApp(Root).use(pinia)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
    host.remove()
  })
  return { host, open, logs }
}

it('tracks matchMedia reactively in useMobileShell, stays false on desktop, and cleans up on scope dispose', async () => {
  let changeListener: ((event: MediaQueryListEvent) => void) | undefined
  const removeEventListener = vi.fn()
  const addEventListener = vi.fn(
    (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      changeListener = listener
    },
  )
  const media = {
    matches: true,
    media: '(max-width: 720px)',
    addEventListener,
    removeEventListener,
  }
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  )

  const desktopScope = effectScope()
  const desktopShell = desktopScope.run(() => useMobileShell({ desktop: true }))!
  expect(desktopShell.isMobileShell.value).toBe(false)
  desktopShell.openPageGrid()
  expect(desktopShell.pageGridOpen.value).toBe(false)
  desktopScope.stop()

  const webScope = effectScope()
  const webShell = webScope.run(() => useMobileShell({ desktop: false }))!
  expect(webShell.isMobileShell.value).toBe(true)
  webShell.openPageGrid()
  expect(webShell.pageGridOpen.value).toBe(true)

  changeListener?.({ matches: false } as MediaQueryListEvent)
  await nextTick()
  expect(webShell.isMobileShell.value).toBe(false)
  expect(webShell.pageGridOpen.value).toBe(false)

  webScope.stop()
  expect(removeEventListener).toHaveBeenCalledWith('change', changeListener)
})

it('uses focused deck count and startReview(deckId) on Mobile Overview CTA (P0-A1) and keeps trailing Add Card consistent on Settings (P0-A9)', async () => {
  const application = createApplicationMock()
  mockState.workspacePendingCount.value = 3
  const { host, open, logs } = mountShell(false)

  // MobileTopBar preserves Repeaty brand mark, uses concrete undoTitle aria-label, and adds zero extra icons.
  const brandMark = host.querySelector('.mobile-topbar .brand-mark svg')
  expect(brandMark).not.toBeNull()
  expect(host.querySelector('.mobile-topbar__title')?.textContent).toBe('学习概览')
  const topUndo = host.querySelector<HTMLButtonElement>('.mobile-topbar__actions button')!
  expect(topUndo.getAttribute('aria-label')).toBe('撤销：评分 · Ctrl / ⌘ Z')

  // P0-A1: Overview CTA counts focused deck (2), NOT library-wide due (5), and starts focused deck.
  expect(host.querySelector('.mobile-cmdbar__badge')?.textContent).toBe('3')
  const overviewCta = host.querySelector<HTMLButtonElement>('.mobile-cmdbar__cta')!
  expect(overviewCta.textContent).toContain('开始复习 · 英语词汇')
  expect(overviewCta.textContent).toContain('2')
  overviewCta.click()
  expect(application.startReview).toHaveBeenCalledExactlyOnceWith('deck-1')

  // Switching focused deck updates CTA deck name, count, and target deck ID.
  application.selectedDeck.value = 'deck-2'
  await nextTick()
  expect(overviewCta.textContent).toContain('开始复习 · 历史常识')
  expect(overviewCta.textContent).toContain('3')
  overviewCta.click()
  expect(application.startReview).toHaveBeenLastCalledWith('deck-2')

  // When focused deck has cards but 0 ready and no ready reading, CTA browses that deck (no empty review dead-end).
  application.deckStates.value = new Map([
    [
      'deck-2',
      {
        total: 3,
        newTotal: 0,
        newReady: 0,
        learningReady: 0,
        reviewReady: 0,
        ready: 0,
        future: 3,
        limited: 0,
        suspended: 0,
        buried: 0,
      },
    ],
  ])
  await nextTick()
  expect(overviewCta.textContent).toContain('浏览卡组')
  overviewCta.click()
  expect(application.openDeck).toHaveBeenCalledWith({ id: 'deck-2', name: '历史常识' })

  // P0-A9: On Settings page, trailing right button stays Add card (does NOT mutate into Undo).
  application.tab.value = 'settings'
  await nextTick()
  const trailingButtons = host.querySelectorAll<HTMLButtonElement>('.mobile-cmdbar__icon-btn')
  const trailingBtn = trailingButtons[trailingButtons.length - 1]!
  expect(trailingBtn.getAttribute('aria-label')).toBe('添加卡片')
  trailingBtn.click()
  expect(application.editCard).toHaveBeenCalledOnce()
  expect(application.undoLastAction).not.toHaveBeenCalled()

  // Empty library switches Overview CTA to Create deck.
  application.tab.value = 'overview'
  application.library.value = { ...application.library.value, decks: [] }
  await nextTick()
  const emptyCta = host.querySelector<HTMLButtonElement>('.mobile-cmdbar__cta')!
  expect(emptyCta.textContent).toContain('创建卡组')
  emptyCta.click()
  expect(application.editDeck).toHaveBeenCalledOnce()

  // Cards tab shows search CTA with total card count and focuses card search input.
  application.library.value = {
    ...application.library.value,
    decks: [{ id: 'deck-1', name: '英语词汇' }],
  }
  application.tab.value = 'cards'
  const searchWrap = document.createElement('div')
  searchWrap.className = 'search-field'
  const searchInput = document.createElement('input')
  searchWrap.append(searchInput)
  host.append(searchWrap)
  await nextTick()

  const searchBtn = host.querySelector<HTMLButtonElement>('.mobile-cmdbar__search')!
  expect(searchBtn.textContent).toContain('搜索卡片')
  expect(searchBtn.textContent).toContain('2')
  searchBtn.click()
  expect(document.activeElement).toBe(searchInput)

  // Sources tab shows Start today's reading when sources are ready.
  application.tab.value = 'sources'
  application.readyReading.value = [{ id: 's-1' }]
  await nextTick()
  const sourceCta = host.querySelector<HTMLButtonElement>('.mobile-cmdbar__cta')!
  expect(sourceCta.textContent).toContain('开始今日阅读')
  sourceCta.click()
  expect(application.startReading).toHaveBeenCalledOnce()

  // Top bar switcher toggles Page Grid sheet; active review hides both bars.
  host.querySelector<HTMLButtonElement>('.mobile-topbar__switcher')!.click()
  await nextTick()
  expect(open.value).toBe(true)

  // Quick log button opens log panel.
  logs.appendLog({ level: 'error', channel: 'system', summary: '测试错误' })
  await nextTick()
  expect(host.querySelector('.mobile-topbar__badge')?.textContent).toBe('1')

  application.review.value = { deckId: 'deck-1' }
  await nextTick()
  expect(host.querySelector('.mobile-topbar')).toBeNull()
  expect(host.querySelector('.mobile-command-bar-shell')).toBeNull()
})

it('generalizes attentionCount across menu badge and grid tiles and preserves 3 section headings under custom order', async () => {
  const attention = ref({
    items: [],
    count: 3,
    syncing: false,
    visible: true,
    tone: 'warning' as const,
    workspacePendingCount: 2,
    hasWorkspaceDetectionError: false,
    syncPendingCount: 4,
    syncUnresolvedConflictCount: 0,
    syncHasConflicts: false,
    syncHasError: false,
    hasAutoBackupError: true,
    mobileBadgeCount: 7,
    hasMobileBadgeError: true,
  })
  const application = createApplicationMock({ attention })
  mockState.workspacePendingCount.value = 2
  const { host, open, logs } = mountShell(true)
  await nextTick()

  // Menu trigger badge generalizes files (2) + sync (4) + backup error (1) = 7.
  expect(host.querySelector('.mobile-cmdbar__badge')?.textContent).toBe('7')

  const dialog = document.querySelector<HTMLElement>('#mobile-page-grid-sheet[role="dialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.hasAttribute('data-app-modal-content')).toBe(true)
  expect(dialog.querySelector('.mobile-sheet__brand .brand-mark svg')).not.toBeNull()

  const nav = dialog.querySelector<HTMLElement>('#primary-navigation.main-nav')!
  expect(nav).not.toBeNull()
  expect(nav.querySelectorAll('.mobile-grid-section')).toHaveLength(3)
  expect(
    [...nav.querySelectorAll('.mobile-grid-heading')].map((el) => el.textContent?.trim()),
  ).toEqual(['学习', '资料库', '系统'])
  expect(nav.querySelector('[data-navigation-id="overview"]')?.getAttribute('aria-current')).toBe(
    'page',
  )
  expect(nav.querySelector('.workspace-nav .mobile-grid-tile__badge')?.textContent).toBe('2')
  expect(nav.querySelector('.settings-nav .mobile-grid-tile__badge')?.textContent).toBe('4')
  expect(
    nav.querySelector('[data-navigation-id="data"] .mobile-grid-tile__badge')?.textContent,
  ).toBe('!')
  expect(nav.querySelector('[data-plugin-page="review-history/answers"]')).not.toBeNull()

  // Pointerdown inside sheet + pointerup on scrim MUST NOT dismiss (0.27 rule).
  const scrim = document.querySelector<HTMLElement>('[data-mobile-sheet-scrim]')!
  dialog.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0, pointerId: 1 }),
  )
  scrim.dispatchEvent(
    new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0, pointerId: 1 }),
  )
  await nextTick()
  expect(open.value).toBe(true)

  // Pointerdown + pointerup both on scrim dismisses the sheet.
  scrim.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0, pointerId: 2 }),
  )
  scrim.dispatchEvent(
    new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0, pointerId: 2 }),
  )
  await nextTick()
  expect(open.value).toBe(false)

  // Reopen and verify Escape closes the sheet.
  open.value = true
  await nextTick()
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  await nextTick()
  expect(open.value).toBe(false)

  // Reopen, click plugin page tile and quick log action.
  open.value = true
  await nextTick()
  document.querySelector<HTMLButtonElement>('[data-plugin-page="review-history/answers"]')!.click()
  await nextTick()
  expect(application.openPluginPage).toHaveBeenCalledWith('review-history', 'answers')
  expect(open.value).toBe(false)

  open.value = true
  await nextTick()
  const logQuickBtn = [
    ...document.querySelectorAll<HTMLButtonElement>('.mobile-quick-action'),
  ].find((btn) => btn.textContent?.includes('输出日志'))!
  logQuickBtn.click()
  await nextTick()
  expect(logs.open.value).toBe(true)
  expect(open.value).toBe(false)

  // Custom navigation order preserves 3 section headings while reordering within each section.
  setNavigationPreference('order', ['cards', 'overview', 'help', 'settings'])
  setNavigationPreference('hidden', ['data'])
  open.value = true
  await nextTick()
  expect(document.querySelectorAll('#primary-navigation .mobile-grid-section')).toHaveLength(3)
  const orderedIds = [
    ...document.querySelectorAll<HTMLElement>('#primary-navigation [data-navigation-id]'),
  ].map((el) => el.dataset.navigationId)
  expect(orderedIds.slice(0, 2)).toEqual(['cards', 'overview'])
  expect(orderedIds.indexOf('help')).toBeLessThan(orderedIds.indexOf('settings'))
  expect(orderedIds).not.toContain('data')
})

it('presents LogPanel as a full-height bottom sheet without the drag resizer in mobile shell mode', async () => {
  const pinia = createPinia()
  const logs = useLogs(pinia)
  logs.openLogPanel()

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(LogPanel, {
        height: 280,
        maxHeight: 500,
        resizing: false,
        mobileSheet: true,
      }),
  }).use(pinia)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
    host.remove()
  })

  await nextTick()
  const sheet = host.querySelector<HTMLElement>('.log-panel.log-panel-mobile-sheet')!
  expect(sheet).not.toBeNull()
  expect(sheet.hasAttribute('data-app-modal-content')).toBe(true)
  expect(sheet.getAttribute('role')).toBe('dialog')
  expect(sheet.style.height).toBe('')
  expect(host.querySelector('.log-panel-resizer')).toBeNull()
  expect(host.querySelector('.log-panel-grabber')).not.toBeNull()

  const scrim = host.querySelector<HTMLElement>('.log-panel-scrim')!
  scrim.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, button: 0, pointerId: 3 }),
  )
  scrim.dispatchEvent(
    new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0, pointerId: 3 }),
  )
  await nextTick()
  expect(logs.open.value).toBe(false)
})

it('uses the reactive openAddSource callback instead of querying DOM when adding a source on mobile', async () => {
  const openAddSource = vi.fn()
  const application = createApplicationMock({ openAddSource })
  application.tab.value = 'sources'
  const { host } = mountShell(false)
  await nextTick()

  const trailingBtn = host.querySelector<HTMLButtonElement>(
    '.mobile-cmdbar__icon-btn[aria-label="收集材料"]',
  )!
  expect(trailingBtn).not.toBeNull()
  trailingBtn.click()
  await nextTick()
  expect(openAddSource).toHaveBeenCalledTimes(1)
})
