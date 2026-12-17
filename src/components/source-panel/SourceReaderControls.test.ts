// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import SourceReaderControls from './SourceReaderControls.vue'
import { prepareSource } from '../../core/sources'
import { now } from '../../core/test-fixtures'
import type { SourceQueueState } from '../../core/source-queue'

const capturedMenus = vi.hoisted(() => [] as Array<{ label: string; items: DropdownMenuItem[][] }>)

vi.mock('@nuxt/ui/components/DropdownMenu.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['items', 'content'],
      setup(props, { slots }) {
        return () => {
          const trigger = slots.default?.()
          const flat = ((props.items ?? []) as DropdownMenuItem[][]).flat()
          return h('div', { class: 'mock-dropdown' }, [
            trigger,
            h(
              'div',
              { role: 'menu', 'data-mock-menu': 'true' },
              flat.map((item) =>
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    'data-color': item.color ?? '',
                    disabled: Boolean(item.disabled),
                    onClick: () => item.onSelect?.(new Event('select')),
                  },
                  item.label,
                ),
              ),
            ),
          ])
        }
      },
    }),
  }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  capturedMenus.length = 0
  vi.restoreAllMocks()
})

function mountControls(overrides: Partial<Record<string, unknown>> = {}) {
  const prepared = prepareSource(
    {
      title: 'Incremental Reading Guide',
      url: 'https://example.org/guide',
      format: 'markdown',
      content: 'Body text',
    },
    now,
  )
  const source = {
    ...prepared.source,
    readingIntervalDays: 7,
    versions: [
      {
        mediaId: 'v1',
        format: 'markdown' as const,
        characters: 9,
        title: 'Incremental Reading Guide',
        url: '',
        acceptedAt: now.toISOString(),
      },
    ],
    ...(overrides.source as object | undefined),
  }
  const handlers = {
    onBeginEdit: vi.fn(),
    onOpenDetails: vi.fn(),
    onOpenVersions: vi.fn(),
    onRestartReader: vi.fn(),
    onDownload: vi.fn(),
    onOpenDelete: vi.fn(),
    onOpenReadSchedule: vi.fn(),
    onOpenDefer: vi.fn(),
    onOpenIntervalReset: vi.fn(),
    onArrange: vi.fn(),
  }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(SourceReaderControls, {
        source,
        ancestry: [{ source }],
        queueState: (overrides.queueState as SourceQueueState | undefined) ?? 'ready',
        mobileReaderActive: false,
        contextOpen: true,
        mobileActionsOpen: false,
        inRound: false,
        hasSession: false,
        hasWorkbench: true,
        editingContent: false,
        editableText: true,
        readerReady: true,
        busy: false,
        savingReading: false,
        moving: false,
        arranging: false,
        loading: false,
        hasError: false,
        exporting: false,
        savingDetails: false,
        canMove: true,
        ...overrides,
        ...handlers,
      }),
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return { host, handlers }
}

