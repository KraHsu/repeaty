import { expect, test } from './fixtures/empty-workspace'
import type { Page, Route } from '@playwright/test'
import { openSettings } from './fixtures/settings-flow'

interface RelayEvent {
  deviceId: string
  sequence: number
  nonce: string
  ciphertext: string
}

function createMockRelayRouter(requiredToken: string) {
  const groups = new Map<
    string,
    {
      auth: string
      events: RelayEvent[]
      objects: Map<
        string,
        {
          metaNonce: string
          metaCiphertext: string
          complete: boolean
          chunks: Map<number, { offset: number; nonce: string; ciphertext: string }>
        }
      >
    }
  >()

  function receivedClock(events: RelayEvent[]) {
    const byDevice = new Map<string, number[]>()
    for (const ev of events) {
      const list = byDevice.get(ev.deviceId) ?? []
      list.push(ev.sequence)
      byDevice.set(ev.deviceId, list)
    }
    const clock: Record<string, number> = {}
    for (const [dev, seqs] of byDevice) {
      seqs.sort((a, b) => a - b)
      let c = 0
      for (const s of seqs) if (s === c + 1) c = s
      if (c > 0) clock[dev] = c
    }
    return clock
  }

  async function handle(route: Route) {
    const req = route.request()
    const url = new URL(req.url())
    const headers = req.headers()
    const cors = {
      'Access-Control-Allow-Origin': headers.origin ?? '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers':
        'Authorization, Content-Type, X-Repeaty-Protocol, X-Repeaty-Group-Auth, X-Repeaty-Device-Id',
    }
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors })
      return
    }
    if (headers['x-repeaty-protocol'] !== '2') {
      await route.fulfill({
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'invalid_protocol' }),
      })
      return
    }
    if (headers.authorization !== `Bearer ${requiredToken}`) {
      await route.fulfill({
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'unauthorized' }),
      })
      return
    }
    if (url.pathname === '/v1/health') {
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ protocol: 2, status: 'ok' }),
      })
      return
    }
    const match = url.pathname.match(/^\/v1\/groups\/([^/]+)(\/.*)$/)
    if (!match) {
      await route.fulfill({ status: 404, headers: cors, body: '{"error":"not_found"}' })
      return
    }
    const groupId = decodeURIComponent(match[1]!)
    const rest = match[2]!
    const auth = headers['x-repeaty-group-auth'] ?? ''
    let group = groups.get(groupId)
    if (!group) {
      group = { auth, events: [], objects: new Map() }
      groups.set(groupId, group)
    } else if (group.auth !== auth) {
      await route.fulfill({ status: 401, headers: cors, body: '{"error":"unauthorized"}' })
      return
    }

    if (rest === '/status' && req.method() === 'GET') {
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocol: 2,
          groupId,
          receivedClock: receivedClock(group.events),
        }),
      })
      return
    }
    if (rest === '/events' && req.method() === 'POST') {
      const body = req.postDataJSON() as { events: RelayEvent[] }
      for (const ev of body.events) {
        const existing = group.events.find(
          (item) => item.deviceId === ev.deviceId && item.sequence === ev.sequence,
        )
        if (!existing) group.events.push(ev)
      }
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ receivedClock: receivedClock(group.events) }),
      })
      return
    }
    if (rest === '/events/pull' && req.method() === 'POST') {
      const body = req.postDataJSON() as { clock: Record<string, number>; limit: number }
      const events = group.events
        .filter((ev) => ev.sequence > (body.clock[ev.deviceId] ?? 0))
        .sort((a, b) => a.deviceId.localeCompare(b.deviceId) || a.sequence - b.sequence)
        .slice(0, body.limit)
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ events }),
      })
      return
    }
    if (rest === '/objects' && req.method() === 'GET') {
      const objects = [...group.objects.entries()].map(([objectKey, obj]) => ({
        objectKey,
        metaNonce: obj.metaNonce,
        metaCiphertext: obj.metaCiphertext,
        complete: obj.complete,
      }))
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkSize: 262144, objects }),
      })
      return
    }
    const initMatch = rest.match(/^\/objects\/([^/]+)\/init$/)
    if (initMatch && req.method() === 'POST') {
      const key = decodeURIComponent(initMatch[1]!)
      const body = req.postDataJSON() as { metaNonce: string; metaCiphertext: string }
      let obj = group.objects.get(key)
      if (!obj) {
        obj = {
          metaNonce: body.metaNonce,
          metaCiphertext: body.metaCiphertext,
          complete: false,
          chunks: new Map(),
        }
        group.objects.set(key, obj)
      }
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          complete: obj.complete,
          received: [...obj.chunks.keys()].map((offset) => offset / 262144),
          chunkSize: 262144,
        }),
      })
      return
    }
    const chunkMatch = rest.match(/^\/objects\/([^/]+)\/chunks\/(\d+)$/)
    if (chunkMatch) {
      const key = decodeURIComponent(chunkMatch[1]!)
      const offset = Number(chunkMatch[2]!)
      const obj = group.objects.get(key)
      if (!obj) {
        await route.fulfill({ status: 404, headers: cors, body: '{"error":"not_found"}' })
        return
      }
      if (req.method() === 'PUT') {
        const body = req.postDataJSON() as { offset: number; nonce: string; ciphertext: string }
        obj.chunks.set(offset, body)
        await route.fulfill({
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            complete: obj.complete,
            received: [...obj.chunks.keys()].map((off) => off / 262144),
            chunkSize: 262144,
          }),
        })
        return
      }
      if (req.method() === 'GET') {
        const chunk = obj.chunks.get(offset)
        if (!chunk) {
          await route.fulfill({ status: 404, headers: cors, body: '{"error":"not_found"}' })
          return
        }
        await route.fulfill({
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify(chunk),
        })
        return
      }
    }
    const finishMatch = rest.match(/^\/objects\/([^/]+)\/finish$/)
    if (finishMatch && req.method() === 'POST') {
      const key = decodeURIComponent(finishMatch[1]!)
      const obj = group.objects.get(key)
      if (!obj) {
        await route.fulfill({ status: 404, headers: cors, body: '{"error":"not_found"}' })
        return
      }
      obj.complete = true
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({ complete: true }),
      })
      return
    }
    await route.fulfill({ status: 404, headers: cors, body: '{"error":"not_found"}' })
  }

  return { handle, groups }
}

