// Real WebKit, Rust IPC, native folder picker, and actual application restart.
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const exec = promisify(execFile)
const xdotool = process.env.REPEATY_XDOTOOL || 'xdotool'
const root = await mkdtemp(join(tmpdir(), 'repeaty-workspace-ui-'))
const selected = join(root, 'workspace'),
  nonempty = join(root, 'nonempty')
await mkdir(selected)
await mkdir(nonempty)
await writeFile(join(nonempty, 'keep.txt'), 'preserve this file')
const log = []
const env = {
  ...process.env,
  XDG_DATA_HOME: join(root, 'data'),
  XDG_CONFIG_HOME: join(root, 'config'),
  WEBKIT_DISABLE_DMABUF_RENDERER: '1',
  GDK_BACKEND: 'x11',
  GTK_IM_MODULE: 'gtk-im-context-simple',
  XMODIFIERS: '@im=none',
}
const args = ['--port', '4449', '--native-port', '4450']
if (process.env.REPEATY_WEBDRIVER) args.push('--native-driver', process.env.REPEATY_WEBDRIVER)
const driver = spawn('tauri-driver', args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
driver.on('error', (error) => log.push(error.message))
for (const stream of [driver.stdout, driver.stderr])
  stream.on('data', (bytes) => log.push(bytes.toString()))
let session
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function command(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`http://127.0.0.1:4449${path}`, {
    method,
    signal: AbortSignal.timeout(30_000),
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const result = await response.json()
  if (!response.ok || result.value?.error) throw Error(JSON.stringify(result))
  return result.value
}
async function until(read, label) {
  let last
  for (let i = 0; i < 120; i++) {
    try {
      const value = await read()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(250)
  }
  throw Error(`Timed out: ${label}: ${last ?? ''}`)
}
const execute = (script, ...args) => command(`/session/${session}/execute/sync`, { script, args })
const visibleButtonTextFn =
  'const label=(el)=>{const clone=el.cloneNode(true);clone.querySelectorAll("[aria-hidden=\\"true\\"]").forEach(n=>n.remove());return clone.textContent.trim()};'
const click = async (text) => {
  await until(
    () =>
      execute(
        `${visibleButtonTextFn}return [...document.querySelectorAll('button')].some(b=>label(b)===arguments[0]&&!b.disabled&&b.getClientRects().length)`,
        text,
      ),
    text,
  )
  return execute(
    `${visibleButtonTextFn}const button=[...document.querySelectorAll('button')].find(b=>label(b)===arguments[0]&&!b.disabled&&b.getClientRects().length);if(!button)throw Error('Missing button '+arguments[0]);button.click()`,
    text,
  )
}
const clickInDialog = async (text) => {
  await until(
    () =>
      execute(
        `${visibleButtonTextFn}return [...document.querySelectorAll('[role="dialog"] button')].some(b=>label(b)===arguments[0]&&!b.disabled&&b.getClientRects().length)`,
        text,
      ),
    `dialog button ${text}`,
  )
  return execute(
    `${visibleButtonTextFn}const button=[...document.querySelectorAll('[role="dialog"] button')].find(b=>label(b)===arguments[0]&&!b.disabled&&b.getClientRects().length);if(!button)throw Error("Missing dialog button "+arguments[0]);button.click()`,
    text,
  )
}
const clickMenuAction = async (triggerLabel, itemLabel) => {
  await until(
    () =>
      execute(
        'return [...document.querySelectorAll("button")].some(b=>b.getAttribute("aria-label")===arguments[0]&&!b.disabled&&b.getClientRects().length)',
        triggerLabel,
      ),
    `menu trigger ${triggerLabel}`,
  )
  await execute(
    'const trigger=[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")===arguments[0]&&!b.disabled&&b.getClientRects().length);if(!trigger)throw Error("Missing menu trigger "+arguments[0]);if(trigger.getAttribute("aria-expanded")!=="true")trigger.click()',
    triggerLabel,
  )
  await until(
    () =>
      execute(
        `${visibleButtonTextFn}return [...document.querySelectorAll('[role="menuitem"]')].some(i=>label(i)===arguments[0]&&i.getAttribute('aria-disabled')!=='true'&&i.getClientRects().length)`,
        itemLabel,
      ),
    `menu item ${itemLabel}`,
  )
  return execute(
    `${visibleButtonTextFn}const item=[...document.querySelectorAll('[role="menuitem"]')].find(i=>label(i)===arguments[0]&&i.getAttribute('aria-disabled')!=='true'&&i.getClientRects().length);if(!item)throw Error("Missing menu item "+arguments[0]);item.click()`,
    itemLabel,
  )
}
const invoke = (name, args = {}) =>
  execute('return window.__TAURI_INTERNALS__.invoke(arguments[0],arguments[1])', name, args)
const navigate = async (id) => {
  const selector = `.main-nav button[data-navigation-id="${id}"]`
  await until(() => execute('return Boolean(document.querySelector(arguments[0]))', selector), id)
  await execute(
    'const b=document.querySelector(arguments[0]);if(!b)throw Error("Missing nav "+arguments[0]);b.click()',
    selector,
  )
}
const enter = () => navigate('workspace')
async function ensureChinese(returnTo) {
  if (await execute("return document.documentElement.lang==='zh-CN'")) return
  await navigate('settings')
  await until(
    () => execute('return Boolean(document.querySelector(\'[data-category-key="general"]\'))'),
    'general settings category',
  )
  await execute(
    'const g=document.querySelector(\'[data-category-key="general"]\');if(g&&g.getAttribute("aria-expanded")==="false"){g.focus();g.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}))}',
  )
  await until(
    () =>
      execute('return Boolean(document.querySelector(\'[data-category-key="general.language"]\'))'),
    'language settings category',
  )
  await execute('document.querySelector(\'[data-category-key="general.language"]\').click()')
  await until(
    () =>
      execute(
        'return [...document.querySelectorAll(".ui-setting-field")].some(f=>/^(界面语言|Interface language)$/.test(f.querySelector("label")?.textContent?.trim()??"")&&Boolean(f.querySelector(\'[role="combobox"]\')))',
      ),
    'language setting field',
  )
  await execute(
    'const f=[...document.querySelectorAll(".ui-setting-field")].find(f=>/^(界面语言|Interface language)$/.test(f.querySelector("label")?.textContent?.trim()??""));const c=f.querySelector(\'[role="combobox"]\');c.focus();c.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}))',
  )
  await until(
    () =>
      execute(
        'return [...document.querySelectorAll(\'[role="option"]\')].some(o=>o.textContent?.trim()==="中文（简体）")',
      ),
    'zh-CN language option',
  )
  await execute(
    'const o=[...document.querySelectorAll(\'[role="option"]\')].find(o=>o.textContent?.trim()==="中文（简体）");o.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))',
  )
  await until(() => execute("return document.documentElement.lang==='zh-CN'"), 'zh-CN active')
  await navigate(returnTo)
}
async function start() {
  session = (
    await command('/session', {
      capabilities: {
        alwaysMatch: {
          'tauri:options': {
            application: resolve(
              process.env.REPEATY_DESKTOP_BINARY ?? 'src-tauri/target/debug/repeaty-desktop',
            ),
          },
        },
      },
    })
  ).sessionId
  await until(
    () => execute("return Boolean(document.querySelector('.workspace-welcome, .deck-title'))"),
    'workspace UI ready',
  )
  if (process.env.REPEATY_EXPECT_BUNDLED === '1')
    assert.equal(
      await execute(
        "return location.origin==='tauri://localhost'||location.origin==='http://tauri.localhost'||location.origin==='https://tauri.localhost'",
      ),
      true,
    )
  const hadDeck = await execute("return Boolean(document.querySelector('.deck-title'))")
  await ensureChinese(hadDeck ? 'overview' : 'workspace')
  await until(
    () => execute("return Boolean(document.querySelector('.workspace-welcome, .deck-title'))"),
    'workspace UI ready in zh-CN',
  )
}
async function picker(button, path) {
  await click(button)
  const chooser = await until(async () => {
    const { stdout } = await exec(xdotool, ['search', '--onlyvisible', '--name', 'Select Folder'])
    return stdout.trim().split('\n').at(-1)
  }, 'native folder picker')
  await exec(xdotool, ['windowfocus', '--sync', chooser])
  if (path === null) await exec(xdotool, ['key', '--clearmodifiers', 'Escape'])
  else {
    await exec(xdotool, ['key', '--clearmodifiers', 'ctrl+l', 'ctrl+a'])
    await exec(xdotool, ['type', '--clearmodifiers', path])
    await exec(xdotool, ['key', '--clearmodifiers', 'Return'])
    await sleep(250)
    // A populated folder first completes its path; a second Enter enters that folder.
    const visible = async () => {
      try {
        return (await exec(xdotool, ['search', '--onlyvisible', '--name', 'Select Folder'])).stdout
          .split('\n')
          .includes(chooser)
      } catch {
        return false
      }
    }
    if (await visible()) {
      await exec(xdotool, ['key', '--clearmodifiers', 'Return'])
      await sleep(250)
    }
    // GTK releases use either Open or Select as the folder accept mnemonic.
    if (await visible()) {
      await exec(xdotool, ['key', '--clearmodifiers', 'alt+o'])
      await sleep(250)
    }
    if (await visible()) await exec(xdotool, ['key', '--clearmodifiers', 'alt+s'])
  }
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'||Boolean(document.querySelector('.deck-title'))",
      ),
    'folder action settled',
  )
}
async function nativeLibrary() {
  const status = await invoke('workspace_status')
  return invoke('workspace_read', { token: status.active.token, request: { type: 'load' } })
}
function assertLearningEqual(actual, expected) {
  assert.ok(actual.revision >= expected.revision)
  const { studyActivity: actualActivity = [], ...actualRest } = actual.library
  const { studyActivity: expectedActivity = [], ...expectedRest } = expected.library
  assert.deepEqual(actualRest, expectedRest)
  for (const previous of expectedActivity) {
    const current = actualActivity.find((entry) => entry.id === previous.id)
    assert.ok(current, `Missing studyActivity entry ${previous.id}`)
    assert.ok(current.activeMs >= previous.activeMs)
    assert.ok(Date.parse(current.endedAt) >= Date.parse(previous.endedAt))
  }
}
const fill = (selector, value) =>
  execute(
    "const el=document.querySelector(arguments[0]);if(!el)throw Error('Missing field');el.value=arguments[1];el.dispatchEvent(new Event('input',{bubbles:true}))",
    selector,
    value,
  )
async function ready() {
  await until(
    () => execute("return Boolean(document.querySelector('.deck-title'))"),
    'learning library ready',
  )
  await ensureChinese('overview')
  await until(
    () => execute("return Boolean(document.querySelector('.deck-title'))"),
    'learning library ready in zh-CN',
  )
}
try {
  await until(async () => {
    await command('/status')
    return true
  }, 'driver ready')
  await start()
  assert.equal((await invoke('workspace_status')).active, null)
  assert.deepEqual(await execute('return indexedDB.databases().then(d=>d.map(x=>x.name))'), [])
  await picker('创建学习库', selected)
  await ready()
  const first = (await invoke('workspace_status')).active
  const seeded = await nativeLibrary()
  assert.equal(seeded.library.cards.length, 27)
  assert.ok(seeded.revision >= 1)
  assert.equal(
    await execute(
      "return document.body.textContent.includes('上游地址')||document.body.textContent.includes('用户名')",
    ),
    false,
  )
  await click('添加卡片')
  await until(() => execute("return Boolean(document.querySelector('#card-front'))"), 'note editor')
  await fill('#card-front', 'Native workspace question🙂')
  await fill('#card-back', 'Native answer **中文：**正文\n\n第二段')
  await click('保存卡片')
  await until(
    async () => (await nativeLibrary()).library.notes.length === seeded.library.notes.length + 1,
    'note saved',
  )
  let saved = await nativeLibrary()
  const note = saved.library.notes.find((n) => n.front === 'Native workspace question🙂')
  assert.ok(note)
  await navigate('overview')
  await click('开始复习')
  await click('显示答案')
  await execute(
    "const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith('良好')&&!b.disabled);if(!b)throw Error('Missing grade');b.click()",
  )
  await until(async () => (await nativeLibrary()).library.reviews.length === 1, 'rating persisted')
  const rated = await nativeLibrary()
  await enter()
  await until(
    () => execute("return Boolean(document.querySelector('.workspace-active'))"),
    'active directory',
  )
  const docs = await invoke('workspace_read', {
    token: first.token,
    request: { type: 'documents', ids: [note.id] },
  })
  assert.equal(docs.length, 1)
  const doc = docs[0]
  const original = await readFile(join(selected, doc.path), 'utf8')
  const moved = 'notes/外部编辑.md'
  await rename(join(selected, doc.path), join(selected, moved))
  await writeFile(
    join(selected, moved),
    original.replace('Native workspace question🙂', '外部编辑后的题目🙂'),
  )
  await until(
    () =>
      execute(
        "return [...document.querySelectorAll('.workspace-file')].some(b=>b.textContent.includes('改名并修改'))",
      ),
    'external rename detected automatically',
  )
  await execute(
    "[...document.querySelectorAll('.workspace-file')].find(b=>b.textContent.includes('改名并修改')).click()",
  )
  await click('接受修改')
  await click('确认接受')
  await until(
    async () =>
      (await nativeLibrary()).library.notes.find((n) => n.id === note.id)?.front ===
      '外部编辑后的题目🙂',
    'external edit accepted',
  )
  saved = await nativeLibrary()
  assert.deepEqual(saved.library.cards, rated.library.cards)
  assert.deepEqual(saved.library.reviews, rated.library.reviews)
  // A process restart must restore the real directory, not a browser-local copy.
  await command(`/session/${session}`, undefined, 'DELETE')
  session = undefined
  await start()
  await ready()
  assertLearningEqual(await nativeLibrary(), saved)
  assert.notEqual((await invoke('workspace_status')).active.token, first.token)
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'inspector ready',
  )
  // Remove a graded note outside the app and restore it after another real restart.
  const beforeRemoval = await nativeLibrary()
  const gradedCard = beforeRemoval.library.cards.find(
    (card) => card.id === beforeRemoval.library.reviews[0].cardId,
  )
  const removedCards = beforeRemoval.library.cards.filter(
    (card) => card.noteId === gradedCard.noteId,
  )
  let active = (await invoke('workspace_status')).active
  const [removedDoc] = await invoke('workspace_read', {
    token: active.token,
    request: { type: 'documents', ids: [gradedCard.noteId] },
  })
  await rm(join(selected, removedDoc.path))
  await until(
    () =>
      execute(
        "return [...document.querySelectorAll('.workspace-file')].some(b=>b.textContent.includes(arguments[0])&&b.textContent.includes('文件缺失'))",
        removedDoc.path,
      ),
    'external deletion detected',
  )
  await execute(
    "[...document.querySelectorAll('.workspace-file')].find(b=>b.textContent.includes(arguments[0])).click()",
    removedDoc.path,
  )
  await click('移除这条笔记')
  await until(
    () =>
      execute(
        "return document.querySelector('[role=\"dialog\"]')?.textContent.includes('确认移除笔记')",
      ),
    'removal confirmation',
  )
  await mkdir('test-results', { recursive: true })
  await writeFile(
    'test-results/workspace-file-removal.png',
    Buffer.from(await command(`/session/${session}/screenshot`), 'base64'),
  )
  await click('确认移除')
  await until(
    async () =>
      !(await nativeLibrary()).library.notes.some((note) => note.id === gradedCard.noteId),
    'note retired',
  )
  const retired = await invoke('workspace_read', {
    token: active.token,
    request: { type: 'retired-note', id: gradedCard.noteId },
  })
  assert.deepEqual(
    retired.cards.map((card) => card.id).sort(),
    removedCards.map((card) => card.id).sort(),
  )
  assert.deepEqual(
    retired.reviews,
    beforeRemoval.library.reviews.filter((review) =>
      removedCards.some((card) => card.id === review.cardId),
    ),
  )
  await command(`/session/${session}`, undefined, 'DELETE')
  session = undefined
  await start()
  await ready()
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'retirement restored after restart',
  )
  // Retired notes moved to 备份与恢复 → 存储空间 in Wave 2; restore uses archived metadata.
  await navigate('backup')
  await until(
    () =>
      execute(
        `${visibleButtonTextFn}return [...document.querySelectorAll('[role="tab"]')].some(t=>label(t)==='存储空间')`,
      ),
    'backup storage tab',
  )
  await execute(
    `${visibleButtonTextFn}const tab=[...document.querySelectorAll('[role="tab"]')].find(t=>label(t)==='存储空间');if(!tab)throw Error('Missing storage tab');tab.click()`,
  )
  await click('恢复笔记')
  await click('确认恢复')
  await until(
    async () => (await nativeLibrary()).library.notes.some((note) => note.id === gradedCard.noteId),
    'retired note restored',
  )
  saved = await nativeLibrary()
  const byId = (cards) => [...cards].sort((a, b) => a.id.localeCompare(b.id))
  assert.deepEqual(byId(saved.library.cards), byId(beforeRemoval.library.cards))
  assert.deepEqual(saved.library.reviews, beforeRemoval.library.reviews)
  assert.equal(await readFile(join(selected, removedDoc.path), 'utf8'), removedDoc.raw)
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'file refresh completed',
  )
  // Exercise source/attachment acceptance in the bundled WebKit client, rather
  // than relying on Chromium or calling the repository directly from the page.
  const sourcePath = 'sources/原生材料.md'
  const firstImage = await readFile('src/core/starter/recall.png')
  const secondImage = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hfoAAAAASUVORK5CYII=',
    'base64',
  )
  const audio = Buffer.alloc(16044)
  audio.write('RIFF', 0)
  audio.writeUInt32LE(audio.length - 8, 4)
  audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16)
  audio.writeUInt16LE(1, 20)
  audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(8000, 24)
  audio.writeUInt32LE(16000, 28)
  audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34)
  audio.write('data', 36)
  audio.writeUInt32LE(16000, 40)
  await writeFile(join(selected, 'assets/native.png'), firstImage)
  await writeFile(join(selected, 'assets/native.wav'), audio)
  const sourceBody =
    '# 原生材料\n\n原版摘录🙂\n\n' +
    'Long source and 中文。\n\n'.repeat(400) +
    '![图片](../assets/native.png)\n\n<audio src="../assets/native.wav" controls></audio>\n'
  await writeFile(join(selected, sourcePath), sourceBody)
  const selectSourceFile = async () => {
    await click('重新扫描')
    await until(
      () =>
        execute(
          "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
        ),
      'source scan settled',
    )
    await execute(
      "[...document.querySelectorAll('.workspace-file')].find(b=>b.textContent.includes(arguments[0])).click()",
      sourcePath,
    )
  }
  const acceptSourceFile = async () => {
    await click('接受修改')
    await click('确认接受')
    await until(
      () =>
        execute(
          "return !document.querySelector('[role=\"dialog\"]')&&document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
        ),
      'source acceptance completed',
    )
  }
  await selectSourceFile()
  await acceptSourceFile()
  const firstSource = (await nativeLibrary()).library.sources.find(
    (source) => source.title === '原生材料',
  )
  assert.ok(firstSource)
  const showSourceBody = async (expectedBody) => {
    await navigate('sources')
    await until(
      () =>
        execute(
          "const el=document.querySelector('.source-text, .source-markdown-preview');return Boolean(el)&&el.getAttribute('aria-busy')==='false'",
        ),
      'source reader ready',
    )
    if (await execute("return Boolean(document.querySelector('.source-markdown-preview'))"))
      await clickMenuAction('材料操作', '查看 Markdown 原文')
    await until(
      () =>
        execute(
          "return document.querySelector('.source-text')?.value===arguments[0]",
          expectedBody,
        ),
      'source text loaded',
    )
    await clickMenuAction('材料操作', '阅读 Markdown 预览')
  }
  await showSourceBody(sourceBody)
  const previewReady = (selector, width) =>
    execute(
      'const p=document.querySelector(arguments[0]);return Boolean(p?.querySelector("img")?.naturalWidth' +
        (width === 1 ? '===1' : '>1') +
        '&&Number.isFinite(p?.querySelector("audio")?.duration))',
      selector,
    )
  const showMedia = async (selector, width) => {
    await until(
      () =>
        execute(
          'return Boolean(document.querySelector(arguments[0])?.querySelector("img"))',
          selector,
        ),
      'media elements rendered',
    )
    await execute(
      'document.querySelector(arguments[0]).querySelector("img").scrollIntoView({block:"center"})',
      selector,
    )
    await until(() => previewReady(selector, width), 'native image and audio decoded')
  }
  await showMedia('.source-markdown-preview', 2)
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'source reader closed',
  )
  active = (await invoke('workspace_status')).active
  const [sourceDoc] = await invoke('workspace_read', {
    token: active.token,
    request: { type: 'documents', ids: [firstSource.id] },
  })
  const changedBody =
    '# 第二版\n\n新的正文。\n\n![图片](../assets/native.png)\n\n<audio src="../assets/native.wav" controls></audio>\n'
  await writeFile(join(selected, sourcePath), sourceDoc.raw.replace(sourceBody, changedBody))
  await writeFile(join(selected, 'assets/native.png'), secondImage)
  await selectSourceFile()
  await acceptSourceFile()
  const changedSource = (await nativeLibrary()).library.sources.find(
    (source) => source.id === firstSource.id,
  )
  assert.equal(changedSource.versions[0].mediaId, firstSource.mediaId)
  assert.notEqual(changedSource.inlineMedia[0].mediaId, firstSource.inlineMedia[0].mediaId)
  await showSourceBody(changedBody)
  await showMedia('.source-markdown-preview', 1)
  await clickMenuAction('材料操作', '历史版本')
  await until(
    () => execute('return Boolean(document.querySelector(".source-version-list button"))'),
    'source version list',
  )
  await execute('document.querySelector(".source-version-list button").click()')
  await until(
    () =>
      execute(
        "return document.querySelector('.source-original')?.textContent===arguments[0]",
        sourceBody,
      ),
    'original source version loaded',
  )
  await clickInDialog('阅读 Markdown 预览')
  await showMedia('[role="dialog"] .card-content', 2)
  await writeFile(
    'test-results/workspace-source-native.png',
    Buffer.from(await command(`/session/${session}/screenshot`), 'base64'),
  )
  await clickInDialog('关闭')
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'source versions persisted',
  )
  saved = await nativeLibrary()
  await command(`/session/${session}`, undefined, 'DELETE')
  session = undefined
  await start()
  await ready()
  assertLearningEqual(await nativeLibrary(), saved)
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'source versions reopened',
  )
  await writeFile(
    'test-results/workspace-active-wide.png',
    Buffer.from(await command(`/session/${session}/screenshot`), 'base64'),
  )
  await command(`/session/${session}/window/rect`, { width: 720, height: 720 })
  assert.equal(
    await execute('return document.documentElement.scrollWidth<=window.innerWidth'),
    true,
  )
  await writeFile(
    'test-results/workspace-active-narrow.png',
    Buffer.from(await command(`/session/${session}/screenshot`), 'base64'),
  )
  await command(`/session/${session}/window/rect`, { width: 1280, height: 850 })
  await picker('创建学习库', nonempty)
  assert.equal(await readFile(join(nonempty, 'keep.txt'), 'utf8'), 'preserve this file')
  assert.equal((await invoke('workspace_status')).active.id, first.id)
  await picker('打开目录', null)
  await click('关闭目录')
  await until(async () => (await invoke('workspace_status')).active === null, 'closed')
  await until(
    () => execute("return Boolean(document.querySelector('.workspace-welcome'))"),
    'empty workspace view',
  )
  await until(
    () => execute("return Boolean(document.querySelector('.workspace-recent-entry'))"),
    'recent workspace entry',
  )
  await execute("document.querySelector('.workspace-recent-entry').click()")
  await ready()
  assertLearningEqual(await nativeLibrary(), saved)
  await enter()
  await until(
    () =>
      execute(
        "return document.querySelector('.workspace-manager')?.getAttribute('aria-busy')==='false'",
      ),
    'recent workspace monitor ready',
  )
  const probe = 'notes/监听重开.md'
  await writeFile(join(selected, probe), '外部临时笔记，等待用户确认。')
  await until(
    () =>
      execute(
        "return [...document.querySelectorAll('.workspace-file')].some(node=>node.textContent.includes(arguments[0]))",
        probe,
      ),
    'watch resumes after close and reopen',
  )
  assertLearningEqual(await nativeLibrary(), saved)
  await rm(join(selected, probe))
  await until(
    () =>
      execute(
        "return ![...document.querySelectorAll('.workspace-file')].some(node=>node.textContent.includes(arguments[0]))",
        probe,
      ),
    'unaccepted file removal detected',
  )
  assertLearningEqual(await nativeLibrary(), saved)
  assert.deepEqual(await execute('return indexedDB.databases().then(d=>d.map(x=>x.name))'), [])
  console.log(
    'Native workspace: create/open/cancel, automatic starter, actual card edit and rating, automatic external rename/deletion detection, explicit Markdown acceptance, stable schedules, graded note restoration across restart, source versions with old image/audio snapshots, monitoring after recent reopen and no IndexedDB passed',
  )
} catch (error) {
  try {
    log.push(
      JSON.stringify(
        await execute(
          'return [...document.querySelectorAll(".source-markdown-preview img, .source-markdown-preview audio, [role=\\"dialog\\"] img, [role=\\"dialog\\"] audio")].map(n=>({tag:n.tagName,src:n.getAttribute("src"),width:n.naturalWidth,ready:n.readyState,error:n.error?.code}))',
        ),
      ),
    )
  } catch {}
  await mkdir('test-results', { recursive: true })
  // Capture the native chooser as well as the webview, only on an explicitly
  // isolated test display. A WebDriver screenshot cannot include GTK windows.
  if (process.env.REPEATY_CAPTURE_NATIVE_SCREEN === '1')
    try {
      await exec('/usr/bin/python3', [
        '-c',
        "import os,sys; from PIL import ImageGrab; ImageGrab.grab(xdisplay=os.environ['DISPLAY']).save(sys.argv[1])",
        resolve('test-results/workspace-active-native-screen.png'),
      ])
    } catch (issue) {
      log.push(`Native display capture unavailable: ${issue}`)
    }
  try {
    if (session)
      await writeFile(
        'test-results/workspace-active-native.png',
        Buffer.from(await command(`/session/${session}/screenshot`), 'base64'),
      )
  } catch {}
  await writeFile(
    'test-results/workspace-active-native.log',
    [String(error), ...log].join('\n').slice(-131072),
  )
  throw error
} finally {
  if (session)
    try {
      await command(`/session/${session}`, undefined, 'DELETE')
    } catch {}
  driver.kill('SIGTERM')
  await rm(root, { recursive: true, force: true })
}
