import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { describe, expect, it } from 'vitest'

function collectVueFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectVueFiles(full))
    else if (entry.name.endsWith('.vue')) results.push(full)
  }
  return results.sort()
}

describe('Vue <style scoped> selector integrity', () => {
  it('never uses :global(...) with trailing descendant selectors that Vue SFC truncates', () => {
    const srcRoot = resolve(import.meta.dirname, '..')
    const offenders: string[] = []
    for (const file of collectVueFiles(srcRoot)) {
      const source = readFileSync(file, 'utf8')
      const { descriptor } = parse(source, { filename: file })
      for (const [index, style] of descriptor.styles.entries()) {
        if (!style.scoped) continue
        // Compile through Vue's real scoped CSS pipeline and also guard against
        // `:global(...) <descendant>` patterns that @vue/compiler-sfc truncates
        // when the `:global(...)` argument contains nested pseudo-classes like `:not(...)`.
        const compiled = compileStyle({
          source: style.content,
          filename: file,
          id: `data-v-test-${index}`,
          scoped: true,
        })
        expect(compiled.errors, `${relative(srcRoot, file)} style[${index}]`).toEqual([])
        const matches = style.content.matchAll(/:global\([^)]*(?:\([^)]*\)[^)]*)*\)\s+[^{,;]+/g)
        for (const match of matches) {
          offenders.push(`${relative(srcRoot, file)}: ${match[0].trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
