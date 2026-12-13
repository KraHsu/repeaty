import { describe, expect, it } from 'vitest'
import {
  cardViews,
  clozes,
  librarySchema,
  migrateLibrary,
  pruneMedia,
  removeNotes,
  saveNote,
  type Library,
} from './model'
import { editNotes, importNotes, parseNoteImport, parseTable } from './batch'
import { fixture, input, legacyFixture, now } from './test-fixtures'
import { reviewCard } from './scheduler'

describe('note generation and migration', () => {
  it('creates one card per cloze number and hides repeated occurrences together', () => {
    const library = fixture({
      type: 'cloze',
      front: '{{c1::Paris::city}} is in {{c2::France}}. {{c1::Paris}}.',
      back: 'Extra',
    })
    const views = cardViews(library)
    expect(views).toHaveLength(2)
    expect(views[0]!.front).toBe('[city] is in France. […].')
    expect(views[1]!.front).toBe('Paris is in […]. Paris.')
    expect(views[0]!.back).toBe('Paris is in France. Paris.\n\nExtra')
  })
  it.each([
    'no blanks',
    '{{c0::bad}}',
    '{{c1::}}',
    '{{c1::good}} {{c2::broken',
    '{{c1::outer {{c2::inner}}}}',
  ])('rejects malformed cloze %s', (text) => {
    expect(() => clozes(text)).toThrow()
  })
  it('preserves IDs and schedules when note contents change, and confirms removed variants', () => {
    let library = fixture({ type: 'reversed' })
    const note = library.notes[0]!
    library = reviewCard(library, library.cards[0]!.id, 4, now)
    const original = structuredClone(library.cards)
    library = saveNote(library, { ...note, front: 'Updated question' }, note.id)
    expect(library.cards).toEqual(original)
    expect(cardViews(library)[1]!.back).toBe('Updated question')
    expect(() => saveNote(library, { ...note, type: 'basic' }, note.id)).toThrow('确认移除')
    const reduced = saveNote(library, { ...note, type: 'basic' }, note.id, true)
    expect(reduced.cards).toEqual([original[0]])
    expect(reduced.reviews).toHaveLength(1)
    expect(removeNotes(reduced, new Set([note.id])).reviews).toHaveLength(0)
  })
  it('keeps other cards in place when an early note is edited', () => {
    let library: Library = { ...fixture(), notes: [], cards: [] }
    const field = (front: string) => ({
      deckId: 'deck',
      type: 'basic' as const,
      format: 'plain' as const,
      front,
      back: 'answer',
      tags: [],
      frontMedia: [],
      backMedia: [],
    })
    for (let index = 0; index < 4; index++) library = saveNote(library, field(`Q${index}`))
    const before = library.cards.map((card) => [card.id, card.noteId])
    const prevReviews = library.reviews
    const prevPractices = library.practices
    const prevAttempts = library.attempts
    const prevMedia = library.media
    library = saveNote(library, field('Q0 edited'), library.notes[0]!.id)
    expect(library.cards.map((card) => [card.id, card.noteId])).toEqual(before)
    expect(library.reviews).toBe(prevReviews)
    expect(library.practices).toBe(prevPractices)
    expect(library.attempts).toBe(prevAttempts)
    expect(library.media).toBe(prevMedia)
    expect(pruneMedia(library)).toBe(library)
  })
  it('parses escaped LaTeX braces and consecutive backslashes inside cloze deletions', () => {
    expect(clozes('Set {{c1::\\{a\\}}} here')).toEqual([
      { raw: '{{c1::\\{a\\}}}', number: 1, answer: '\\{a\\}', hint: '' },
    ])
    expect(clozes('{{c1::\\{a\\}::set}}')).toEqual([
      { raw: '{{c1::\\{a\\}::set}}', number: 1, answer: '\\{a\\}', hint: 'set' },
    ])
    expect(clozes('{{c1::C:\\}}')[0]!.answer).toBe('C:\\')
    expect(clozes('{{c1::C:\\\\}}')[0]!.answer).toBe('C:\\\\')
    expect(clozes('{{c1::\\text{a\\\\}}}')[0]!.answer).toBe('\\text{a\\\\}')
    expect(clozes('{{c1::\\text{a\\}}}}')[0]!.answer).toBe('\\text{a\\}}')
  })
  it('migrates old content without changing card identity or schedule', () => {
    const legacy = legacyFixture()
    const migrated = migrateLibrary(legacy)
    expect(migrated.version).toBe(19)
    expect(migrated.notes[0]).toMatchObject({
      front: 'Legacy question',
      type: 'basic',
      tags: ['old'],
    })
    expect(migrated.cards[0]!.id).toBe('old-card')
    expect(migrated.cards[0]!.schedule).toEqual(legacy.cards[0]!.schedule)
    expect(migrateLibrary(migrated)).toEqual(migrated)
  })
  it('rejects orphan or duplicated generated cards', () => {
    const library = fixture()
    expect(librarySchema.safeParse({ ...library, cards: [] }).success).toBe(false)
    expect(
      librarySchema.safeParse({ ...library, cards: [...library.cards, library.cards[0]] }).success,
    ).toBe(false)
    expect(librarySchema.safeParse({ ...library, decks: [] }).success).toBe(false)
  })
  it('allows media-only front or back on basic and reversed notes while rejecting empty faces without media', () => {
    const base = fixture()
    const mediaMeta = {
      id: 'img-1',
      name: 'answer.png',
      type: 'image/png' as const,
      size: 64,
      createdAt: now.toISOString(),
    }
    const withMedia: Library = { ...base, media: [mediaMeta] }
    const backImageOnly = saveNote(withMedia, {
      ...input,
      front: 'What is shown?',
      back: '',
      backMedia: [mediaMeta.id],
    })
    expect(librarySchema.safeParse(backImageOnly).success).toBe(true)
    const frontImageOnly = saveNote(withMedia, {
      ...input,
      type: 'reversed',
      front: '',
      back: 'Label',
      frontMedia: [mediaMeta.id],
    })
    expect(librarySchema.safeParse(frontImageOnly).success).toBe(true)
    expect(() => saveNote(withMedia, { ...input, front: 'Q', back: '   ', backMedia: [] })).toThrow(
      '答案不能为空',
    )
    expect(() =>
      saveNote(withMedia, { ...input, front: '   ', back: 'A', frontMedia: [] }),
    ).toThrow('问题不能为空')
    expect(() =>
      saveNote(withMedia, {
        ...input,
        type: 'cloze',
        front: '',
        back: '',
        frontMedia: [mediaMeta.id],
      }),
    ).toThrow('问题不能为空')
  })
})

