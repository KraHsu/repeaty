// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, type App } from 'vue'
import CardInspector from './CardInspector.vue'
import { cardViews } from '../core/model'
import { fixture, now } from '../core/test-fixtures'
import { setLocale } from '../i18n'

let app: App | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.replaceChildren()
  setLocale('zh-CN')
})

function mountInspector(props: InstanceType<typeof CardInspector>['$props']) {
  const host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render: () => h(CardInspector, props) })
  app.mount(host)
  return host
}

it('renders front, back, FSRS schedule metadata, tags, and emits card actions', () => {
  const library = fixture()
  const note = library.notes[0]!
  note.front = 'What is FSRS stability?'
  note.back = 'Days until recall probability drops to 90%.'
  note.tags = ['fsrs', 'memory']
  const card = library.cards[0]!
  card.schedule = {
    ...card.schedule,
    state: 2,
    stability: 14.25,
    difficulty: 5.4,
    reps: 6,
    lapses: 1,
    due: new Date(now.getTime() + 86_400_000).toISOString(),
  }
  const view = cardViews(library)[0]!
  const onEdit = vi.fn()
  const onToggleSuspend = vi.fn()
  const onDelete = vi.fn()
  const onHistory = vi.fn()

  const host = mountInspector({
    card: view,
    library,
    now,
    busy: false,
    hasHistory: true,
    onEdit,
    onToggleSuspend,
    onDelete,
    onHistory,
  })

  expect(host.textContent).toContain('What is FSRS stability?')
  expect(host.textContent).toContain('Days until recall probability drops to 90%.')
  expect(host.textContent).toContain('14.3 天')
  expect(host.textContent).toContain('5.4')
  expect(host.textContent).toContain('6 次复习 · 1 次遗忘')
  expect(host.textContent).toContain('fsrs')
  expect(host.textContent).toContain('memory')

  const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')]
  buttons.find((button) => button.textContent?.includes('编辑'))!.click()
  buttons.find((button) => button.getAttribute('aria-label') === '暂停')!.click()
  buttons.find((button) => button.getAttribute('aria-label') === '删除')!.click()
  buttons.find((button) => button.textContent?.includes('查看练习历史'))!.click()

  expect(onEdit).toHaveBeenCalledWith(view)
  expect(onToggleSuspend).toHaveBeenCalledWith(view)
  expect(onDelete).toHaveBeenCalledWith(view.noteId)
  expect(onHistory).toHaveBeenCalledWith(view)
})

it('shows an empty placeholder when no card is selected', () => {
  const host = mountInspector({
    card: null,
    library: fixture(),
    now,
    busy: false,
    hasHistory: false,
  })
  expect(host.textContent).toContain('选择左侧卡片查看正面、答案与 FSRS 调度详情。')
})
