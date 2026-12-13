import { beforeAll, describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import { BlobReader, BlobWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { parseAnkiPackage } from './package'
import { convertAnkiHtml } from './html'
import { compareAnkiImport } from './changes'
import { applyAnkiImportPlan } from './import'
import { decompressAnki } from './compression'
import { protobuf } from './protobuf'
import { ankiNoteId, MAX_APKG_BYTES } from './types'
import { fixture, now } from '../test-fixtures'
import { cardViews, librarySchema } from '../model'
import { exportArchive, parseArchive } from '../archive'
import { rekeyBackup } from '../backups'
import { reviewCard } from '../scheduler'
import { renderMarkdown } from '../content'

let SQL: SqlJsStatic
beforeAll(async () => {
  SQL = await initSqlJs()
})
async function file(format: 'legacy' | 'modern') {
  return new File([await readFile(`tests/fixtures/anki/${format}.apkg`)], `${format}.apkg`)
}
async function rewrite(
  blob: Blob,
  update: (name: string, data: Blob) => Promise<Blob | undefined>,
) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false })
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
  try {
    for (const entry of await reader.getEntries()) {
      if (entry.directory) continue
      const data = await update(entry.filename, await entry.getData(new BlobWriter()))
      if (data) await writer.add(entry.filename, new BlobReader(data))
    }
    return await writer.close()
  } finally {
    await reader.close()
  }
}

async function importNewAnkiNotes(
  library: ReturnType<typeof fixture>,
  data: Awaited<ReturnType<typeof parseAnkiPackage>>,
  deckId: string,
  at = now,
  getMedia: (id: string) => Promise<Blob | undefined> = async () => undefined,
) {
  const plan = await compareAnkiImport(library, data, getMedia)
  const ids = plan.changes
    .filter((change) => change.status === 'new')
    .map((change) => change.incoming.id)
  return applyAnkiImportPlan(library, plan, { ids, confirmCardChanges: false }, deckId, at)
}

