import type { Plugin } from 'vite'

const FORBIDDEN_REPO_PREFIXES = ['src/desktop/', 'plugins/', 'docs/examples/']
const FORBIDDEN_REPO_MODULES = [
  'src/plugins/platform-desktop',
  'src/collection-platform-desktop',
  'src/platform/desktop',
]
// Pure domain lifecycle module historically located under src/desktop/ (no Tauri or desktop APIs).
// Remove once relocated to src/core/retirement.ts.
const ALLOWED_SHARED_DOMAIN_MODULES = new Set(['src/desktop/retirement.ts'])

function normalizePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^([A-Z]):\//, (_, drive: string) => `${drive.toLowerCase()}:/`)
}

function stripModuleQuery(id: string): string {
  return normalizePath(id.replace(/^\0/, '').split(/[?#]/)[0] ?? '')
}

export function isForbiddenStaticModule(id: string, root: string): boolean {
  const clean = stripModuleQuery(id)
  if (!clean) return false
  if (/(^|\/)@tauri-apps(\/|$)/.test(clean)) return true
  const rootPrefix = normalizePath(root).replace(/\/?$/, '/')
  let relative: string | null = null
  if (clean.startsWith(rootPrefix)) relative = clean.slice(rootPrefix.length)
  else if (!clean.startsWith('/') && !/^[a-z]:\//.test(clean)) relative = clean
  if (relative === null) return false
  if (ALLOWED_SHARED_DOMAIN_MODULES.has(relative)) return false
  if (FORBIDDEN_REPO_PREFIXES.some((prefix) => relative.startsWith(prefix))) return true
  return FORBIDDEN_REPO_MODULES.some(
    (prefix) =>
      relative === prefix || relative.startsWith(`${prefix}.`) || relative.startsWith(`${prefix}/`),
  )
}

export interface BundleChunkLike {
  type: string
  fileName?: string
  moduleIds?: readonly string[]
  modules?: Record<string, unknown>
}

export function findForbiddenStaticModules(
  bundle: Record<string, BundleChunkLike>,
  root: string,
): { chunk: string; moduleId: string }[] {
  const violations: { chunk: string; moduleId: string }[] = []
  for (const [fileName, output] of Object.entries(bundle)) {
    if (output.type !== 'chunk') continue
    const ids = new Set<string>([...(output.moduleIds ?? []), ...Object.keys(output.modules ?? {})])
    for (const moduleId of ids) {
      if (isForbiddenStaticModule(moduleId, root))
        violations.push({ chunk: output.fileName ?? fileName, moduleId })
    }
  }
  return violations
}

/** Fails static builds immediately if any bundled chunk includes desktop or plugin source modules. */
export function staticIsolationGuard(): Plugin {
  let root = process.cwd()
  return {
    name: 'repeaty-static-isolation-guard',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      root = config.root
    },
    generateBundle(_options, bundle) {
      const violations = findForbiddenStaticModules(bundle, root)
      if (!violations.length) return
      const details = violations
        .map(({ chunk, moduleId }) => `  - ${moduleId} (in ${chunk})`)
        .join('\n')
      this.error(`Desktop or plugin source leaked into the static build:\n${details}`)
    },
  }
}
