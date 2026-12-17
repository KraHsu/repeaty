import { createPinia } from 'pinia'
// @vitest-environment happy-dom
import { createApp, h, nextTick, ref, shallowReactive, type App } from 'vue'
import { expect, it, vi } from 'vitest'
import MixedSession from './MixedSession.vue'
import { fixture, input, now } from '../core/test-fixtures'
import { saveNote } from '../core/model'
import { studySettingsSchema } from '../core/study-settings'
import { addSource, prepareSource } from '../core/sources'
import { reviewCard, undoReview } from '../core/scheduler'
import { operationFor, replayOperation, revertOperation, type Operation } from '../core/operations'
import { arrangeSource } from '../core/source-queue'
import { setLocale } from '../i18n'

it('preserves a multi-reading cycle across undo and redo before continuing with cards', async () => {
  setLocale('zh-CN')
  let library = saveNote(fixture(), { ...input, front: 'Second card' }, undefined, false, now)
  library.studySettings = [studySettingsSchema.parse({ readingsPerCycle: 2, cardsPerReading: 1 })]
  for (const title of ['First source', 'Second source', 'Third source']) {
    const prepared = prepareSource({ title, url: '', format: 'plain', content: 'Text' }, now)
    library = addSource(library, prepared.source, prepared.asset)
  }
  let operation: Operation
  const component = ref<InstanceType<typeof MixedSession>>()
  const props = shallowReactive({
    library,
    now,
    scope: 'local:cycle',
    busy: false,
    cardsPerReading: 1,
    leaveReading: async () => true,
    undoCard: async () => false,
    undoReading: async () => {
      props.library = revertOperation(props.library, operation)
      await nextTick()
      return true
    },
    canUndoReading: true,
    readingUndoId: undefined as string | undefined,
  })
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(
        MixedSession,
        { ...props, ref: component },
        {
          card: ({
            item,
            done,
            activity,
          }: {
            item: { id: string }
            done: (value: boolean) => void
            activity: (value: boolean) => void
          }) =>
            h(
              'button',
              {
                'data-test': 'grade',
                onClick: async () => {
                  activity(true)
                  props.library = reviewCard(props.library, item.id, 3, now)
                  await nextTick()
                  done(true)
                  activity(false)
                },
              },
              'Grade',
            ),
          reading: ({
            item,
            done,
            activity,
          }: {
            item: { id: string; mediaId: string }
            done: (value: boolean) => void
            activity: (value: boolean) => void
          }) =>
            h(
              'button',
              {
                'data-test': 'reading',
                'data-id': item.id,
                onClick: async () => {
                  activity(true)
                  const before = props.library
                  props.library = arrangeSource(
                    before,
                    item.id,
                    item.mediaId,
                    { type: 'archive' },
                    now,
                  )
                  operation = operationFor(
                    before,
                    props.library,
                    props.scope,
                    '阅读安排',
                    'reading',
                  )!
                  props.readingUndoId = operation.id
                  await nextTick()
                  done(true)
                  activity(false)
                },
              },
              'Read',
            ),
        },
      ),
  })
  app.use(createPinia()).mount(host)
  const flush = async () => {
    for (let i = 0; i < 5; i++) await nextTick()
  }
  try {
    host.querySelector<HTMLButtonElement>('[data-test=grade]')!.click()
    await flush()
    const first = host.querySelector('[data-test=reading]')!.getAttribute('data-id')
    host.querySelector<HTMLButtonElement>('[data-test=reading]')!.click()
    await flush()
    const second = host.querySelector('[data-test=reading]')!.getAttribute('data-id')
    expect(second).not.toBe(first)
    expect(component.value!.activityKind).toBe('reading')
    await component.value!.undoReading()
    await flush()
    expect(host.querySelector('[data-test=reading]')!.getAttribute('data-id')).toBe(first)
    props.library = replayOperation(props.library, operation!)
    await flush()
    await component.value!.reconcileRedo(operation!)
    await flush()
    expect(host.querySelector('[data-test=reading]')!.getAttribute('data-id')).toBe(second)
    host.querySelector<HTMLButtonElement>('[data-test=reading]')!.click()
    await flush()
    expect(host.querySelector('[data-test=grade]')).not.toBeNull()
    await component.value!.undoReading()
    await flush()
    expect(host.querySelector('[data-test=reading]')!.getAttribute('data-id')).toBe(second)
    props.library = replayOperation(props.library, operation!)
    await flush()
    await component.value!.reconcileRedo(operation!)
    await flush()
    expect(host.querySelector('[data-test=grade]')).not.toBeNull()
    expect(component.value!.activityKind).toBe('review')
    expect(host.querySelector('[role=status]')!.textContent).toContain('已处理 2 篇')
  } finally {
    app.unmount()
    host.remove()
  }
})