describe('Anki package import', () => {
  it.each(['legacy', 'modern'] as const)(
    'reads real Anki 26.9.3 %s exports, media, variants and reports',
    async (format) => {
      const data = await parseAnkiPackage(await file(format), SQL)
      expect(data.format).toBe(format)
      expect(data.totalNotes).toBe(7)
      expect(data.reviewCount).toBe(1)
      expect(data.notes).toHaveLength(4)
      expect(data.assets.map((asset) => [asset.meta.name, asset.meta.type])).toEqual([
        ['pixel.png', 'image/png'],
        ['voice.wav', 'audio/wav'],
      ])
      const basic = data.notes.find((note) => note.guid === 'rpt-basic')!
      expect(basic.input.front).toContain('**2 + 2**')
      expect(basic.input.front).toContain('$x^2$')
      expect(basic.input.back).toContain('中文')
      expect(basic.input.back).toContain('````\nreturn 4\n```\n````')
      expect(basic.input.tags).toEqual(['Anki', '中文'])
      expect(
        data.issues
          .filter((issue) => issue.skipped)
          .map((issue) => issue.reason)
          .sort(),
      ).toEqual(['media', 'template', 'variants'])
      expect(data.issues.filter((issue) => !issue.skipped).map((issue) => issue.reason)).toEqual([
        'active-content',
        'external-media',
      ])
      const imported = await importNewAnkiNotes(fixture(), data, 'deck', now)
      librarySchema.parse(imported.library)
      expect(imported.library.notes).toHaveLength(5)
      expect(imported.library.cards).toHaveLength(7)
      expect(imported.library.reviews).toHaveLength(0)
      expect(
        imported.library.cards.every(
          (card) => card.schedule.state === 0 && card.schedule.reps === 0,
        ),
      ).toBe(true)
      const cloze = cardViews(imported.library).filter(
        (card) => card.id !== 'card' && card.type === 'cloze',
      )
      expect(cloze.map((card) => card.variant)).toEqual(['cloze:1', 'cloze:2'])
      expect(cloze[0]!.cloze?.answers).toEqual(['capital'])
      expect(cloze[1]!.cloze?.answers).toEqual(['Paris'])
    },
  )

  it('keeps existing content and progress on reimport, including after full backup restore', async () => {
    const data = await parseAnkiPackage(await file('modern'), SQL)
    let { library, assets } = await importNewAnkiNotes(fixture(), data, 'deck', now)
    library = reviewCard(
      library,
      library.cards.find((card) => card.noteId === ankiNoteId('rpt-basic'))!.id,
      3,
      now,
    )
    const blobs = new Map(assets.map((asset) => [asset.meta.id, asset.blob]))
    const restored = rekeyBackup(
      await parseArchive((await exportArchive(library, async (id) => blobs.get(id)))!),
    )
    const restoredBlobs = new Map(restored.assets.map((asset) => [asset.meta.id, asset.blob]))
    const next = await importNewAnkiNotes(
      restored.library,
      await parseAnkiPackage(await file('legacy'), SQL),
      'deck',
      now,
      async (id) => restoredBlobs.get(id),
    )
    expect(next.library).toEqual(restored.library)
    expect(next.assets).toEqual([])
    expect(next.library.reviews).toHaveLength(1)
  })

  it('reads a v1 collection.anki2 envelope without package metadata', async () => {
    const original = await file('legacy')
    const reader = new ZipReader(new BlobReader(original), { useWebWorkers: false })
    const entries = await reader.getEntries()
    const entry = entries.find((entry) => entry.filename === 'collection.anki21')!
    if (entry.directory) throw new Error('Expected an Anki database file')
    const database = await entry.getData(new BlobWriter())
    await reader.close()
    const old = await rewrite(original, async (name, blob) =>
      name === 'collection.anki2'
        ? database
        : ['meta', 'collection.anki21'].includes(name)
          ? undefined
          : blob,
    )
    expect((await parseAnkiPackage(old, SQL)).notes).toHaveLength(4)
  })

  it('does not retain orphan attachments when a note fails conversion', async () => {
    const broken = await rewrite(await file('legacy'), async (name, blob) =>
      name === '1' ? undefined : blob,
    )
    const data = await parseAnkiPackage(broken, SQL)
    expect(data.notes.find((note) => note.guid === 'rpt-basic')).toBeUndefined()
    const used = new Set(
      data.notes.flatMap((note) => [...note.input.frontMedia, ...note.input.backMedia]),
    )
    expect(data.assets.every((asset) => used.has(asset.meta.id))).toBe(true)
  })

  it('rejects invalid zip, future package metadata, oversized files and dangerous media paths', async () => {
    await expect(parseAnkiPackage(new Blob(['broken']), SQL)).rejects.toThrow('Anki 文件损坏')
    const future = await rewrite(await file('modern'), async (name, blob) =>
      name === 'meta' ? new Blob([new Uint8Array([8, 99])]) : blob,
    )
    await expect(parseAnkiPackage(future, SQL)).rejects.toThrow('Anki 文件损坏')
    const missingMeta = await rewrite(await file('modern'), async (name, blob) =>
      name === 'meta' ? undefined : blob,
    )
    await expect(parseAnkiPackage(missingMeta, SQL)).rejects.toThrow('Anki 文件损坏')
    const paths = await rewrite(await file('legacy'), async (name, blob) =>
      name === 'media' ? new Blob(['{"0":"../pixel.png"}']) : blob,
    )
    await expect(parseAnkiPackage(paths, SQL)).rejects.toThrow('Anki 文件损坏')
    await expect(parseAnkiPackage({ size: MAX_APKG_BYTES + 1 } as Blob, SQL)).rejects.toThrow(
      '256 MB',
    )
    const sample = await parseAnkiPackage(await file('modern'), SQL)
    const missingDeckLibrary = fixture()
    const missingDeckPlan = await compareAnkiImport(
      missingDeckLibrary,
      sample,
      async () => undefined,
    )
    expect(() =>
      applyAnkiImportPlan(
        missingDeckLibrary,
        missingDeckPlan,
        { ids: [missingDeckPlan.changes[0]!.incoming.id], confirmCardChanges: false },
        'missing',
      ),
    ).toThrow('目标卡组不存在')
  })
})