describe('bulk import and edit', () => {
  it('parses BOM, escaped quotes, commas and multiline CSV fields', () => {
    const parsed = parseNoteImport(
      '\uFEFFtype,front,back,tags\r\nbasic,"Question, one","Line 1\nLine ""2""",a|b\r\n',
      'deck',
      ',',
    )
    expect(parsed[0]).toMatchObject({
      front: 'Question, one',
      back: 'Line 1\nLine "2"',
      tags: ['a', 'b'],
    })
    expect(parseNoteImport('front\tback\nHello\t你好', 'deck', '\t')[0]!.type).toBe('basic')
  })
  it.each([
    'front,back\n"unterminated,answer',
    'front,back\none,two,three',
    'front,back\n"one"invalid,two',
    'front,unknown\na,b',
  ])('rejects malformed imports atomically: %s', (text) => {
    expect(() => parseNoteImport(text, 'deck', ',')).toThrow()
  })
  it('supports reverse/cloze imports and skips duplicates within a file or existing deck', () => {
    const library = fixture()
    const imports = parseNoteImport(
      'type,front,back\nreversed,hello,你好\ncloze,{{c1::answer}},extra\nreversed,hello,你好',
      'deck',
      ',',
    )
    const result = importNotes(library, imports, true, now)
    expect(result.notes).toHaveLength(3)
    expect(result.cards).toHaveLength(4)
    expect(result.reviews).toBe(library.reviews)
    expect(result.practices).toBe(library.practices)
    expect(result.attempts).toBe(library.attempts)
    expect(result.media).toBe(library.media)
    expect(importNotes(result, imports, true, now)).toBe(result)
  })
  it('moves and tags all siblings while keeping progress untouched', () => {
    const library = fixture({ type: 'reversed' })
    library.decks.push({ ...library.decks[0]!, id: 'other' })
    const edited = editNotes(
      library,
      new Set([library.notes[0]!.id]),
      { deckId: 'other', addTags: ['new', 'new'], removeTags: ['test'] },
      now,
    )
    expect(edited.notes[0]).toMatchObject({ deckId: 'other', tags: ['new'] })
    expect(edited.cards).toEqual(library.cards)
    expect(cardViews(edited).every((card) => card.deckId === 'other')).toBe(true)
    expect(() =>
      editNotes(library, new Set([library.notes[0]!.id]), {
        addTags: Array.from({ length: 21 }, (_, i) => `tag${i}`),
        removeTags: [],
      }),
    ).toThrow()
    expect(library.notes[0]!.tags).toEqual(input.tags)
  })
  it('rejects over-limit row counts', () => {
    expect(() => parseTable('a,b\n'.repeat(5003), ',')).toThrow('5000')
  })
})
