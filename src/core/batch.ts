import { msg, LocalizedError, validationMessage } from '../i18n'
import {
  newCard,
  noteSchema,
  pruneMedia,
  variants,
  type Card,
  type Library,
  type Note,
  type NoteInput,
} from './model'

export function parseTable(text: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = []
  let row: string[] = [],
    cell = '',
    quoted = false,
    closed = false
  text = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') {
        quoted = false
        closed = true
      } else cell += ch
    } else if (ch === delimiter || ch === '\n') {
      row.push(cell)
      cell = ''
      closed = false
      if (ch === '\n') {
        if (row.some((field) => field.trim())) rows.push(row)
        row = []
      }
    } else if (ch === '"') {
      if (cell || closed) throw new LocalizedError(msg('引号格式不正确：请用双引号包围整个字段。'))
      quoted = true
    } else {
      if (closed) throw new LocalizedError(msg('结束引号后只能接分隔符或换行。'))
      cell += ch
    }
    if (rows.length > 5001) throw new LocalizedError(msg('每次最多导入 5000 条笔记。'))
  }
  if (quoted) throw new LocalizedError(msg('文件存在未闭合的引号。'))
  row.push(cell)
  if (row.some((field) => field.trim())) rows.push(row)
  return rows
}
export function parseNoteImport(text: string, deckId: string, delimiter: ',' | '\t'): NoteInput[] {
  if (text.length > 2 * 1024 * 1024) throw new LocalizedError(msg('导入文本不能超过 2 MB。'))
  const rows = parseTable(text, delimiter)
  const header = rows.shift()?.map((field) => field.trim().toLowerCase()) ?? []
  if (
    !header.includes('front') ||
    !header.includes('back') ||
    new Set(header).size !== header.length ||
    header.some((field) => !['front', 'back', 'type', 'tags', 'format'].includes(field))
  )
    throw new LocalizedError(
      msg('表头须包含 front、back，可选 type、tags、format；请使用示例格式。'),
    )
  if (!rows.length || rows.length > 5000)
    throw new LocalizedError(msg('文件须包含 1–5000 条笔记。'))
  return rows.map((row, index) => {
    if (row.length !== header.length)
      throw new LocalizedError(msg('第 {p0} 行的列数与表头不一致。', { p0: index + 2 }))
    const data = Object.fromEntries(header.map((key, i) => [key, row[i]!.trim()]))
    const note = noteSchema.safeParse({
      ...data,
      type: data.type || 'basic',
      format: data.format || 'plain',
      tags: [
        ...new Set(
          (data.tags || '')
            .split('|')
            .map((tag) => tag.trim())
            .filter(Boolean),
        ),
      ],
      deckId,
      frontMedia: [],
      backMedia: [],
      id: 'preview',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    if (!note.success)
      throw new LocalizedError(
        msg('第 {p0} 行：{p1}', { p0: index + 2, p1: validationMessage(note.error) }),
      )
    return note.data
  })
}
export function noteKey(
  note: Pick<NoteInput, 'type' | 'front' | 'back' | 'deckId' | 'format'>,
): string {
  return JSON.stringify([note.deckId, note.type, note.front, note.back, note.format ?? 'plain'])
}
export function importNotes(
  library: Library,
  inputs: NoteInput[],
  skipDuplicates: boolean,
  now = new Date(),
): Library {
  const existing = new Set(library.notes.map(noteKey))
  const timestamp = now.toISOString()
  const addedNotes: Note[] = []
  const addedCards: Card[] = []
  for (const input of inputs) {
    const key = noteKey(input)
    if (skipDuplicates && existing.has(key)) continue
    const note = noteSchema.parse({
      ...input,
      studyPriority: Object.hasOwn(input, 'studyPriority') ? input.studyPriority : undefined,
      id: crypto.randomUUID(),
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    addedNotes.push(note)
    for (const variant of variants(note)) addedCards.push(newCard(note.id, variant, now))
    existing.add(key)
  }
  if (!addedNotes.length) return library
  return pruneMedia({
    ...library,
    notes: [...library.notes, ...addedNotes],
    cards: [...library.cards, ...addedCards],
  })
}
export interface BatchEdit {
  deckId?: string
  addTags: string[]
  removeTags: string[]
}
export function editNotes(
  library: Library,
  ids: Set<string>,
  edit: BatchEdit,
  now = new Date(),
): Library {
  if (edit.deckId && !library.decks.some((deck) => deck.id === edit.deckId))
    throw new LocalizedError(msg('目标卡组不存在。'))
  return {
    ...library,
    notes: library.notes.map((note) =>
      ids.has(note.id)
        ? noteSchema.parse({
            ...note,
            deckId: edit.deckId || note.deckId,
            tags: [
              ...new Set([
                ...note.tags.filter((tag) => !edit.removeTags.includes(tag)),
                ...edit.addTags,
              ]),
            ],
            updatedAt: now.toISOString(),
          })
        : note,
    ),
  }
}
