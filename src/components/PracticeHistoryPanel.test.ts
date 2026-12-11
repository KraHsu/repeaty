// @vitest-environment happy-dom
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PracticeHistoryPanel from './PracticeHistoryPanel.vue'
import { practiceHistoryFixture } from '../../tests/fixtures/practice-history'
import { summarizeAttempt } from '../core/practice-data'

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function mockWideViewport(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function mockMobileViewport() {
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
}

describe('PracticeHistoryPanel', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('shows KPI summary stats and renders the wide-screen inspector with attempt switching', async () => {
    mockWideViewport(true)
    const library = practiceHistoryFixture(3)
    const firstPractice = library.practices[0]!
    const extraAttempt = {
      ...library.attempts[0]!,
      id: 'attempt-second-submission',
      practiceId: firstPractice.id,
      submittedAt: '2026-06-15T12:00:00.000Z',
      code: 'def second_solution(): return 42',
    }
    library.attempts.push(extraAttempt)

    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(PracticeHistoryPanel, { library })
    app.use(createPinia())
    try {
      app.mount(host)
      await settle()

      const kpiValues = [...host.querySelectorAll('.history-kpi-card dd')].map((el) =>
        el.textContent?.trim(),
      )
      expect(kpiValues[0]).toBe('3')

      const inspector = host.querySelector('.history-inspector')
      expect(inspector).not.toBeNull()
      // Lazy-load invariant: no attempt code is rendered before user selects a practice
      expect(host.querySelector('.attempt-code')).toBeNull()
      expect(inspector?.querySelector('.history-inspector-empty')).not.toBeNull()

      // Click the shell for the practice that has 2 attempts
      const shells = [...host.querySelectorAll<HTMLElement>('.history-record-shell')]
      const targetIndex = library.practices
        .slice()
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .findIndex((p) => p.id === firstPractice.id)
      shells[targetIndex]!.click()
      await settle()

      expect(inspector?.querySelector('.history-inspector-title')?.textContent?.trim()).toBeTruthy()
      const tabs = [...inspector!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      expect(tabs).toHaveLength(2)
      expect(inspector?.querySelector('code')?.textContent).toBe('def second_solution(): return 42')

      tabs[0]!.click()
      await settle()
      expect(inspector?.querySelector('code')?.textContent).toBe(library.attempts[0]!.code)
    } finally {
      app.unmount()
      host.remove()
    }
  })

  it('guards past code behind a spoiler gate when the same card has an active practice', async () => {
    mockWideViewport(true)
    const library = practiceHistoryFixture(2)
    const latest = library.practices
      .slice()
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]!
    const past = library.practices.find((p) => p.id !== latest.id)!
    // Make both belong to the same card and leave the latest practice unfinished
    past.cardId = latest.cardId
    delete latest.completedAt

    const fullAttempts = new Map(library.attempts.map((a) => [a.id, a]))
    const summarizedLibrary = {
      ...library,
      attempts: library.attempts.map(summarizeAttempt),
    }
    const getAttempt = vi.fn(async (id: string) => fullAttempts.get(id)!)
    const onReveal = vi.fn()

    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(PracticeHistoryPanel, {
      library: summarizedLibrary,
      getAttempt,
      onReveal,
    })
    app.use(createPinia())
    try {
      app.mount(host)
      await settle()

      expect(getAttempt).not.toHaveBeenCalled()
      expect(onReveal).not.toHaveBeenCalled()

      // Selecting the practice row still guards behind spoiler protection
      host.querySelector<HTMLElement>('.history-record-shell')!.click()
      await settle()

      expect(getAttempt).not.toHaveBeenCalled()
      expect(onReveal).not.toHaveBeenCalled()
      expect(host.querySelector('.history-spoiler-gate')).not.toBeNull()

      const revealBtn = host.querySelector<HTMLButtonElement>('.history-spoiler-gate button')!
      revealBtn.click()
      await settle()

      expect(getAttempt).toHaveBeenCalledTimes(1)
      expect(onReveal).toHaveBeenCalledWith(latest.id)
      expect(host.querySelector('.history-inspector code')).not.toBeNull()
    } finally {
      app.unmount()
      host.remove()
    }
  })

  it('uses list-to-detail drill-down on mobile viewports with attempt switching and back navigation', async () => {
    mockMobileViewport()
    const library = practiceHistoryFixture(3)
    const firstPractice = library.practices[0]!
    library.attempts.push({
      ...library.attempts[0]!,
      id: 'attempt-mobile-second',
      practiceId: firstPractice.id,
      submittedAt: '2026-06-15T12:00:00.000Z',
      code: 'def mobile_second(): return 7',
    })

    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(PracticeHistoryPanel, { library })
    app.use(createPinia())
    try {
      app.mount(host)
      await settle()

      expect(host.querySelector('.history-inspector')).toBeNull()
      expect(host.querySelector('.history-mobile-detail-header')).toBeNull()
      expect(host.querySelector('.attempt-code')).toBeNull()

      const shells = [...host.querySelectorAll<HTMLElement>('.history-record-shell')]
      const targetIndex = library.practices
        .slice()
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .findIndex((p) => p.id === firstPractice.id)
      shells[targetIndex]!.click()
      await settle()

      expect(host.querySelector('.history-mobile-detail-active')).not.toBeNull()
      expect(host.querySelector('.history-mobile-detail-header')).not.toBeNull()
      const inspector = host.querySelector('.history-inspector.is-mobile-detail')!
      expect(inspector).not.toBeNull()
      expect(inspector.querySelector('code')?.textContent).toBe('def mobile_second(): return 7')

      const tabs = [...inspector.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      expect(tabs).toHaveLength(2)
      tabs[0]!.click()
      await settle()
      expect(inspector.querySelector('code')?.textContent).toBe(library.attempts[0]!.code)

      host.querySelector<HTMLButtonElement>('.history-mobile-back')!.click()
      await settle()
      expect(host.querySelector('.history-inspector')).toBeNull()
      expect(host.querySelector('.history-mobile-detail-header')).toBeNull()
    } finally {
      app.unmount()
      host.remove()
    }
  })
})