async function openSyncSettings(page: Page) {
  await openSettings(page, 'workspace.sync')
  await expect(page.locator('.sync-settings')).toBeVisible()
}

test('web edition syncs E2EE cards between two isolated browser contexts through a relay', async ({
  page,
  browser,
  baseURL,
}) => {
  const relay = createMockRelayRouter('e2e-relay-secret')
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://relay.test/**', relay.handle)

  // Device A: create deck + card in browser library
  await page.goto('./')
  await page.getByRole('button', { name: '创建卡组', exact: true }).last().click()
  await page.getByLabel('卡组名称').fill('Web E2EE Deck')
  await page.getByRole('button', { name: '保存卡组', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '添加卡片', exact: true }).first().click()
  await page.getByLabel('正面 · 问题').fill('Web Sync Question')
  await page.getByLabel('背面 · 答案').fill('Web Sync Answer')
  await page.getByRole('button', { name: '保存卡片', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Open Settings -> Workspace -> Device sync (verify desktop-only sections are absent)
  await openSyncSettings(page)
  await expect(page.getByRole('treeitem', { name: 'MCP 连接', exact: true })).toHaveCount(0)
  await expect(page.getByRole('treeitem', { name: '设备同步', exact: true })).toBeVisible()
  await expect(
    page.getByText('网页版凭据保存在当前浏览器存储中，清理站点数据后需要重新加入同步。'),
  ).toBeVisible()

  // Route A two-path setup wizard: Connect -> Encrypt -> Invite
  await page.getByRole('button', { name: /这是我的第一台设备/ }).click()
  await page.getByLabel('同步服务器地址').fill('https://relay.test')
  await page.getByRole('button', { name: '服务器需要访问令牌？', exact: true }).click()
  await page.getByLabel('访问令牌（服务器要求时填写）').fill('e2e-relay-secret')
  await page.getByRole('button', { name: '检查并继续', exact: true }).click()
  await expect(page.getByText('已连接服务器：relay.test')).toBeVisible()

  await page.getByRole('button', { name: '开始同步', exact: true }).click()
  await expect(page.locator('.sync-settings').getByText('同步组已创建。')).toBeVisible()

  // Step 3: open invite dialog (auto-generates v2 invitation), reveal & read it, then close to enter configured dashboard
  await page.getByRole('button', { name: '添加另一台设备', exact: true }).click()
  const inviteDialog = page.getByRole('dialog', { name: '添加另一台设备', exact: true })
  await expect(inviteDialog).toBeVisible()
  await inviteDialog.getByRole('button', { name: '显示邀请', exact: true }).click()
  const inviteText = await inviteDialog.getByLabel('同步邀请', { exact: true }).inputValue()
  expect(JSON.parse(inviteText).version).toBe(2)
  await inviteDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(inviteDialog).toHaveCount(0)

  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '立即同步', exact: true }).click()
  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeEnabled()

  // Verify relay never saw plaintext card content
  const relayDump = JSON.stringify([...relay.groups.values()])
  expect(relayDump).not.toContain('Web Sync Question')
  expect(relayDump).not.toContain('Web Sync Answer')

  // Reload Device A and confirm sync group & relay host persist in IndexedDB
  await page.reload()
  await openSyncSettings(page)
  await expect(page.getByText('relay.test · 已配置访问令牌')).toBeVisible()
  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeVisible()

  // Device B: brand-new isolated browser context joins via Route B masked invitation and receives card
  const contextB = await browser.newContext({ locale: 'zh-CN', baseURL })
  const pageB = await contextB.newPage()
  await pageB.addInitScript(() => {
    window.localStorage.setItem('repeaty:v1:seeded', '1')
  })
  await pageB.route('https://relay.test/**', relay.handle)
  await pageB.goto('./')
  await openSyncSettings(pageB)
  await pageB.getByRole('button', { name: /加入我的其他设备/ }).click()
  const inviteField = pageB.getByLabel('另一台设备的同步邀请')
  await expect(inviteField).toHaveAttribute('type', 'password')
  await inviteField.fill(inviteText)
  await expect(pageB.getByText('将连接到 relay.test · 含访问令牌')).toBeVisible()
  await pageB.getByRole('button', { name: '加入并同步', exact: true }).click()

  // Joining triggers exchange automatically: conflict-free updates auto-apply, or fresh singleton conflicts open in SyncConflictReview.
  const resolveConflictsButton = pageB.getByRole('button', { name: /^处理 \d+ 处冲突$/ })
  const syncNowButton = pageB.getByRole('button', { name: '立即同步', exact: true })
  await expect(resolveConflictsButton.or(syncNowButton)).toBeVisible({ timeout: 15_000 })
  if (await resolveConflictsButton.isVisible()) {
    await resolveConflictsButton.click()
    const conflictDialog = pageB.getByRole('dialog')
    await expect(conflictDialog).toBeVisible()
    const navItems = conflictDialog.locator('.sync-conflict-nav-item')
    const count = await navItems.count()
    for (let i = 0; i < count; i++) {
      await navItems.nth(i).click()
      const batchRemote = conflictDialog.getByRole('button', { name: '整条用另一台', exact: true })
      if (await batchRemote.isVisible()) {
        await batchRemote.click()
      } else {
        const remoteRadios = conflictDialog.getByRole('radio').filter({ hasText: '另一台设备' })
        const radioCount = await remoteRadios.count()
        for (let r = 0; r < radioCount; r++) {
          await remoteRadios.nth(r).click()
        }
      }
    }
    const applyButton = conflictDialog.getByRole('button', { name: /^合入 \d+ 项更新$/ })
    await expect(applyButton).toBeEnabled()
    await applyButton.click()
    await expect(conflictDialog).toHaveCount(0)
  }
  await expect(pageB.getByRole('button', { name: '立即同步', exact: true })).toBeVisible()

  await pageB.getByRole('button', { name: '全部卡片', exact: true }).click()
  await expect(pageB.getByRole('button', { name: 'Web Sync Question', exact: true })).toBeVisible()

  await contextB.close()
  expect(errors).toEqual([])
})
