// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, ref } from 'vue'
import { emptyLibrary } from '../../core/model'
import { useSourcePanelState, type SourcePanelProps } from './useSourcePanelState'

vi.mock('../../edition', () => ({ desktopEdition: false }))

const originalMatchMedia = window.matchMedia
afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  })
  vi.restoreAllMocks()
})

it('initializes cleanly on mobile viewports without round TDZ and tracks round state reactively', () => {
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

  const props: SourcePanelProps = {
    library: emptyLibrary(),
    busy: false,
    scope: 'local:mobile',
    reading: {
      pending: new Map(),
      errors: new Map(),
      acknowledge: vi.fn(),
      holdForAction: vi.fn(async () => true),
      retry: vi.fn(async () => true),
    } as unknown as SourcePanelProps['reading'],
    now: new Date('2026-12-13T10:00:00Z'),
    canUndoReading: false,
    arrangeBatch: vi.fn(async () => true),
    undoReading: vi.fn(async () => true),
    read: vi.fn(async () => ''),
    save: vi.fn(async () => true),
    updateDetails: vi.fn(async () => true),
    saveExcerpt: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    arrange: vi.fn(async () => true),
    saveReading: vi.fn(async () => true),
  }

  let state!: ReturnType<typeof useSourcePanelState>
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    setup() {
      state = useSourcePanelState(
        props,
        {
          onCreate: vi.fn(),
          onShare: vi.fn(),
          onClearNotice: vi.fn(),
          onStartHandled: vi.fn(),
          onSessionDone: vi.fn(),
          onActivity: vi.fn(),
          onSettings: vi.fn(),
        },
        {
          readerPane: ref(undefined),
          contextSidebar: ref(undefined),
          collectionImport: ref(undefined),
        },
      )
      return () => h('div')
    },
  })
  app.mount(host)

  try {
    expect(state.mobile.isMobile.value).toBe(true)
    expect(state.mobile.mobileReaderActive.value).toBe(false)
    expect(state.mobile.mobileListHidden.value).toBe(true)

    state.rounds.round.value = { entries: [], cursor: 0 }
    expect(state.rounds.inRound.value).toBe(true)
    expect(state.mobile.mobileReaderActive.value).toBe(true)
    expect(state.mobile.mobileListHidden.value).toBe(false)
  } finally {
    app.unmount()
    host.remove()
  }
})
