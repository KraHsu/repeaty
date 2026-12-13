// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type VNode } from 'vue'
import AutomationDialog from './AutomationDialog.vue'
import NetworkConsentDialog from './NetworkConsentDialog.vue'
import OverviewPage from './OverviewPage.vue'
import { setLocale } from '../../i18n'
import automationDialogSource from './AutomationDialog.vue?raw'
import networkConsentSource from './NetworkConsentDialog.vue?raw'
import sourceMetadataSource from '../../components/SourceMetadata.vue?raw'
import desktopExperienceSource from '../../desktop/DesktopExperienceSettings.vue?raw'
import captureSettingsSource from '../../desktop/CaptureSettings.vue?raw'

const context = vi.hoisted(() => ({ application: {} as Record<string, unknown> }))
vi.mock('../context', () => ({ useApplication: () => context.application }))
vi.mock('../../components/AppModal.vue', () => ({
  default: {
    props: ['title'],
    setup:
      (
        props: { title: string },
        { slots }: { slots: { default?: () => VNode[]; footer?: () => VNode[] } },
      ) =>
      () =>
        h('section', { role: 'dialog' }, [
          h('h1', props.title),
          slots.default?.(),
          slots.footer?.(),
        ]),
  },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  setLocale('zh-CN')
  vi.restoreAllMocks()
})

function mountComponent(component: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(component as never) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return host
}

it('localizes AutomationDialog and NetworkConsentDialog through t() in both zh-CN and en', async () => {
  const automationPrompt = ref<unknown>({
    kind: 'grant',
    owner: { label: 'MCP Assistant' },
    scope: { kind: 'all' },
    write: true,
  })
  const networkPrompt = ref<unknown>({
    owner: { label: 'Sync Plugin' },
    origin: 'https://example.org',
  })
  context.application = {
    library: ref({
      decks: [],
      notes: [],
      sources: [],
      materialFolders: [],
      materialCollections: [],
    }),
    automationConsent: { prompt: automationPrompt, resolve: vi.fn() },
    networkConsent: { prompt: networkPrompt, resolve: vi.fn() },
  }

  const autoHost = mountComponent(AutomationDialog)
  const netHost = mountComponent(NetworkConsentDialog)
  await nextTick()

  expect(autoHost.textContent).toContain('授权学习库访问')
  expect(autoHost.textContent).toContain('当前学习库的全部内容')
  expect(netHost.textContent).toContain('允许插件连接此网站？')
  expect(netHost.textContent).toContain('允许连接')

  setLocale('en')
  await nextTick()

  expect(autoHost.textContent).toContain('Share library access')
  expect(autoHost.textContent).toContain('Entire current library')
  expect(autoHost.textContent).toContain('Allow this scope')
  expect(netHost.textContent).toContain('Allow this plugin to connect?')
  expect(netHost.textContent).toContain('Allow connection')
})

it('renders a distinct section header for every overview.after-decks plugin widget', async () => {
  const WidgetBody = defineComponent({
    setup: () => () => h('div', { class: 'widget-body' }, 'Body'),
  })
  context.application = {
    workspace: { addSample: vi.fn() },
    library: ref({ decks: [{ id: 'deck-1', name: 'Deck', description: '' }], sources: [] }),
    busy: ref(false),
    now: ref(new Date('2026-12-11T10:00:00Z')),
    modal: ref(null),
    selectedDeck: ref('deck-1'),
    navigate: vi.fn(),
    startReading: vi.fn(),
    openDeck: vi.fn(),
    due: ref([]),
    readyReading: ref([]),
    readyExcerpts: ref(0),
    todayReviews: ref([]),
    activity: ref([{ key: '2026-12-11', label: '今天', count: 0 }]),
    maxActivity: ref(1),
    deckCards: () => 1,
    deckStates: ref(
      new Map([
        [
          'deck-1',
          {
            total: 1,
            ready: 1,
            learningReady: 0,
            reviewReady: 1,
            newReady: 0,
            limited: 0,
            future: 0,
          },
        ],
      ]),
    ),
    pluginWidgets: ref([
      {
        key: 'p1/w1',
        pluginId: 'p1',
        scope: 'local:one',
        contribution: {
          id: 'w1',
          title: '复习热力图',
          placement: 'overview.after-decks',
          component: WidgetBody,
        },
      },
      {
        key: 'p2/w2',
        pluginId: 'p2',
        scope: 'local:one',
        contribution: {
          id: 'w2',
          title: '答题历史',
          placement: 'overview.after-decks',
          component: WidgetBody,
        },
      },
    ]),
    pluginReviews: ref([]),
    run: vi.fn(),
    editDeck: vi.fn(),
    editCard: vi.fn(),
    startReview: vi.fn(),
  }

  const host = mountComponent(OverviewPage)
  await nextTick()
  const headers = [...host.querySelectorAll('.b-plugin-section-header h2')].map((el) =>
    el.textContent?.trim(),
  )
  expect(headers).toEqual(['复习热力图', '答题历史'])
})

it('uses canonical CSS custom properties instead of undefined theme variables', () => {
  const sources = [
    automationDialogSource,
    networkConsentSource,
    sourceMetadataSource,
    desktopExperienceSource,
    captureSettingsSource,
  ]
  for (const source of sources) {
    expect(source).not.toMatch(
      /var\(--(?:border|surface-muted|text-muted|font-body|ink-soft|accent)\)/,
    )
  }
})