describe('inert HTML conversion', () => {
  it('does not execute or retain scripts, event handlers, unsafe links or remote media', () => {
    const data = convertAnkiHtml(
      '<img src="https://example.org/a.png" onerror="alert(1)"><script>bad()</script><iframe src="https://example.org"></iframe><b>Safe &amp; sound</b><a href="javascript:bad()">answer</a>',
    )
    const html = renderMarkdown(data.text)
    expect(data.active).toBe(true)
    expect(data.external).toBe(true)
    expect(data.media).toEqual([])
    expect(html).toContain('<strong>Safe &amp; sound</strong>')
    expect(html).not.toMatch(/bad\(|<script|<iframe|<img|onerror|javascript:/)
  })
  it('preserves cloze markers, literal Markdown, formulas, Unicode and encoded attachment names', () => {
    const field = convertAnkiHtml(
      '**literal** &lt;b&gt; {{c1::中文::hint}}<br>\\(x^2\\)<br>\\[a+b\\]<img src="a%20b.png">[sound:你好.wav]',
    )
    expect(field.text).toContain('\\*\\*literal\\*\\*')
    expect(field.text).toContain('{{c1::中文::hint}}')
    expect(field.text).toContain('$x^2$')
    expect(field.text).toContain('$$a+b$$')
    expect(field.media).toEqual([
      { name: 'a b.png', kind: 'image' },
      { name: '你好.wav', kind: 'audio' },
    ])
    expect(() => convertAnkiHtml('<img src="../outside.png">')).toThrow()
    const trimmed = convertAnkiHtml('\\( x^2 \\)')
    expect(trimmed.text).toBe('$x^2$')
    expect(renderMarkdown(trimmed.text)).toContain('class="katex"')
    const multiline = convertAnkiHtml('\\(a +\nb\\)')
    expect(multiline.text).toBe('\\(a +\nb\\)')
    expect(renderMarkdown(multiline.text)).toContain('class="katex"')
    const withDollar = convertAnkiHtml('\\(\\text{cost is $5x$}\\)')
    expect(withDollar.text).toBe('\\(\\text{cost is $5x$}\\)')
    expect(renderMarkdown(withDollar.text)).toContain('class="katex"')
    expect(renderMarkdown(withDollar.text)).not.toContain('katex-error')
    const withDoubleDollar = convertAnkiHtml('\\[\\text{$$}\\]')
    expect(withDoubleDollar.text).toContain('\\[\\text{$$}\\]')
    expect(renderMarkdown(withDoubleDollar.text)).toContain('class="katex-display"')
  })
  it('bounds malformed protobuf fields and zstd window allocations before decoding', () => {
    expect(() => protobuf(new Uint8Array([10, 100]))).toThrow()
    expect(() => protobuf(new Uint8Array([0]))).toThrow()
    expect(() => decompressAnki(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0, 0xf8]), 1024)).toThrow()
    expect(() =>
      decompressAnki(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x20, 0, 1, 0, 0, 0]), 1024),
    ).toThrow()
    // Single-segment zstd frame > 32 MiB (33 MiB of RLE 'A') is allowed up to limit (128 MiB).
    const blocks = 264 // 264 * 131072 = 33 MiB
    const declared = blocks * 131072
    const frame = new Uint8Array(9 + blocks * 4)
    frame.set([0x28, 0xb5, 0x2f, 0xfd, 0xa0], 0)
    new DataView(frame.buffer).setUint32(5, declared, true)
    for (let index = 0; index < blocks; index++) {
      const last = index === blocks - 1 ? 1 : 0
      const header = (131072 << 3) | (1 << 1) | last
      const offset = 9 + index * 4
      frame[offset] = header & 0xff
      frame[offset + 1] = (header >> 8) & 0xff
      frame[offset + 2] = (header >> 16) & 0xff
      frame[offset + 3] = 0x41
    }
    expect(() => decompressAnki(frame, 32 * 1024 * 1024)).toThrow('import limits')
    const expanded = decompressAnki(frame, 128 * 1024 * 1024)
    expect(expanded.byteLength).toBe(declared)
    expect(expanded[0]).toBe(0x41)
    expect(expanded[declared - 1]).toBe(0x41)
  })
  it('keeps blank lines in code and reports Anki compiled LaTeX instead of importing broken markup', () => {
    expect(convertAnkiHtml('<pre>line 1\n\n\nline 4</pre>').text).toBe(
      '```\nline 1\n\n\nline 4\n```',
    )
    expect(() => convertAnkiHtml('[latex]x[/latex]')).toThrow('compiled LaTeX')
  })
})
