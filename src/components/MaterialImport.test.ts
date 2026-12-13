// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type VNode } from 'vue'
import type { MaterialHostApi, MaterialImportPlan } from '@repeaty/plugin-api'
import MaterialImport from './MaterialImport.vue'
import type { SourceInput } from '../core/source-data'

const pluginState = vi.hoisted(() => ({
  installations: [] as Array<{
    plugin: { id: string }
    importers?: Array<{ id: string; title: string; extensions: readonly string[] }>
  }>,
  apis: new Map<string, MaterialHostApi>(),
}))

vi.mock('../plugins/manager', () => ({
  usePluginManager: () => ({
    pluginRuntime: {
      get installations() {
        return pluginState.installations
      },
    },
    materialApiFor: (pluginId: string) => pluginState.apis.get(pluginId),
  }),
}))

vi.mock('./AppModal.vue', () => ({
  default: {
    props: ['title', 'busy', 'error', 'wide'],
    emits: ['close'],
    setup(
      props: { title: string; error?: string },
      { slots }: { slots: { default?: () => VNode[] } },
    ) {
      return () =>
        h('section', { role: 'dialog', 'aria-label': props.title }, [
          h('h2', props.title),
          props.error ? h('p', { 'data-testid': 'modal-error', role: 'alert' }, props.error) : null,
          slots.default?.(),
        ])
    },
  },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  pluginState.installations = []
  pluginState.apis.clear()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function selectFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function mountImport(options: {
  open?: boolean
  scope?: string
  busy?: boolean
  importForm?: SourceInput
  onClose?: () => void
  onFileSelected?: (file: File | undefined) => void
  onUpdateField?: (field: keyof SourceInput, value: string) => void
  onSubmit?: () => void
  onImported?: (ids: readonly string[]) => void
}) {
  const open = ref(options.open ?? true)
  const scope = ref(options.scope ?? 'local:test')
  const busy = ref(options.busy ?? false)
  const form = reactive<SourceInput>(
    options.importForm ?? { title: '', url: '', format: 'markdown', content: '' },
  )
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(MaterialImport, {
        open: open.value,
        scope: scope.value,
        busy: busy.value,
        importForm: form,
        onClose: () => {
          open.value = false
          options.onClose?.()
        },
        onFileSelected: options.onFileSelected,
        'onUpdate:importField': (field: keyof SourceInput, value: string) => {
          if (field === 'format') form.format = value === 'plain' ? 'plain' : 'markdown'
          else form[field] = value
          options.onUpdateField?.(field, value)
        },
        onSubmit: options.onSubmit,
        onImported: options.onImported,
      }),
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return { host, open, scope, busy, form }
}

describe('MaterialImport unified modal', () => {
  it('renders no standalone plugin import trigger button and shows built-in fields without format dropdown when no plugin importers exist', async () => {
    const onFileSelected = vi.fn()
    const onSubmit = vi.fn()
    const { host, open, form } = mountImport({ open: false, onFileSelected, onSubmit })
    await settle()

    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(host.textContent).not.toContain('插件导入')

    open.value = true
    await settle()

    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('导入材料')
    expect(host.querySelector('#material-importer')).toBeNull()
    expect(host.querySelector('#source-title')).not.toBeNull()
    expect(host.querySelector('#source-content')).not.toBeNull()

    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="material-import-files"]')!
    const mdFile = new File(['# Hello'], 'notes.md', { type: 'text/markdown' })
    selectFiles(fileInput, [mdFile])
    await settle()
    expect(onFileSelected).toHaveBeenCalledExactlyOnceWith(mdFile)

    form.title = 'Notes'
    form.content = '# Hello'
    await settle()
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('auto-detects plugin file types from built-in mode, previews candidates, and commits import in the same modal', async () => {
    const plan: MaterialImportPlan = {
      id: 'plan-pdf-1',
      revision: 3,
      candidates: [{ key: 'c1', title: 'Paper.pdf', duplicate: false }],
    }
    const prepareImport = vi.fn(async () => plan)
    const commitImport = vi.fn(async () => ({ sourceIds: ['src-pdf-1'], revision: 4 }))
    const discardImport = vi.fn()
    pluginState.installations = [
      {
        plugin: { id: 'pdf-plugin' },
        importers: [{ id: 'pdf', title: 'PDF 文档', extensions: ['.pdf'] }],
      },
      {
        plugin: { id: 'html-plugin' },
        importers: [{ id: 'html', title: 'HTML 网页', extensions: ['.html', '.htm'] }],
      },
    ]
    pluginState.apis.set('pdf-plugin', {
      prepareImport,
      commitImport,
      discardImport,
    } as unknown as MaterialHostApi)

    const onImported = vi.fn()
    const onClose = vi.fn()
    const onFileSelected = vi.fn()
    const { host } = mountImport({ open: true, onImported, onClose, onFileSelected })
    await settle()

    // Format selector is shown with built-in + plugin formats.
    const formatSelect = host.querySelector<HTMLElement>('#material-importer')
    expect(formatSelect).not.toBeNull()
    expect(formatSelect!.textContent).toContain('文本 / Markdown（内置）')

    // Picking a .pdf file auto-switches to the PDF plugin importer and parses it.
    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="material-import-files"]')!
    const pdfFile = new File(['%PDF-1.7'], 'paper.pdf', { type: 'application/pdf' })
    selectFiles(fileInput, [pdfFile])
    await settle()

    expect(prepareImport).toHaveBeenCalledOnce()
    expect(host.textContent).toContain('已自动识别为「PDF 文档」。')
    expect(host.textContent).toContain('Paper.pdf')
    expect(host.querySelector('[aria-label="导入预览"]')).not.toBeNull()

    // Confirming commits the plan, discards it, emits imported, and closes the modal.
    const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === '确认导入',
    )!
    expect(confirmBtn).toBeDefined()
    expect(confirmBtn.disabled).toBe(false)
    confirmBtn.click()
    await settle()

    expect(commitImport).toHaveBeenCalledOnce()
    expect(discardImport).toHaveBeenCalledWith('plan-pdf-1')
    expect(onImported).toHaveBeenCalledExactlyOnceWith(['src-pdf-1'])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('auto-switches back to built-in mode when selecting a markdown file while on a plugin importer and discards the old plan', async () => {
    const plan: MaterialImportPlan = {
      id: 'plan-html-1',
      revision: 1,
      candidates: [{ key: 'h1', title: 'Article', duplicate: false }],
    }
    const discardImport = vi.fn()
    pluginState.installations = [
      {
        plugin: { id: 'html-plugin' },
        importers: [{ id: 'html', title: 'HTML 网页', extensions: ['.html', '.htm'] }],
      },
    ]
    pluginState.apis.set('html-plugin', {
      prepareImport: vi.fn(async () => plan),
      commitImport: vi.fn(async () => ({ sourceIds: ['src-h1'], revision: 2 })),
      discardImport,
    } as unknown as MaterialHostApi)

    const onFileSelected = vi.fn()
    const { host } = mountImport({ open: true, onFileSelected })
    await settle()

    // Select an .html file -> switches to HTML importer and shows related-files folder input.
    const initialInput = host.querySelector<HTMLInputElement>(
      '[data-testid="material-import-files"]',
    )!
    selectFiles(initialInput, [new File(['<h1>Hi</h1>'], 'page.html', { type: 'text/html' })])
    await settle()
    expect(host.querySelector('[data-testid="material-related-files"]')).not.toBeNull()
    expect(host.textContent).toContain('Article')

    // Now select a .md file -> discards HTML plan and switches cleanly back to built-in form.
    const pluginInput = host.querySelector<HTMLInputElement>(
      '[data-testid="material-import-files"]',
    )!
    const mdFile = new File(['hello'], 'readme.md', { type: 'text/markdown' })
    selectFiles(pluginInput, [mdFile])
    await settle()

    expect(discardImport).toHaveBeenCalledWith('plan-html-1')
    expect(onFileSelected).toHaveBeenCalledExactlyOnceWith(mdFile)
    expect(host.querySelector('#source-content')).not.toBeNull()
  })

  it('shows a clear error on unsupported extensions and discards pending plan on scope change', async () => {
    const plan: MaterialImportPlan = {
      id: 'plan-pdf-2',
      revision: 1,
      candidates: [{ key: 'c2', title: 'Doc', duplicate: false }],
    }
    const discardImport = vi.fn()
    pluginState.installations = [
      {
        plugin: { id: 'pdf-plugin' },
        importers: [{ id: 'pdf', title: 'PDF 文档', extensions: ['.pdf'] }],
      },
    ]
    pluginState.apis.set('pdf-plugin', {
      prepareImport: vi.fn(async () => plan),
      commitImport: vi.fn(),
      discardImport,
    } as unknown as MaterialHostApi)

    const onClose = vi.fn()
    const { host, scope } = mountImport({ open: true, onClose })
    await settle()

    const input = host.querySelector<HTMLInputElement>('[data-testid="material-import-files"]')!
    selectFiles(input, [new File(['data'], 'archive.xyz')])
    await settle()
    expect(host.querySelector('[data-testid="modal-error"]')?.textContent).toContain(
      '暂不支持该文件格式',
    )

    selectFiles(input, [new File(['%PDF'], 'valid.pdf')])
    await settle()
    expect(host.textContent).toContain('Doc')

    scope.value = 'local:other'
    await settle()
    expect(discardImport).toHaveBeenCalledWith('plan-pdf-2')
    expect(onClose).toHaveBeenCalledOnce()
  })
})