it.each(['card', 'reading'] as const)(
  'does not undo %s after disposal while saving a reading position',
  async (kind) => {
    setLocale('zh-CN')
    const prepared = prepareSource(
      { title: 'Source', url: '', format: 'plain', content: 'Text' },
      now,
    )
    const library = addSource(fixture(), prepared.source, prepared.asset)
    if (kind === 'reading') {
      library.notes = []
      library.cards = []
    }
    let resume!: (value: boolean) => void
    const waiting = new Promise<boolean>((resolve) => {
      resume = resolve
    })
    const undoCard = vi.fn(async () => true),
      undoReading = vi.fn(async () => true)
    const props = shallowReactive({
      library,
      now,
      scope: 'local:test',
      busy: false,
      cardsPerReading: 1,
      leaveReading: () => waiting,
      undoCard,
      undoReading,
      canUndoReading: true,
      readingUndoId: 'undo-source',
    })
    const host = document.createElement('div')
    document.body.append(host)
    let app: App | undefined = createApp({
      render: () =>
        h(MixedSession, props, {
          card: ({
            item,
            done,
            activity,
          }: {
            item: { id: string }
            done: (graded: boolean) => void
            activity: (busy: boolean) => void
          }) =>
            h(
              'button',
              {
                'data-test': 'grade',
                onClick: async () => {
                  activity(true)
                  props.library = reviewCard(props.library, item.id, 3, now)
                  await nextTick()
                  done(true)
                  activity(false)
                },
              },
              'Grade',
            ),
          reading: () => h('p', { 'data-test': 'reading' }, 'Reading'),
        }),
    })
    try {
      app.use(createPinia())
      app.mount(host)
      if (kind === 'card') {
        host.querySelector<HTMLButtonElement>('[data-test=grade]')!.click()
        await nextTick()
        await nextTick()
      }
      expect(host.querySelector('[data-test=reading]')).not.toBeNull()
      const title = kind === 'card' ? '撤销上次评分' : '撤销阅读安排'
      const button = [...host.querySelectorAll('button')].find(
        (button) => button.textContent === title,
      )!
      expect(button.disabled).toBe(false)
      button.click()
      await nextTick()
      app.unmount()
      app = undefined
      resume(true)
      await nextTick()
      await nextTick()
      expect(undoCard).not.toHaveBeenCalled()
      expect(undoReading).not.toHaveBeenCalled()
    } finally {
      app?.unmount()
      resume(true)
      host.remove()
    }
  },
)

it.each(['card', 'reading'] as const)(
  'restores the mixed-session %s checkpoint exactly once on redo',
  async (kind) => {
    setLocale('zh-CN')
    const prepared = prepareSource(
      { title: 'Source', url: '', format: 'plain', content: 'Text' },
      now,
    )
    const original = addSource(fixture(), prepared.source, prepared.asset)
    if (kind === 'reading') {
      original.notes = []
      original.cards = []
    }
    let operation: Operation
    const component = ref<InstanceType<typeof MixedSession>>()
    const props = shallowReactive({
      library: original,
      now,
      scope: 'local:test',
      busy: false,
      cardsPerReading: 1,
      leaveReading: async () => true,
      undoCard: async (): Promise<boolean> => {
        props.library = undoReview(props.library)
        await nextTick()
        return true
      },
      undoReading: async (): Promise<boolean> => {
        props.library = revertOperation(props.library, operation)
        await nextTick()
        return true
      },
      canUndoReading: true,
      readingUndoId: undefined as string | undefined,
    })
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({
      render: () =>
        h(
          MixedSession,
          { ...props, ref: component },
          {
            card: ({
              item,
              done,
              activity,
            }: {
              item: { id: string }
              done: (graded: boolean) => void
              activity: (busy: boolean) => void
            }) =>
              h(
                'button',
                {
                  'data-test': 'grade',
                  onClick: async () => {
                    activity(true)
                    const before = props.library
                    props.library = reviewCard(before, item.id, 3, now)
                    operation = operationFor(before, props.library, props.scope, '评分', 'review')!
                    await nextTick()
                    done(true)
                    activity(false)
                  },
                },
                'Grade',
              ),
            reading: ({
              done,
              activity,
            }: {
              done: (arranged: boolean) => void
              activity: (busy: boolean) => void
            }) =>
              h(
                'button',
                {
                  'data-test': 'reading',
                  onClick: async () => {
                    activity(true)
                    const before = props.library
                    props.library = arrangeSource(
                      before,
                      prepared.source.id,
                      prepared.source.mediaId,
                      { type: 'archive' },
                      now,
                    )
                    operation = operationFor(
                      before,
                      props.library,
                      props.scope,
                      '阅读安排',
                      'reading',
                    )!
                    props.readingUndoId = operation.id
                    await nextTick()
                    done(true)
                    activity(false)
                  },
                },
                'Reading',
              ),
          },
        ),
    })
    app.use(createPinia()).mount(host)
    const flush = async () => {
      for (let index = 0; index < 4; index++) await nextTick()
    }
    try {
      host
        .querySelector<HTMLButtonElement>(
          kind === 'card' ? '[data-test=grade]' : '[data-test=reading]',
        )!
        .click()
      await flush()
      expect(host.querySelector('[role=status]')!.textContent).toContain(
        kind === 'card' ? '已复习 1 次' : '已处理 1 篇',
      )
      if (kind === 'card') await component.value!.undoCard()
      else await component.value!.undoReading()
      await flush()
      expect(host.querySelector('[role=status]')!.textContent).toContain(
        kind === 'card' ? '已复习 0 次' : '已处理 0 篇',
      )
      props.library = replayOperation(props.library, operation!)
      await flush()
      await component.value!.reconcileRedo(operation!)
      await flush()
      const status = host.querySelector('[role=status]')!.textContent
      expect(status).toContain(kind === 'card' ? '已复习 1 次' : '已处理 1 篇')
      await component.value!.reconcileRedo(operation!)
      await flush()
      expect(host.querySelector('[role=status]')!.textContent).toBe(status)
      if (kind === 'card') expect(host.querySelector('[data-test=reading]')).not.toBeNull()
      else expect(host.querySelector('[data-test=reading]')).toBeNull()
    } finally {
      app.unmount()
      host.remove()
    }
  },
)

