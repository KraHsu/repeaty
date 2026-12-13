// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { textOffsetRange } from './selection'

const engineMocks = vi.hoisted(() => ({
  openPdf: vi.fn(),
  projectPdf: vi.fn(),
}))

vi.mock('./engine', () => ({
  abortable: async <T>(promise: Promise<T>, signal: AbortSignal) => {
    signal.throwIfAborted()
    const value = await promise
    signal.throwIfAborted()
    return value
  },
  checkCancelled: (signal: AbortSignal) => signal.throwIfAborted(),
  openPdf: engineMocks.openPdf,
  projectPdf: engineMocks.projectPdf,
}))

vi.mock('pdfjs-dist', () => ({
  AnnotationMode: { DISABLE: 0 },
  TextLayer: class {
    static cleanup = vi.fn()
    textDivs: HTMLElement[] = []
    async render() {}
    update() {}
    cancel() {}
  },
}))

import PdfReader from './PdfReader.vue'

const disposers: (() => void)[] = []
afterEach(() => {
  disposers.splice(0).forEach((fn) => fn())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('PDF selection range and reader ResizeObserver lifecycle', () => {
  it('walks nested spans and split text nodes safely without throwing IndexSizeError', () => {
    const nested = document.createElement('span')
    nested.innerHTML = '<span>abc</span><span>def</span>'
    const nestedRange = textOffsetRange(nested, 1, 5)
    expect(nestedRange?.toString()).toBe('bcde')

    const split = document.createElement('span')
    split.append(document.createTextNode('ab'), document.createTextNode('cd'))
    expect(textOffsetRange(split, 2, 4)?.toString()).toBe('cd')
    // Out-of-bounds end clamps cleanly instead of throwing IndexSizeError.
    expect(textOffsetRange(split, 1, 99)?.toString()).toBe('bcd')
    // Entirely out-of-bounds offsets return undefined.
    expect(textOffsetRange(split, 20, 30)).toBeUndefined()

    const empty = document.createElement('span')
    empty.innerHTML = '<span></span>'
    expect(textOffsetRange(empty, 0, 4)).toBeUndefined()
  })

  it('does not attach a ResizeObserver if unmounted while awaiting nextTick', async () => {
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe
        disconnect = disconnect
      },
    )

    let releaseProject!: (pages: unknown[]) => void
    engineMocks.openPdf.mockResolvedValue({
      document: {
        numPages: 1,
        getPage: vi.fn(async () => ({
          rotate: 0,
          view: [0, 0, 600, 800],
          getViewport: () => ({ width: 600, height: 800, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
          getTextContent: async () => ({ items: [] }),
          cleanup: () => {},
        })),
      },
    })
    engineMocks.projectPdf.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseProject = resolve
        }),
    )

    const container = document.createElement('div')
    document.body.append(container)
    const app = createApp({
      render: () =>
        h(PdfReader, {
          workspaceScope: 'scope-1',
          material: {
            id: 'pdf-1',
            title: 'Test PDF',
            versionId: 'v1',
            format: 'plain',
            locked: false,
            document: {
              schemaVersion: 1,
              providerId: 'pdf-reader',
              format: 'pdf',
              originalMediaId: 'orig-1',
              data: { pageStart: 0, pageEnd: 0 },
            },
          },
          text: 'Hello',
          original: new Blob(['%PDF-1.4']),
          readOnly: true,
          onSelect: vi.fn(),
        }),
    })
    app.mount(container)
    disposers.push(() => {
      app.unmount()
      container.remove()
    })

    await vi.waitFor(() => expect(releaseProject).toBeTypeOf('function'))
    releaseProject([
      {
        page: 0,
        text: 'Hello',
        runs: [{ text: 'Hello', start: 0, end: 5 }],
      },
    ])
    // Let projectPdf resolve and set projection/document right up to `await nextTick()`, then unmount!
    await Promise.resolve()
    await Promise.resolve()
    app.unmount()
    await nextTick()
    await nextTick()

    expect(observe).not.toHaveBeenCalled()
  })
})
