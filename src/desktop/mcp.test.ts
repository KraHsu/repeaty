import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { AutomationApi } from '@repeaty/plugin-api'
import type { DraftWorkspace } from './drafts'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as { onmessage?: (msg: unknown) => void | Promise<void> }[],
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  Channel: class {
    onmessage?: (msg: unknown) => void | Promise<void>
    constructor() {
      mocks.channels.push(this)
    }
  },
}))

import { connectLearningReader, MCP_READ_ERROR_CODES } from './mcp'

afterEach(() => {
  mocks.invoke.mockReset()
  mocks.channels.splice(0)
})

it('keeps the frontend MCP automation error allowlist in sync with Rust ReadError variants', () => {
  const source = readFileSync('src-tauri/src/mcp.rs', 'utf8')
  const body = source.match(/pub enum ReadError \{([\s\S]*?)\}/)![1]!
  const variants = body
    .split('\n')
    .map((line) => line.trim().replace(/,$/, ''))
    .filter((line) => /^[A-Z][A-Za-z0-9]+$/.test(line))
    .map((name) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase())
    .sort()
  expect([...MCP_READ_ERROR_CODES].sort()).toEqual(variants)
})

it('forwards all allowed automation error codes while collapsing unknown errors to operation-failed', async () => {
  const query = vi.fn()
  const reader = {
    scope: ref('local:workspace:test'),
    ready: ref(true),
    busy: ref(false),
    automationApi: () => ({ query }) as unknown as AutomationApi,
  } as unknown as DraftWorkspace

  mocks.invoke.mockImplementation(async (command: string) => {
    if (command === 'mcp_attach') return 'attach-1'
    if (command === 'mcp_status') return { enabled: true, available: true, url: null }
    return undefined
  })

  const stop = await connectLearningReader(reader)
  const channel = mocks.channels[0]!

  for (const code of [
    'host-action-required',
    'backup-failed',
    'invalid-command',
    'operation-conflict',
    'preview-expired',
    'unsupported-command',
  ]) {
    query.mockRejectedValueOnce(new Error(code))
    await channel.onmessage!({
      id: `req-${code}`,
      scope: 'local:workspace:test',
      query: { tool: 'repeaty_query_library', arguments: {} },
    })
    expect(mocks.invoke).toHaveBeenLastCalledWith('mcp_reply', {
      id: `req-${code}`,
      scope: 'local:workspace:test',
      reply: { status: 'error', code },
    })
  }

  query.mockRejectedValueOnce(new Error('raw-internal-stack-trace'))
  await channel.onmessage!({
    id: 'req-raw',
    scope: 'local:workspace:test',
    query: { tool: 'repeaty_query_library', arguments: {} },
  })
  expect(mocks.invoke).toHaveBeenLastCalledWith('mcp_reply', {
    id: 'req-raw',
    scope: 'local:workspace:test',
    reply: { status: 'error', code: 'operation-failed' },
  })
  stop()
})
