#!/usr/bin/env node
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import * as sharedVue from 'vue'
import { readFile, writeFile, mkdir, rm, readdir, lstat, realpath } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { watch, existsSync } from 'node:fs'
import { parseArgs } from 'node:util'

const reservedPluginIds = new Set(['flashcard', 'unavailable'])
const reservedWindowsDeviceName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/

const runtimeExports = [
  't',
  'locale',
  'createTranslator',
  'readSetting',
  'writeSetting',
  'persistSetting',
  'registerSettings',
  'registerPage',
  'registerWidget',
  'registerSourceConnector',
  'registerImporter',
  'registerReader',
  'registerCommand',
  'registerSearchProvider',
  'materials',
  'study',
  'automation',
  'network',
  'tasks',
  'resources',
  'practiceContentRevision',
  'hasAttemptBody',
  'MediaList',
  'CardContent',
  'PracticeHistory',
  'AttemptBody',
  'AppPage',
  'SettingGroup',
  'SettingSection',
  'SettingField',
  'UiButton',
  'UiIconButton',
  'UiNotice',
  'UiStatus',
  'UiInput',
  'UiTextarea',
  'UiSelect',
  'UiCheckbox',
  'UiProgress',
  'UiCollapsible',
  'vUiControl',
  'vUiButton',
  'pluginData',
  'nativePlugin',
  'onDispose',
  'pluginFiles',
]
export async function buildPlugin(directory, { outdir } = {}) {
  directory = resolve(directory)
  let pkg = {}
  try {
    pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (pkg.scripts?.['prepare:assets']) {
    await new Promise((resolve, reject) => {
      const child = spawn(
        process.platform === 'win32' ? 'npm.cmd' : 'npm',
        ['run', 'prepare:assets'],
        {
          cwd: directory,
          stdio: 'inherit',
          shell: process.platform === 'win32',
          windowsHide: true,
        },
      )
      child.on('error', reject)
      child.on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error('Plugin asset preparation failed')),
      )
    })
  }
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
  if (
    typeof manifest.id !== 'string' ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(manifest.id) ||
    manifest.apiVersion !== 1
  )
    throw new Error('Invalid plugin manifest')
  if (reservedPluginIds.has(manifest.id) || reservedWindowsDeviceName.test(manifest.id))
    throw new Error(`Reserved plugin id: ${manifest.id}`)
  if (
    typeof manifest.author !== 'string' ||
    !manifest.author.trim() ||
    manifest.author.trim().length > 100
  )
    throw new Error('Plugin manifest must declare a non-empty author (1–100 characters)')
  manifest.author = manifest.author.trim()
  let readme
  try {
    const bytes = await readFile(join(directory, 'README.md'))
    if (bytes.length > 256 * 1024)
      throw new Error('Plugin README exceeds the 256 KiB host package limit')
    readme = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const sdk = '\0repeaty-public-plugin-sdk'
  const vueRuntime = '\0repeaty-shared-vue'
  const output = await build({
    configFile: false,
    root: directory,
    plugins: [
      {
        name: 'repeaty-public-sdk',
        enforce: 'pre',
        resolveId(id) {
          if (id === '@repeaty/plugin-api') return sdk
          if (id === 'vue') return vueRuntime
        },
        load(id) {
          if (id === sdk)
            return {
              code: runtimeExports
                .map(
                  (name) =>
                    `export const ${name} = /*#__PURE__*/ (() => __repeatySdkContext_v1__.${name})();`,
                )
                .join('\n'),
              moduleSideEffects: false,
            }
          if (id === vueRuntime)
            return {
              code: Object.keys(sharedVue)
                .filter((name) => /^[a-zA-Z_$][\w$]*$/.test(name) && name !== 'default')
                .map(
                  (name) =>
                    `export const ${name} = /*#__PURE__*/ (() => globalThis.__REPEATY_PLUGIN_HOST__.vue.${name})();`,
                )
                .join('\n'),
              moduleSideEffects: false,
            }
        },
      },
      vue(),
    ],
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: join(directory, 'src/index.ts'), formats: ['es'], fileName: 'main' },
      rolldownOptions: { output: { inlineDynamicImports: true, codeSplitting: false } },
      cssCodeSplit: false,
      minify: true,
    },
  })
  const files = (Array.isArray(output) ? output[0] : output).output
  const code = files.find((file) => file.type === 'chunk' && file.isEntry)?.code
  if (!code) throw new Error('Missing plugin entry')
  // Lazy Vue components must retain their own SDK after module evaluation finishes.
  const main =
    'const __repeatySdkContext_v1__ = globalThis.__REPEATY_PLUGIN_HOST__.current;\n' +
    code +
    `\n//# sourceURL=repeaty-plugin://${manifest.id}/${manifest.version}/main.js\n`
  const styles = files
    .filter((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
    .map((file) => String(file.source))
    .join('\n')
  const assets = {}
  let assetBytes = 0
  async function collect(path = '') {
    let entries
    try {
      entries = await readdir(join(directory, 'assets', path), { withFileTypes: true })
    } catch (error) {
      if (!path && error.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const name = path ? `${path}/${entry.name}` : entry.name
      if (
        name.length > 240 ||
        !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(entry.name) ||
        entry.name.endsWith('.') ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(entry.name)
      )
        throw new Error('Invalid plugin asset path')
      const filename = join(directory, 'assets', name)
      const stat = await lstat(filename)
      if (stat.isSymbolicLink()) throw new Error('Plugin assets cannot be links')
      if (stat.isDirectory()) {
        await collect(name)
        continue
      }
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024)
        throw new Error('Plugin asset exceeds 8 MiB')
      const bytes = await readFile(filename)
      assetBytes += bytes.length
      if (assetBytes > 24 * 1024 * 1024 || Object.keys(assets).length >= 2000)
        throw new Error('Plugin assets exceed package limits')
      const extension = name.split('.').pop().toLowerCase()
      const type =
        {
          js: 'text/javascript',
          mjs: 'text/javascript',
          wasm: 'application/wasm',
          json: 'application/json',
          css: 'text/css',
          woff2: 'font/woff2',
          woff: 'font/woff',
          ttf: 'font/ttf',
          otf: 'font/otf',
          png: 'image/png',
          jpg: 'image/jpeg',
          svg: 'image/svg+xml',
        }[extension] ?? 'application/octet-stream'
      assets[name] = { type, base64: bytes.toString('base64') }
    }
  }
  await collect()
  const bundle = {
    manifest,
    main,
    styles,
    ...(readme === undefined ? {} : { readme }),
    ...(Object.keys(assets).length ? { assets } : {}),
  }
  if (Buffer.byteLength(main) > 4 * 1024 * 1024 || Buffer.byteLength(styles) > 1024 * 1024)
    throw new Error('Plugin code or CSS exceeds the host package limit')
  const out = outdir ? resolve(outdir) : join(directory, 'dist')
  await mkdir(out, { recursive: true })
  await Promise.all([
    writeFile(join(out, 'main.js'), main),
    writeFile(join(out, 'styles.css'), styles),
    writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n'),
    writeFile(join(out, manifest.id + '.repeaty-plugin'), JSON.stringify(bundle) + '\n'),
    bundle.assets
      ? writeFile(join(out, 'assets.json'), JSON.stringify(assets))
      : rm(join(out, 'assets.json'), { force: true }),
    readme === undefined
      ? rm(join(out, 'README.md'), { force: true })
      : writeFile(join(out, 'README.md'), readme),
  ])
  return bundle
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(await realpath(resolve(process.argv[1]))).href
) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      watch: { type: 'boolean', default: false },
      outdir: { type: 'string' },
    },
  })
  const directory = resolve(positionals[0] ?? '.')
  const build = () => buildPlugin(directory, { outdir: values.outdir })
  if (!values.watch) await build()
  else {
    let running = false,
      dirty = false,
      timer,
      suppressAssetsUntil = 0,
      assetsWatcher
    const rebuild = async () => {
      if (running) {
        dirty = true
        return
      }
      running = true
      do {
        dirty = false
        try {
          await build()
          console.log('Plugin built. Rescan or reload it in Repeaty.')
        } catch (error) {
          console.error(error instanceof Error ? error.message : error)
        } finally {
          suppressAssetsUntil = Date.now() + 250
        }
      } while (dirty)
      running = false
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        void rebuild()
      }, 150)
    }
    const scheduleAssetChange = () => {
      if (running || Date.now() < suppressAssetsUntil) return
      schedule()
    }
    const assetsDir = join(directory, 'assets')
    const syncAssetsWatcher = () => {
      if (existsSync(assetsDir)) {
        if (!assetsWatcher) {
          try {
            assetsWatcher = watch(assetsDir, { recursive: true }, scheduleAssetChange)
          } catch (error) {
            if (error.code !== 'ENOENT') throw error
          }
        }
      } else if (assetsWatcher) {
        assetsWatcher.close()
        assetsWatcher = undefined
      }
    }
    syncAssetsWatcher()
    const watchers = [
      watch(join(directory, 'src'), { recursive: true }, schedule),
      watch(directory, (_event, name) => {
        const entry = String(name)
        if (['manifest.json', 'README.md', 'package.json'].includes(entry)) schedule()
        else if (entry === 'assets') {
          syncAssetsWatcher()
          scheduleAssetChange()
        }
      }),
    ]
    const stop = () => {
      clearTimeout(timer)
      assetsWatcher?.close()
      for (const watcher of watchers) watcher.close()
    }
    process.once('SIGINT', () => {
      stop()
      process.exit(0)
    })
    process.once('SIGTERM', () => {
      stop()
      process.exit(0)
    })
    await rebuild()
  }
}
