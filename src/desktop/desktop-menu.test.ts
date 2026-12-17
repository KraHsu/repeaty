import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import {
  connectDesktopMenu,
  createDesktopMenuActions,
  DESKTOP_MENU_EVENT,
  desktopMenuCommands,
  parseDesktopMenuCommand,
} from './desktop-menu'

it('accepts only the forwarded native menu commands', () => {
  for (const command of desktopMenuCommands)
    expect(parseDesktopMenuCommand({ command })).toBe(command)
  for (const payload of [
    undefined,
    null,
    'settings',
    ['settings'],
    {},
    { command: 'quit' },
    { command: 'repository' },
    { command: 'SETTINGS' },
    { command: 1 },
  ])
    expect(parseDesktopMenuCommand(payload)).toBeUndefined()
})

it('releases a listener that registers after disconnect and reports direct action failures', async () => {
  let finish!: (stop: () => void) => void
  const stop = vi.fn()
  const listen = vi.fn(
    (_event: string, _handler: (event: { payload: unknown }) => void) =>
      new Promise<() => void>((resolve) => {
        finish = resolve
      }),
  )
  const disconnect = connectDesktopMenu({ listen }, {} as never)
  expect(listen).toHaveBeenCalledWith(DESKTOP_MENU_EVENT, expect.any(Function))
  disconnect()
  finish(stop)
  await Promise.resolve()
  await Promise.resolve()
  expect(stop).toHaveBeenCalledOnce()

  const onError = vi.fn()
  const actions = createDesktopMenuActions({
    input: { run: vi.fn(async () => true) },
    modal: ref(null),
    navigate: vi.fn(),
    editDeck: () => {
      throw new Error('deck editor unavailable')
    },
    openLibrary: () => Promise.reject(new Error('stale-workspace-session')),
    onError,
  })
  actions['new-deck']()
  actions['open-library']()
  await Promise.resolve()
  expect(onError.mock.calls.map(([issue]) => (issue as Error).message)).toEqual([
    'deck editor unavailable',
    'stale-workspace-session',
  ])
})