describe('SourceReaderControls reading-first header', () => {
  it('renders a single header row with one primary CTA, split schedule menu, and material actions menu', async () => {
    const { host, handlers } = mountControls()
    await nextTick()

    expect(host.querySelector('h2')?.textContent).toBe('Incremental Reading Guide')
    expect(host.textContent).toContain('待阅读')
    // Helper-text clutter and inline priority controls must be absent above the reading body.
    expect(host.textContent).not.toContain('待阅读先按优先级、再按日期排序')
    expect(host.querySelector('#source-reading-priority')).toBeNull()
    expect(host.querySelector('#source-study-priority')).toBeNull()

    // Only one primary schedule action label in the split group.
    const primaryCta = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '读完 · 安排下次',
    )
    expect(primaryCta).toBeDefined()
    primaryCta!.click()
    expect(handlers.onOpenReadSchedule).toHaveBeenCalledOnce()

    // Split menu triggers defer, archive, and interval reset.
    expect(host.querySelector('[aria-label="更多阅读安排"]')).not.toBeNull()
    const menuButtons = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const findItem = (label: string) => menuButtons.find((btn) => btn.textContent?.trim() === label)

    findItem('稍后阅读')!.click()
    expect(handlers.onOpenDefer).toHaveBeenCalledOnce()

    findItem('归档材料')!.click()
    expect(handlers.onArrange).toHaveBeenCalledWith({ type: 'archive' })

    findItem('重置间隔')!.click()
    expect(handlers.onOpenIntervalReset).toHaveBeenCalledOnce()

    // Title-side ⋯ menu holds edit, details, versions, restart, download, and destructive delete.
    expect(host.querySelector('[aria-label="材料操作"]')).not.toBeNull()
    findItem('编辑正文')!.click()
    expect(handlers.onBeginEdit).toHaveBeenCalledOnce()

    findItem('编辑材料信息')!.click()
    expect(handlers.onOpenDetails).toHaveBeenCalledOnce()

    findItem('历史版本')!.click()
    expect(handlers.onOpenVersions).toHaveBeenCalledOnce()

    findItem('从头阅读')!.click()
    expect(handlers.onRestartReader).toHaveBeenCalledOnce()

    findItem('导出原文')!.click()
    expect(handlers.onDownload).toHaveBeenCalledOnce()

    const deleteItem = findItem('删除材料')!
    expect(deleteItem.getAttribute('data-color')).toBe('error')
    deleteItem.click()
    expect(handlers.onOpenDelete).toHaveBeenCalledOnce()
  })

  it('includes 加入待阅读 in split menu when deferred and makes 加入待阅读 primary when archived', async () => {
    const deferred = mountControls({ queueState: 'deferred' })
    await nextTick()
    const restoreMenuItem = [
      ...deferred.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((btn) => btn.textContent?.trim() === '加入待阅读')
    expect(restoreMenuItem).toBeDefined()
    restoreMenuItem!.click()
    expect(deferred.handlers.onArrange).toHaveBeenCalledWith({ type: 'restore' })

    const archived = mountControls({ queueState: 'archived' })
    await nextTick()
    const primaryRestore = [...archived.host.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.getAttribute('role') !== 'menuitem' && btn.textContent?.trim() === '加入待阅读',
    )
    expect(primaryRestore).toBeDefined()
    primaryRestore!.click()
    expect(archived.handlers.onArrange).toHaveBeenCalledWith({ type: 'restore' })
  })

  it('hides 编辑正文 when material format is not editable text', async () => {
    const { host } = mountControls({ editableText: false })
    await nextTick()
    const editItem = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (btn) => btn.textContent?.trim() === '编辑正文',
    )
    expect(editItem).toBeUndefined()
  })

  it('lists the reader toolbar actions in the material menu and shows a relative saved time', async () => {
    const onRunToolAction = vi.fn()
    const { host } = mountControls({
      toolActions: [
        { id: 'material.preview', title: '查看 Markdown 原文' },
        { id: 'material.export', title: '导出原件', disabled: true },
      ],
      onRunToolAction,
    })
    await nextTick()
    const items = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const source = items.find((btn) => btn.textContent?.trim() === '查看 Markdown 原文')!
    source.click()
    expect(onRunToolAction).toHaveBeenCalledWith('material.preview')
    expect(items.find((btn) => btn.textContent?.trim() === '导出原件')?.disabled).toBe(true)
    // Tool actions lead the menu; destructive delete stays last.
    const labels = items.map((btn) => btn.textContent?.trim())
    expect(labels.indexOf('查看 Markdown 原文')).toBeLessThan(labels.indexOf('编辑材料信息'))
    expect(labels.at(-1)).toBe('删除材料')

    const saved = host.querySelector<HTMLTimeElement>('time.source-meta-item')!
    expect(saved.textContent).toContain('保存于')
    expect(saved.textContent).not.toMatch(/\d{4}\/\d{1,2}\/\d{1,2}/)
    expect(saved.getAttribute('title')).toMatch(/\d{4}/)
  })
})
