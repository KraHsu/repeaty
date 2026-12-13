import { createPinia } from 'pinia'
// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import NotificationCenter from './NotificationCenter.vue'
import notificationCenterSource from './NotificationCenter.vue?raw'
import { useNotifications } from '../notifications'
import { useLogs } from '../logs'
import { restorePreferences, setPreference } from '../preferences'
import { setLocale } from '../i18n'

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  restorePreferences()
  setLocale('zh-CN')
})

async function settle() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

function mountCenter() {
  const pinia = createPinia()
  const notifications = useNotifications(pinia)
  const logs = useLogs(pinia)
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(NotificationCenter).use(pinia)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    notifications.clearNotifications()
    logs.clearLogs()
    host.remove()
  })
  return { host, pinia, notifications, logs }
}

it('expires only info, pauses its timer on hover, and keeps warnings/errors dismissible when popups are disabled', async () => {
  vi.useFakeTimers()
  localStorage.clear()
  restorePreferences()
  setLocale('en')
  const { host, notifications } = mountCenter()
  const { notify, dismissNotificationContext } = notifications
  try {
    notify('Information')
    notify('Warning', 'warning', 'review-1')
    notify('Error', 'error')
    notify('Error', 'error')
    await nextTick()
    expect(host.querySelectorAll('[role=alert]')).toHaveLength(2)
    const info = host.querySelector<HTMLElement>('[role=status]')!
    await vi.advanceTimersByTimeAsync(2000)
    info.dispatchEvent(new MouseEvent('mouseenter'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(host.querySelector('[role=status]')).not.toBeNull()
    info.dispatchEvent(new MouseEvent('mouseleave'))
    await vi.advanceTimersByTimeAsync(3000)
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)
    expect(host.querySelector('[role=status]')).toBeNull()
    expect(host.querySelectorAll('[role=alert]')).toHaveLength(2)

    setPreference('popupWarning', false)
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)
    expect(host.querySelector('.inline-notifications')!.textContent).toContain('Warning')
    expect(host.querySelector('.notification-center')!.textContent).not.toContain('Warning')

    dismissNotificationContext('review-1')
    await nextTick()
    host
      .querySelector<HTMLButtonElement>('[role=alert] button[aria-label="Dismiss notification"]')!
      .click()
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)
    expect(host.querySelector('[role=alert]')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('sanitizes raw JSON errors into a semantic modal and links directly to the raw log entry', async () => {
  const { host, notifications, logs } = mountCenter()
  notifications.notify(
    new Error('[{"code":"invalid_type","path":["deck","name"],"message":"Expected string"}]'),
    'error',
  )
  await settle()

  // The blocking semantic dialog renders outside the toast stack and never dumps raw JSON.
  expect(host.querySelector('.notification-center')!.textContent?.trim()).toBe('')
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog).not.toBeNull()
  expect(dialog!.textContent).toContain('输入格式不正确')
  expect(dialog!.textContent).toContain('deck.name')
  expect(dialog!.textContent).not.toContain('"invalid_type"')

  // The complete raw JSON payload is stored in the Output Log and linked from the modal.
  expect(logs.entries.value).toHaveLength(1)
  expect(logs.entries.value[0]!.raw).toContain('"invalid_type"')
  const inspectButton = [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.textContent?.includes('查看原始日志'),
  )
  expect(inspectButton).toBeDefined()
  inspectButton!.click()
  await settle()

  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(logs.open.value).toBe(true)
  expect(logs.selectedId.value).toBe(logs.entries.value[0]!.id)
})

it('opens the Output Log panel targeted to the matching entry from a bottom-right warning toast', async () => {
  const { host, notifications, logs } = mountCenter()
  notifications.notify('{"protocol":2,"detail":"trace"}', 'warning', 'sync')
  await settle()

  const toast = host.querySelector<HTMLElement>('.notification-center .notification.warning')
  expect(toast).not.toBeNull()
  expect(toast!.textContent).toContain('操作返回了技术详情')
  expect(toast!.textContent).not.toContain('"protocol"')

  logs.setLogChannel('plugins')
  const viewLog = [...toast!.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.textContent?.includes('查看日志'),
  )
  expect(viewLog).toBeDefined()
  viewLog!.click()
  await settle()

  expect(logs.open.value).toBe(true)
  expect(logs.activeChannel.value).toBe('sync')
  expect(logs.selectedId.value).toBe(logs.entries.value[0]!.id)
  expect(logs.entries.value[0]!.raw).toContain('"protocol": 2')
})

it('falls back to inline error notice with log link when error popups are disabled', async () => {
  setPreference('popupError', false)
  const { host, notifications, logs } = mountCenter()
  notifications.notify(new Error('storage-error'), 'error', 'workspace')
  await settle()

  expect(document.querySelector('[role="dialog"]')).toBeNull()
  const inline = host.querySelector('.inline-notifications')
  expect(inline).not.toBeNull()
  expect(inline!.textContent).toContain('无法读写工作目录')
  expect(inline!.textContent).not.toContain('storage-error')
  expect(logs.entries.value[0]!.code).toBe('storage-error')
})

it('supports custom auto-dismiss durations for transient validation popups without cluttering logs', async () => {
  vi.useFakeTimers()
  try {
    const { host, notifications, logs } = mountCenter()
    notifications.notify('请先选中正面中需要挖空的文字。', 'warning', 'note-editor', {
      title: '无法插入挖空',
      skipLog: true,
      autoDismissMs: 4500,
    })
    await nextTick()
    const card = host.querySelector<HTMLElement>('.notification-center .notification.warning')
    expect(card).not.toBeNull()
    expect(card!.textContent).toContain('无法插入挖空')
    expect(card!.textContent).toContain('请先选中正面中需要挖空的文字。')
    expect(card!.textContent).not.toContain('查看日志')
    expect(logs.entries.value).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(4500)
    await nextTick()
    await vi.advanceTimersByTimeAsync(250)
    expect(host.querySelector('.notification-center .notification.warning')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('anchors mobile non-desktop toasts near the top with opacity-only transitions and preserves desktop offset', async () => {
  const pinia = createPinia()
  const notifications = useNotifications(pinia)
  const logs = useLogs(pinia)
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () => h(NotificationCenter, { bottomOffset: 240 }),
  }).use(pinia)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    notifications.clearNotifications()
    logs.clearLogs()
    host.remove()
  })

  notifications.notify('顶部提示测试')
  await nextTick()

  const center = host.querySelector<HTMLElement>('.notification-center')
  expect(center).not.toBeNull()
  expect(center!.style.getPropertyValue('--log-panel-offset')).toBe('240px')
  expect(center!.textContent).toContain('顶部提示测试')

  expect(notificationCenterSource).toContain('body:not(:has(.desktop-window)) .notification-center')
  expect(notificationCenterSource).toContain(
    'body:has([data-app-modal-content], .source-excerpt-action) .notification-center',
  )
  expect(notificationCenterSource).toContain('top: calc(var(--safe-top, 0px) + 58px)')
  expect(notificationCenterSource).toContain('max-width: 366px')
  expect(notificationCenterSource).toContain(
    'body:not(:has(.desktop-window)) .notification-toast-enter-from',
  )
  expect(notificationCenterSource).toContain('transform: none')
})

it('restores interactivity on already-visible toasts when a modal marks the toast container hidden or inert', async () => {
  const { host, notifications } = mountCenter()
  notifications.notify('已存在提示', 'warning')
  await settle()

  const center = host.querySelector<HTMLElement>('.notification-center')!
  expect(center).not.toBeNull()

  // Simulate an AppModal / aria-hidden library hiding sibling body subtrees after the toast mounted.
  center.setAttribute('aria-hidden', 'true')
  center.setAttribute('data-aria-hidden', 'true')
  center.setAttribute('inert', '')
  await settle()

  expect(center.getAttribute('aria-hidden')).toBeNull()
  expect(center.getAttribute('data-aria-hidden')).toBeNull()
  expect(center.hasAttribute('inert')).toBe(false)
})
