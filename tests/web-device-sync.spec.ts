import { expect, test } from './fixtures/empty-workspace'
import type { Page, Route } from '@playwright/test'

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
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('treeitem', { name: '连接', exact: true }).click()
  const syncItem = page.getByRole('treeitem', { name: '设备同步', exact: true })
  if (await syncItem.isVisible()) await syncItem.click()
  await expect(page.getByRole('heading', { name: '公网中继同步' })).toBeVisible()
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

  // Open Settings -> Connections -> Device sync (verify desktop-only sections are absent)
  await openSyncSettings(page)
  await expect(page.getByRole('treeitem', { name: 'MCP 连接', exact: true })).toHaveCount(0)
  await expect(page.getByRole('treeitem', { name: '工作目录', exact: true })).toHaveCount(0)
  await expect(
    page.getByText('浏览器同步会将本机副本和组密钥保存在当前浏览器站点存储中'),
  ).toBeVisible()

  await page.getByLabel('公网中继地址').fill('https://relay.test')
  await page.getByLabel('访问令牌（可选）').fill('e2e-relay-secret')
  await page.getByRole('button', { name: '保存中继配置', exact: true }).click()
  await page.getByRole('button', { name: '测试中继连接', exact: true }).click()
  await expect(page.getByText('中继连接正常，协议兼容。')).toBeVisible()

  await page.getByRole('button', { name: '创建同步组', exact: true }).click()
  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '立即同步', exact: true }).click()
  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeEnabled()

  // Verify relay never saw plaintext card content
  const relayDump = JSON.stringify([...relay.groups.values()])
  expect(relayDump).not.toContain('Web Sync Question')
  expect(relayDump).not.toContain('Web Sync Answer')

  // Generate and reveal v2 invitation (re-open setup disclosure if group creation collapsed it)
  const setupToggle = page.getByRole('button', { name: '配置中继或添加设备', exact: true })
  if ((await setupToggle.getAttribute('aria-expanded')) !== 'true') {
    await setupToggle.click()
  }
  await page.getByRole('button', { name: '生成同步邀请', exact: true }).click()
  await page.getByRole('button', { name: '显示邀请', exact: true }).click()
  const inviteText = await page.getByLabel('同步邀请', { exact: true }).inputValue()
  expect(JSON.parse(inviteText).version).toBe(2)

  // Reload Device A and confirm sync group & relay URL persist in IndexedDB
  await page.reload()
  await openSyncSettings(page)
  await expect(page.getByText('https://relay.test')).toBeVisible()
  await expect(page.getByRole('button', { name: '立即同步', exact: true })).toBeVisible()

  // Device B: brand-new isolated browser context joins via invitation and receives card
  const contextB = await browser.newContext({ locale: 'zh-CN', baseURL })
  const pageB = await contextB.newPage()
  await pageB.addInitScript(() => {
    window.localStorage.setItem('repeaty:v1:seeded', '1')
  })
  await pageB.route('https://relay.test/**', relay.handle)
  await pageB.goto('./')
  await openSyncSettings(pageB)
  await pageB.getByLabel('另一台设备的同步邀请').fill(inviteText)
  await pageB.getByRole('button', { name: '加入同步组', exact: true }).click()
  await expect(pageB.getByRole('button', { name: '立即同步', exact: true })).toBeVisible()
  await pageB.getByRole('button', { name: '立即同步', exact: true }).click()
  await expect(pageB.getByRole('button', { name: '预览合入', exact: true })).toBeEnabled()
  await pageB.getByRole('button', { name: '预览合入', exact: true }).click()
  // Fresh independent libraries each initialize a 'study' settings singleton; resolve conflicts using remote.
  const resolveButton = pageB.getByRole('button', { name: '查看并处理', exact: true })
  const hasConflict = await resolveButton
    .first()
    .waitFor({ state: 'visible', timeout: 2000 })
    .then(() => true)
    .catch(() => false)
  if (hasConflict) {
    while ((await resolveButton.count()) > 0) {
      await resolveButton.first().click()
      await pageB.getByRole('button', { name: '使用远端版本', exact: true }).click()
      await expect(pageB.getByRole('dialog')).toHaveCount(0)
    }
  }
  await expect(pageB.getByRole('button', { name: '确认合入学习库', exact: true })).toBeEnabled()
  await pageB.getByRole('button', { name: '确认合入学习库', exact: true }).click()
  await expect(pageB.getByText('同步更新已合入学习库。')).toBeVisible()

  await pageB.getByRole('button', { name: '全部卡片', exact: true }).click()
  await expect(pageB.getByRole('button', { name: 'Web Sync Question', exact: true })).toBeVisible()

  await contextB.close()
  expect(errors).toEqual([])
})
