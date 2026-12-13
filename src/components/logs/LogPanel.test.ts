// @vitest-environment happy-dom
import { createPinia, disposePinia } from 'pinia'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import LogPanel from './LogPanel.vue'
import { useLogs } from '../../logs'
import {
  LOG_PANEL_DEFAULT_HEIGHT,
  LOG_PANEL_HEIGHT_KEY,
  LOG_PANEL_MIN_HEIGHT,
  useLogPanelLayout,
} from '../../composables/useLogPanelLayout'
import { setLocale } from '../../i18n'

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.restoreAllMocks()
  setLocale('zh-CN')
})

function mountPanel(settingsStore?: Map<string, string>) {
  const pinia = createPinia()
  const logs = useLogs(pinia)
  const storage = settingsStore ?? new Map<string, string>()
  const Host = defineComponent({
    setup() {
      const layout = useLogPanelLayout({
        settings: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => {
            storage.set(key, value)
          },
        },
      })
      return () =>
        h(LogPanel, {
          height: layout.height.value,
          maxHeight: layout.maxHeight.value,
          resizing: layout.resizing.value,
          onStartResize: layout.startResize,
          onMoveResize: layout.moveResize,
          onEndResize: layout.endResize,
          onCancelResize: layout.cancelResize,
          onResizeWithKeyboard: layout.resizeWithKeyboard,
          onResetHeight: layout.resetHeight,
        })
    },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(Host).use(pinia)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
    host.remove()
  })
  return { host, pinia, logs, storage }
}

it('tracks unread errors while closed, filters by channel/level/search, and expands targeted raw JSON', async () => {
  const { host, logs } = mountPanel()
  expect(host.querySelector('.log-panel')).toBeNull()

  const firstId = logs.appendLog({
    level: 'info',
    channel: 'workspace',
    summary: '卡组已保存',
  })
  const errorId = logs.appendLog({
    level: 'error',
    channel: 'sync',
    summary: '同步操作未完成，请重试。',
    code: 'sync-rate-limited',
    raw: { status: 429, retryAfter: 30 },
  })
  expect(logs.unreadErrors.value).toBe(1)

  logs.openLogPanel({ entryId: errorId })
  await nextTick()

  expect(logs.unreadErrors.value).toBe(0)
  const panel = host.querySelector<HTMLElement>('.log-panel')
  expect(panel).not.toBeNull()
  const selectedRow = panel!.querySelector<HTMLElement>(`[data-log-id="${errorId}"]`)
  expect(selectedRow).not.toBeNull()
  expect(selectedRow!.classList.contains('log-entry-selected')).toBe(true)
  expect(selectedRow!.querySelector('.log-entry-raw')?.textContent).toContain('"status": 429')

  logs.setLogChannel('workspace')
  await nextTick()
  expect(panel!.querySelectorAll('.log-entry')).toHaveLength(1)
  expect(panel!.querySelector(`[data-log-id="${firstId}"]`)).not.toBeNull()

  logs.setLogChannel('all')
  logs.setLogLevel('error')
  await nextTick()
  expect(panel!.querySelectorAll('.log-entry')).toHaveLength(1)
  expect(panel!.querySelector(`[data-log-id="${errorId}"]`)).not.toBeNull()

  logs.setLogLevel('all')
  logs.setLogSearchQuery('retryAfter')
  await nextTick()
  expect(panel!.querySelectorAll('.log-entry')).toHaveLength(1)

  logs.clearLogs('sync')
  await nextTick()
  expect(logs.entries.value).toHaveLength(1)
  expect(logs.entries.value[0]!.id).toBe(firstId)
})

it('copies raw log output, closes on Escape, and persists keyboard-resized height', async () => {
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  const storage = new Map<string, string>()
  const { host, logs } = mountPanel(storage)
  logs.appendLog({
    level: 'warning',
    channel: 'diagnostics',
    summary: '诊断信息已生成并记录到输出日志。',
    raw: '{"schema":1}',
  })
  logs.openLogPanel()
  await nextTick()

  const copyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="复制日志"]')!
  copyBtn.click()
  await nextTick()
  await Promise.resolve()
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(writeText.mock.calls[0]![0]).toContain('"schema": 1')

  const resizer = host.querySelector<HTMLElement>('.log-panel-resizer')!
  resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
  await nextTick()
  expect(Number(storage.get(LOG_PANEL_HEIGHT_KEY))).toBe(LOG_PANEL_DEFAULT_HEIGHT + 16)

  resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
  await nextTick()
  expect(Number(storage.get(LOG_PANEL_HEIGHT_KEY))).toBe(LOG_PANEL_MIN_HEIGHT)

  host
    .querySelector<HTMLElement>('.log-panel')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await nextTick()
  expect(logs.open.value).toBe(false)
})