it('renders accessible compact mixed-session controls and closes cleanly after leaving reading', async () => {
  setLocale('zh-CN')
  const onClose = vi.fn()
  const leaveReading = vi.fn(async () => true)
  const props = shallowReactive({
    library: fixture(),
    now,
    scope: 'local:mobile-mixed',
    busy: false,
    cardsPerReading: 2,
    leaveReading,
    undoCard: async () => true,
    undoReading: async () => true,
    canUndoReading: false,
  })
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(
        MixedSession,
        { ...props, onClose },
        {
          card: () => h('div', { 'data-test': 'card-slot' }, 'Card'),
          reading: () => h('div', { 'data-test': 'reading-slot' }, 'Reading'),
        },
      ),
  })
  app.use(createPinia()).mount(host)
  await nextTick()
  try {
    expect(host.querySelector('.mixed-header h1')?.textContent).toBe('混合学习')
    expect(host.querySelector('.mixed-header [role=status]')?.textContent).toContain(
      '已复习 0 次 · 已处理 0 篇',
    )
    const closeBtn = [...host.querySelectorAll<HTMLButtonElement>('.mixed-actions button')].find(
      (button) => button.textContent?.trim() === '结束混合学习',
    )!
    expect(closeBtn).toBeDefined()
    closeBtn.click()
    await nextTick()
    await nextTick()
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    app.unmount()
    host.remove()
  }
})

it('uses an h2 heading and explicit Back to overview CTA when mixed session ends', async () => {
  setLocale('zh-CN')
  const empty = fixture()
  empty.notes = []
  empty.cards = []
  const onClose = vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(MixedSession, {
        library: empty,
        now,
        scope: 'local:done',
        busy: false,
        cardsPerReading: 2,
        leaveReading: async () => true,
        undoCard: async () => true,
        undoReading: async () => true,
        canUndoReading: false,
        onClose,
      }),
  })
  app.use(createPinia()).mount(host)
  await nextTick()
  try {
    const emptyState = host.querySelector('.empty-state')!
    expect(emptyState.querySelector('h2')?.textContent?.trim()).toBe('本轮混合学习结束')
    const backBtn = emptyState.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!
    expect(backBtn.textContent?.trim()).toBe('返回学习概览')
    backBtn.click()
    await nextTick()
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    app.unmount()
    host.remove()
  }
})

it('asks before Esc ends an active mixed round and follows the return label', async () => {
  setLocale('zh-CN')
  const onClose = vi.fn()
  const component = ref<InstanceType<typeof MixedSession>>()
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(
        MixedSession,
        {
          ref: component,
          library: fixture(),
          now,
          scope: 'local:confirm',
          busy: false,
          cardsPerReading: 2,
          leaveReading: async () => true,
          undoCard: async () => true,
          undoReading: async () => true,
          canUndoReading: false,
          returnLabel: '返回全部卡片',
          onClose,
        },
        { card: () => h('div', { 'data-test': 'card' }, 'Card') },
      ),
  })
  app.use(createPinia()).mount(host)
  await nextTick()
  try {
    expect(host.querySelector('[data-test="card"]')).not.toBeNull()
    component.value!.requestClose()
    await nextTick()
    await nextTick()
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('结束混合学习？')
    expect(onClose).not.toHaveBeenCalled()
    // A second Esc while the confirmation is open dismisses it and keeps studying.
    component.value!.requestClose()
    await nextTick()
    await nextTick()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    component.value!.requestClose()
    await nextTick()
    await nextTick()
    const end = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ].find((button) => button.textContent?.trim() === '结束混合学习')!
    end.click()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  } finally {
    app.unmount()
    host.remove()
  }
})
