import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import nuxtUI from '@nuxt/ui/vite'
import { ui } from './ui.ts'
import { offlinePlugin } from '../build/offline.ts'
import { externalPlugins } from '../build/external-plugins.ts'
import { staticIsolationGuard } from '../build/static-isolation.ts'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ mode }) => {
  const desktop = mode === 'desktop'
  const edition = desktop ? 'desktop' : 'static'
  return {
    root: fileURLToPath(new URL('..', import.meta.url)),
    base: desktop ? '/' : process.env.VITE_BASE_PATH || '/',
    optimizeDeps: { entries: ['index.html'] },
    define: { __REPEATY_EDITION__: JSON.stringify(edition) },
    server: {
      headers: { 'Cache-Control': 'no-store' },
      watch: { ignored: ['**/target/**'] },
    },
    resolve: {
      alias: {
        '@repeaty-collection-platform': fileURLToPath(
          new URL(
            `../src/collection-platform-${desktop ? 'desktop' : 'browser'}.ts`,
            import.meta.url,
          ),
        ),
        '@repeaty-plugin-host': fileURLToPath(
          new URL(`../src/plugins/platform-${desktop ? 'desktop' : 'browser'}.ts`, import.meta.url),
        ),
        '@repeaty-platform': fileURLToPath(
          new URL(`../src/platform/${edition}.ts`, import.meta.url),
        ),
      },
    },
    build: {
      outDir: desktop ? 'dist-desktop' : 'dist',
      target: 'esnext',
      manifest: true,
    },
    worker: {
      format: 'es',
      plugins: () => (desktop ? [] : [staticIsolationGuard()]),
    },
    plugins: [
      vue(),
      nuxtUI({
        ui,
        router: false,
        colorMode: false,
        autoImport: false,
        components: false,
        icon: { clientBundle: { scan: { globInclude: ['src/**/*.{vue,ts}'] } } },
      }),
      externalPlugins(desktop),
      ...(desktop ? [] : [staticIsolationGuard(), offlinePlugin()]),
    ],
    test: {
      include: ['src/**/*.test.ts', 'build/**/*.test.ts'],
      environment: 'node',
      setupFiles: ['tests/setup-ui.ts', 'tests/setup-external-plugins.ts'],
    },
  }
})
