import { build } from 'vite'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('.', import.meta.url))
const result = await build({
  configFile: false,
  root,
  build: {
    write: false,
    target: 'es2022',
    lib: { entry: root + '/src/cleanup.worker.ts', formats: ['es'], fileName: 'cleanup-worker' },
    rolldownOptions: { output: { codeSplitting: false } },
    minify: true,
  },
})
const source = (Array.isArray(result) ? result[0] : result).output.find(
  (file) => file.type === 'chunk' && file.isEntry,
)?.code
if (!source || Buffer.byteLength(source) > 512 * 1024)
  throw new Error('Cleanup worker exceeds its 512 KiB budget')
await mkdir(root + '/assets', { recursive: true })
await writeFile(root + '/assets/cleanup-worker.js', source)
