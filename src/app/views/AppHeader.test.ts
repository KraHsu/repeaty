// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import type { AttentionSummary } from '../createApplication'
import AppHeader from './AppHeader.vue'

const context = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
}))
vi.mock('../context', () => ({ useApplication: () => context.application }))
vi.mock('@repeaty-platform', () => ({ DraftWorkbench: undefined }))
vi.mock('../../logs', () => ({ useOptionalLogs: () => undefined }))
vi.mock('@nuxt/ui/components/Button.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['color', 'variant', 'square', 'loading', 'size'],
      setup:
        (_, { attrs, slots }) =>
        () =>
          h('button', attrs, slots.default?.()),
    }),
  }
})
vi.mock('@nuxt/ui/components/Badge.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['color', 'variant'],
      setup:
        (props, { attrs, slots }) =>
        () =>
          h('span', { ...attrs, 'data-badge-color': props.color }, slots.default?.()),
    }),
  }
})
vi.mock('@nuxt/ui/components/Popover.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['open'],
      emits: ['update:open'],
      setup(props, { slots, emit }) {
        return () =>
          h('div', { 'data-mock-popover': '' }, [
            h(
              'div',
              {
                onClick: () => emit('update:open', !props.open),
              },
              slots.default?.(),
            ),
            props.open ? h('div', { 'data-mock-popover-content': '' }, slots.content?.()) : null,
          ])
      },
    }),
  }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  vi.restoreAllMocks()
})

function emptyAttention(): AttentionSummary {
  return {
    items: [],
    count: 0,
    syncing: false,
    visible: false,
    tone: 'neutral',
    workspacePendingCount: 0,
    hasWorkspaceDetectionError: false,
    syncPendingCount: 0,
    syncUnresolvedConflictCount: 0,
    syncHasConflicts: false,
    syncHasError: false,
    hasAutoBackupError: false,
    mobileBadgeCount: 0,
    hasMobileBadgeError: false,
  }
}

function mountHeader(overrides: Record<string, unknown> = {}) {
  const appState = {
    workspace: {},
    mcpSelection: ref(),
    review: ref(),
    mixed: ref(),
    shortcutLocked: ref(false),
    canUndoAction: ref(true),
    undoTitle: ref('撤销：评分 · Ctrl / ⌘ Z'),
    undoLastAction: vi.fn(),
    canRedoAction: ref(true),
    redoTitle: ref('重做：编辑 · Ctrl / ⌘ Shift Z'),
    redoLastAction: vi.fn(),
    attention: ref(emptyAttention()),
    openSyncSettings: vi.fn(),
    ...overrides,
  }
  context.application = appState
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppHeader) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return { host, appState }
}

it('uses concrete undoTitle / redoTitle for Undo and Redo button aria-labels (P0-A3) and hides attention chip when idle', () => {
  const { host } = mountHeader()
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('.topbar-action')]
  expect(buttons[0]!.getAttribute('aria-label')).toBe('撤销：评分 · Ctrl / ⌘ Z')
  expect(buttons[1]!.getAttribute('aria-label')).toBe('重做：编辑 · Ctrl / ⌘ Shift Z')
  expect(host.querySelector('.topbar-attention-trigger')).toBeNull()
})

it('renders Attention Center chip and popover with inline Apply blocking and yields to review session title', async () => {
  const openFiles = vi.fn()
  const applySync = vi.fn()
  const attention = ref<AttentionSummary>({
    ...emptyAttention(),
    count: 2,
    visible: true,
    tone: 'neutral',
    workspacePendingCount: 3,
    syncPendingCount: 5,
    items: [
      {
        id: 'workspace',
        kind: 'workspace',
        category: '文件',
        label: '3 项文件修改·待检查',
        severity: 'neutral',
        actionLabel: '前往',
        actionStyle: 'link',
        action: openFiles,
      },
      {
        id: 'sync-pending',
        kind: 'sync-pending',
        category: '同步',
        label: '5 项同步更新·待合入',
        severity: 'neutral',
        actionLabel: '合入',
        actionStyle: 'primary',
        disabled: true,
        disabledReason: '请先结束阅读或编辑，再合入同步更新。',
        action: applySync,
      },
    ],
  })
  const { host, appState } = mountHeader({ attention })

  const trigger = host.querySelector<HTMLButtonElement>('.topbar-attention-trigger')!
  expect(trigger).not.toBeNull()
  expect(trigger.textContent).toContain('2 项需要处理')
  expect(trigger.dataset.attentionTone).toBe('neutral')

  trigger.click()
  await nextTick()
  const panel = host.querySelector('.attention-panel')!
  expect(panel).not.toBeNull()
  expect(panel.textContent).toContain('3 项文件修改·待检查')
  expect(panel.textContent).toContain('5 项同步更新·待合入')

  const syncApplyBtn = panel.querySelector<HTMLButtonElement>(
    '[data-attention-kind="sync-pending"] button',
  )!
  expect(syncApplyBtn.disabled).toBe(true)
  expect(panel.textContent).toContain('请先结束阅读或编辑，再合入同步更新。')

  const fileBtn = panel.querySelector<HTMLButtonElement>(
    '[data-attention-kind="workspace"] button',
  )!
  fileBtn.click()
  await nextTick()
  expect(openFiles).toHaveBeenCalledOnce()
  expect(host.querySelector('.attention-panel')).toBeNull()

  // Warning tone on conflicts and busy tone when syncing.
  attention.value = { ...attention.value, tone: 'warning' }
  await nextTick()
  expect(trigger.dataset.attentionTone).toBe('warning')

  attention.value = { ...emptyAttention(), syncing: true, visible: true, tone: 'busy' }
  await nextTick()
  expect(trigger.dataset.attentionTone).toBe('busy')
  expect(trigger.textContent).toContain('正在同步…')

  // During a review session, the chip yields to the session title.
  ;(appState.review as { value: unknown }).value = { deckId: 'deck-1' }
  await nextTick()
  expect(host.querySelector('.topbar-attention-trigger')).toBeNull()
  expect(host.querySelector('.topbar-session-title')?.textContent).toBe('复习')
})

it('shows the current page title in the single-row toolbar and yields to session titles', async () => {
  const tab = ref('cards')
  const activePluginPage = ref<unknown>()
  const review = ref<unknown>()
  const { host } = mountHeader({ tab, activePluginPage, review })
  expect(host.querySelector('.topbar-title')?.textContent).toBe('全部卡片')
  tab.value = 'plugin-page'
  activePluginPage.value = { contribution: { title: '学习统计' } }
  await nextTick()
  expect(host.querySelector('.topbar-title')?.textContent).toBe('学习统计')
  tab.value = 'unknown-page'
  await nextTick()
  expect(host.querySelector('.topbar-title')).toBeNull()
  tab.value = 'overview'
  review.value = { deckId: 'deck-1' }
  await nextTick()
  expect(host.querySelector('.topbar-title')).toBeNull()
  expect(host.querySelector('.topbar-session-title')?.textContent).toBe('复习')
})
