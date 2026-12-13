import { readFile, readdir, access, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const FORBIDDEN_CHUNK_PATTERNS = [/__TAURI_INTERNALS__/, /__TAURI_IPC__/, /@tauri-apps\//]

function checkManifestKey(key) {
  if (key.startsWith('plugins/') || key.startsWith('docs/examples/'))
    throw new Error(`Plugin source leaked into the application build: ${key}`)
  if (
    key.includes('plugins/leetcode') ||
    key.includes('desktop/') ||
    key.includes('platform-desktop') ||
    key.includes('platform/desktop') ||
    key.includes('@tauri-apps')
  )
    throw new Error(`Desktop module leaked into the static build: ${key}`)
}

async function listJsFiles(directory) {
  const files = []
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return files
    throw error
  }
  for (const entry of entries) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await listJsFiles(fullPath)))
    else if (entry.isFile() && /\.(?:m?js)$/.test(entry.name)) files.push(fullPath)
  }
  return files
}

export async function checkStaticBuild(distDir = 'dist') {
  const manifestPath = join(distDir, '.vite/manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  for (const [key, entry] of Object.entries(manifest)) {
    checkManifestKey(key)
    if (typeof entry?.src === 'string') checkManifestKey(entry.src)
    if (typeof entry?.file === 'string') checkManifestKey(entry.file)
  }
  for (const filePath of await listJsFiles(join(distDir, 'assets'))) {
    const source = await readFile(filePath, 'utf8')
    for (const pattern of FORBIDDEN_CHUNK_PATTERNS) {
      if (pattern.test(source))
        throw new Error(`Desktop runtime reference (${pattern}) leaked into chunk: ${filePath}`)
    }
  }

  const catalogPath = join(distDir, 'plugins/catalog.json')
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'))
  if (!Array.isArray(catalog) || catalog.length === 0)
    throw new Error('Static build plugin catalog is missing or empty.')
  const expectedPluginFiles = new Set(['catalog.json'])
  const defaultPluginPaths = new Set()
  const optionalPluginPaths = new Set()
  for (const entry of catalog) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.path !== 'string')
      throw new Error('Invalid entry in static build plugin catalog.')
    if (entry.kind === 'local')
      throw new Error(`Local-only plugin leaked into static catalog: ${entry.id}`)
    const expectedPath = `plugins/${entry.id}.repeaty-plugin`
    if (entry.path !== expectedPath)
      throw new Error(`Unexpected plugin catalog path for ${entry.id}: ${entry.path}`)
    const pkg = JSON.parse(await readFile(join(distDir, entry.path), 'utf8'))
    if (pkg?.manifest?.kind === 'local')
      throw new Error(`Local-only plugin package leaked into static build: ${entry.id}`)
    expectedPluginFiles.add(`${entry.id}.repeaty-plugin`)
    if (entry.installByDefault) defaultPluginPaths.add(entry.path)
    else optionalPluginPaths.add(entry.path)
  }
  for (const name of await readdir(join(distDir, 'plugins'))) {
    if (!expectedPluginFiles.has(name))
      throw new Error(`Uncatalogued plugin asset leaked into static build: plugins/${name}`)
  }
  console.log('Static build contains no desktop, local-only plugin, or LeetCode modules.')

  // Build metadata is only used for the check above. Pages excludes hidden files;
  // remove it locally too, so offline browser tests exercise the deployed artifact.
  await unlink(manifestPath)

  const worker = await readFile(join(distDir, 'sw.js'), 'utf8')
  const files = JSON.parse(worker.match(/^const FILES = (.+)$/m)?.[1] ?? 'null')
  if (!Array.isArray(files)) throw new Error('Missing service worker precache list.')
  const precacheSet = new Set(files)
  for (const file of files) {
    if (file.split('/').some((part) => part.startsWith('.')))
      throw new Error(`Hidden build metadata must not be precached: ${file}`)
    await access(join(distDir, file))
  }
  if (!precacheSet.has('plugins/catalog.json'))
    throw new Error('Service worker precache list must include plugins/catalog.json.')
  for (const path of defaultPluginPaths) {
    if (!precacheSet.has(path)) throw new Error(`Default plugin package must be precached: ${path}`)
  }
  for (const path of optionalPluginPaths) {
    if (precacheSet.has(path))
      throw new Error(`Optional plugin package must not be precached in sw.js: ${path}`)
  }
  console.log('Every precached file exists in the deployable static artifact.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await checkStaticBuild()
