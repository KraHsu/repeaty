// @vitest-environment happy-dom
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import CollectionPanel from './CollectionPanel.vue'
import { cardViews, saveNote, type CardView, type Library } from '../core/model'
import { fixture, input, now } from '../core/test-fixtures'
import { setLocale } from '../i18n'

const capturedDropdowns = vi.hoisted(() => ({
  byTrigger: new Map<string, { label?: string; disabled?: boolean; onSelect?: () => void }[]>(),
}))

vi.mock('@nuxt/ui/components/DropdownMenu.vue', async () => {
  const { defineComponent, h, onMounted, onUpdated, ref } = await import('vue')
  return {
    default: defineComponent({
      props: ['items'],
      setup(props, { slots }) {
        const root = ref<HTMLElement | null>(null)
        const sync = () => {
          const trigger = root.value?.querySelector('button')
          const key =
            trigger?.getAttribute('aria-label') ?? trigger?.textContent?.trim() ?? 'unknown'
          capturedDropdowns.byTrigger.set(
            key,
            (props.items ?? []) as {
              label?: string
              disabled?: boolean
              onSelect?: () => void
            }[],
          )
        }
        onMounted(sync)
        onUpdated(sync)
        return () => h('div', { ref: root, class: 'mock-dropdown' }, slots.default?.())
      },
    }),
  }
})

let app: App | undefined
let host: HTMLDivElement
const originalMatchMedia = window.matchMedia

function mockDesktopViewport() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('min-width'),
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

async function flush() {
  for (let i = 0; i < 6; i++) await nextTick()
}

beforeEach(() => {
  setLocale('zh-CN')
  capturedDropdowns.byTrigger.clear()
  mockDesktopViewport()
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  host.remove()
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  })
  vi.restoreAllMocks()
})

async function mountPanel(library: Library) {
  const views = cardViews(library)
  const onEdit = vi.fn()
  const onDelete = vi.fn()
  const onReset = vi.fn()
  const onBalance = vi.fn()
  const change = vi.fn(async () => true)
  const batchEdit = vi.fn(async () => true)
  app = createApp({
    render: () =>
      h(CollectionPanel, {
        library,
        now,
        busy: false,
        queryCards: async () => ({
          cards: views,
          total: views.length,
          eligible: views.length,
          studyIds: views.map((card) => card.id),
        }),
        change,
        batchEdit,
        saveSearch: async () => true,
        deleteSearch: async () => true,
        onEdit,
        onDelete,
        onReset,
        onBalance,
      }),
  })
  app.use(createPinia()).mount(host)
  await flush()
  return { views, onEdit, onDelete, onReset, onBalance, change, batchEdit }
}

function findButton(label: string, root: ParentNode = host) {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === label,
  )
}

