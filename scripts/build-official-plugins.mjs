import { buildPlugin } from '../packages/plugin-api/build.mjs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ids = [
  'review-history',
  'leetcode',
  'typed-answer',
  'review-heatmap',
  'format-cleanup',
  'pdf-reader',
  'document-reader',
  'visual-occlusion',
  'obsidian',
  'readwise',
  'fsrs-optimizer',
  'study-statistics',
  'assistant',
  'web-lookup',
]

const check = process.argv.includes('--check')
if (check) {
  const scratch = await mkdtemp(join(tmpdir(), 'repeaty-plugins-check-'))
  const drifted = []
  try {
    for (const id of ids) {
      const bundle = await buildPlugin('plugins/' + id, { outdir: join(scratch, id) })
      const expected = JSON.stringify(bundle) + '\n'
      let actual
      try {
        actual = await readFile('plugins/packages/' + id + '.repeaty-plugin', 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (actual !== expected) drifted.push(id)
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  if (drifted.length)
    throw new Error(
      `Official plugin packages drifted (${drifted.join(', ')}). Run npm run plugins:build and commit plugins/packages/.`,
    )
  console.log(`All ${ids.length} official plugin packages are up to date.`)
} else {
  await mkdir('plugins/packages', { recursive: true })
  for (const id of ids) {
    const bundle = await buildPlugin('plugins/' + id)
    await writeFile('plugins/packages/' + id + '.repeaty-plugin', JSON.stringify(bundle) + '\n')
  }
}