it('isolates log entries and panel state across independent Pinia instances', () => {
  const first = createPinia()
  const second = createPinia()
  cleanups.push(() => {
    disposePinia(first)
    disposePinia(second)
  })
  const logsA = useLogs(first)
  const logsB = useLogs(second)
  logsA.appendLog({ level: 'error', channel: 'system', summary: '仅属于应用 A' })
  logsA.openLogPanel()
  expect(logsA.entries.value).toHaveLength(1)
  expect(logsA.open.value).toBe(true)
  expect(logsB.entries.value).toHaveLength(0)
  expect(logsB.open.value).toBe(false)
})

it('filters via channel tabs and level pills, tokenizes JSON payloads safely, and toggles word wrap', async () => {
  const { host, logs } = mountPanel()
  logs.appendLog({
    level: 'info',
    channel: 'workspace',
    summary: '卡组已保存',
  })
  const errId = logs.appendLog({
    level: 'error',
    channel: 'sync',
    summary: '同步失败',
    code: 'sync-error',
    raw: { status: 500, detail: '<script>alert(1)</script>', ok: false },
  })
  logs.openLogPanel({ entryId: errId })
  await nextTick()

  // Channel tab shows live count and error indicator dot for sync
  const syncTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
    el.textContent?.includes('同步'),
  )!
  expect(syncTab.querySelector('.log-channel-dot')).not.toBeNull()
  expect(syncTab.textContent).toContain('1')

  // Click sync channel tab -> filters down to 1 entry
  syncTab.click()
  await nextTick()
  expect(host.querySelectorAll('.log-entry')).toHaveLength(1)

  // Expanded JSON raw payload uses safe tokenized spans and zero script nodes
  const rawEl = host.querySelector<HTMLElement>('.log-entry-raw')!
  expect(rawEl.querySelector('.tok-key')?.textContent).toBe('"status"')
  expect(rawEl.querySelector('.tok-number')?.textContent).toBe('500')
  expect(rawEl.querySelector('.tok-boolean')?.textContent).toBe('false')
  expect(rawEl.querySelector('script')).toBeNull()

  // Word wrap toggle switches pre-wrap to nowrap
  const wrapBtn = host.querySelector<HTMLButtonElement>('button[aria-label="自动换行"]')!
  expect(wrapBtn.getAttribute('aria-pressed')).toBe('true')
  wrapBtn.click()
  await nextTick()
  expect(wrapBtn.getAttribute('aria-pressed')).toBe('false')
  expect(rawEl.classList.contains('is-nowrap')).toBe(true)

  // Switch back to all channel and filter by error level pill
  const allTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
    el.textContent?.includes('全部'),
  )!
  allTab.click()
  await nextTick()
  expect(host.querySelectorAll('.log-entry')).toHaveLength(2)

  const errPill = [...host.querySelectorAll<HTMLButtonElement>('.log-level-pill')].find((el) =>
    el.textContent?.includes('错误'),
  )!
  errPill.click()
  await nextTick()
  expect(host.querySelectorAll('.log-entry')).toHaveLength(1)
  expect(host.querySelector('.log-status-bar')?.textContent).toContain('1 / 2')
})

it('does not close on Escape while an AppModal is open above the log panel', async () => {
  const { host, logs } = mountPanel()
  logs.openLogPanel()
  await nextTick()

  const panel = host.querySelector<HTMLElement>('.log-panel')!
  const modalLayer = document.createElement('div')
  modalLayer.setAttribute('data-app-modal-content', '')
  document.body.append(modalLayer)
  cleanups.push(() => modalLayer.remove())

  panel.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  await nextTick()
  expect(logs.open.value).toBe(true)

  modalLayer.remove()
  panel.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  await nextTick()
  expect(logs.open.value).toBe(false)
})