describe('CollectionPanel streamlined batch bar and unified row behavior', () => {
  it('unifies row click to inspect, double-click to edit, and collapses row actions into a single menu trigger', async () => {
    const library = saveNote(
      fixture({ front: 'Card One', back: 'Answer One' }),
      {
        ...input,
        front: 'Card Two',
        back: 'Answer Two',
      },
      undefined,
      false,
      now,
    )
    const { views, onEdit } = await mountPanel(library)

    const rows = [...host.querySelectorAll<HTMLTableRowElement>('tbody tr')]
    expect(rows).toHaveLength(2)

    // Each row has only a single overflow menu button instead of 4-5 permanent icon buttons.
    expect(rows[0]!.querySelectorAll('.row-actions button')).toHaveLength(1)
    expect(rows[0]!.querySelector('.row-menu-trigger')?.getAttribute('aria-label')).toBe('更多操作')

    // Clicking the card title inspects the card rather than jumping straight to edit.
    rows[1]!.querySelector<HTMLButtonElement>('.card-row-title')!.click()
    await flush()
    expect(onEdit).not.toHaveBeenCalled()
    expect(host.querySelector('.card-inspector')?.textContent).toContain('Card Two')

    // Double-clicking a row edits the card.
    rows[1]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await flush()
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(views[1] as CardView)

    // Row menu exposes Edit / Suspend / Delete cleanly and invokes edit when chosen.
    const rowItems = capturedDropdowns.byTrigger.get('更多操作') ?? []
    expect(rowItems.map((item) => item.label)).toEqual(['编辑', '暂停', '删除'])
    rowItems[0]!.onSelect?.()
    expect(onEdit).toHaveBeenCalledTimes(2)
  })

  it('previews Markdown rows as plain text with a deck colour dot and a full-name tooltip', async () => {
    const library = fixture({
      front: '什么是 **CAP 定理**？',
      back: '- **穿透**：查询 `key`\n\n```ts\nconst n = 1\n```',
      format: 'markdown',
    })
    library.decks[0]!.color = 'rose'
    await mountPanel(library)
    const row = host.querySelector<HTMLTableRowElement>('tbody tr')!
    expect(row.querySelector('.card-row-title')?.textContent?.trim()).toBe('什么是 CAP 定理？')
    expect(row.querySelector('.card-row-answer')?.textContent?.trim()).toBe(
      '穿透：查询 key const n = 1',
    )
    const deck = row.querySelector('.card-row-deck-name')!
    expect(deck.getAttribute('title')).toBe('Test')
    expect(deck.querySelector('.deck-dot')?.getAttribute('data-deck-color')).toBe('rose')
    // Review moved to the page header; the toolbar keeps search tools inline.
    expect(findButton('复习')).toBeUndefined()
    expect(host.querySelector('.library-toolbar .collection-search-tools')).not.toBeNull()
  })

  it('streamlines batch actions into smart suspend/resume, Move/Tags drawer, More menu, and scoped delete label', async () => {
    // Reversed note generates 2 cards from 1 note, so selecting 1 card still deletes 1 note (2 cards total).
    const library = fixture({ type: 'reversed', front: 'Front', back: 'Back' })
    const { onDelete, change } = await mountPanel(library)

    // Select the first card checkbox (1 card of a 2-card reversed note).
    const rowCheckboxes = [...host.querySelectorAll<HTMLButtonElement>('tbody [role="checkbox"]')]
    expect(rowCheckboxes).toHaveLength(2)
    rowCheckboxes[0]!.click()
    await flush()

    const batchPanel = host.querySelector('.batch-panel')!
    expect(batchPanel).not.toBeNull()

    // Smart suspend button shows 暂停所选 when active cards are selected (no simultaneous 恢复所选 button).
    const suspendBtn = findButton('暂停所选', batchPanel)!
    expect(suspendBtn).toBeDefined()
    expect(findButton('恢复所选', batchPanel)).toBeUndefined()
    suspendBtn.click()
    await flush()
    expect(change).toHaveBeenCalledWith([library.cards[0]!.id], 'suspend')

    // Move / Tags… opens the existing batch editor drawer.
    expect(batchPanel.querySelector('.batch-edit-drawer')).toBeNull()
    const moveTagsBtn = findButton('移动 / 标签…', batchPanel)!
    expect(moveTagsBtn).toBeDefined()
    moveTagsBtn.click()
    await flush()
    expect(batchPanel.querySelector('.batch-edit-drawer')).not.toBeNull()
    expect(batchPanel.textContent).toContain('应用笔记修改')

    // Secondary batch actions live inside the 更多 dropdown menu.
    const moreItems = capturedDropdowns.byTrigger.get('更多') ?? []
    expect(moreItems.map((item) => item.label)).toEqual([
      '今天暂缓',
      '取消暂缓',
      '清除顽固标记',
      '恢复为新卡',
      '均衡安排新卡',
    ])

    // Danger delete button explicitly states note and total affected card scope (1 note = 2 cards).
    const deleteBtn = batchPanel.querySelector<HTMLButtonElement>('button[data-variant="danger"]')!
    expect(deleteBtn.textContent?.trim()).toBe('删除 1 条内容（共 2 张卡片）')
    deleteBtn.click()
    await flush()
    expect(onDelete).toHaveBeenCalledWith([library.notes[0]!.id])
  })

  it('adapts the smart toggle button to Resume when all selected cards are suspended', async () => {
    const library = fixture({ front: 'Suspended card', back: 'Back' })
    library.cards[0]!.suspended = true
    const { change } = await mountPanel(library)

    host.querySelector<HTMLButtonElement>('tbody [role="checkbox"]')!.click()
    await flush()

    const batchPanel = host.querySelector('.batch-panel')!
    const resumeBtn = findButton('恢复所选', batchPanel)!
    expect(resumeBtn).toBeDefined()
    expect(findButton('暂停所选', batchPanel)).toBeUndefined()
    resumeBtn.click()
    await flush()
    expect(change).toHaveBeenCalledWith([library.cards[0]!.id], 'resume')
  })
})
