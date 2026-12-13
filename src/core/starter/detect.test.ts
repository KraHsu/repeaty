import { describe, expect, it } from 'vitest'
import { emptyLibrary, saveNote } from '../model'
import { createStarterDeck } from '../sample'
import { reviewCard } from '../scheduler'
import { DEFAULT_STUDY_SETTINGS } from '../study-settings'
import { isPristineStarterLibrary } from './detect'

describe('isPristineStarterLibrary', () => {
  it('recognizes fresh zh-CN and en starter libraries including passive studyActivity ticks', () => {
    const zh = createStarterDeck('zh-CN', new Date('2026-12-11T08:00:00Z')).library
    expect(isPristineStarterLibrary(zh)).toBe(true)

    const withActivity = {
      ...zh,
      studySettings: [{ ...DEFAULT_STUDY_SETTINGS }],
      studyActivity: [
        {
          id: 'act-1',
          kind: 'other' as const,
          studyDay: '2026-12-11',
          startedAt: '2026-12-11T08:00:00Z',
          endedAt: '2026-12-11T08:00:30Z',
          activeMs: 30_000,
        },
      ],
    }
    expect(isPristineStarterLibrary(withActivity)).toBe(true)

    const en = createStarterDeck('en', new Date('2026-12-11T08:00:00Z')).library
    expect(isPristineStarterLibrary(en)).toBe(true)
  })

  it('returns false as soon as the user reviews, edits, adds content, or customizes settings', () => {
    const base = createStarterDeck('zh-CN', new Date('2026-12-11T08:00:00Z')).library
    expect(isPristineStarterLibrary(emptyLibrary())).toBe(false)

    // Any review disqualifies
    const reviewed = reviewCard(base, base.cards[0]!.id, 3, new Date('2026-12-11T08:01:00Z'))
    expect(isPristineStarterLibrary(reviewed)).toBe(false)

    // Any note edit disqualifies
    const edited = {
      ...base,
      notes: base.notes.map((note, idx) =>
        idx === 0 ? { ...note, front: '我修改过的题面', updatedAt: '2026-12-11T08:02:00Z' } : note,
      ),
    }
    expect(isPristineStarterLibrary(edited)).toBe(false)

    // Adding a custom card disqualifies
    const addedNote = saveNote(base, {
      deckId: base.decks[0]!.id,
      type: 'basic',
      format: 'markdown',
      front: '自定义问题',
      back: '自定义答案',
      tags: [],
      frontMedia: [],
      backMedia: [],
    })
    expect(isPristineStarterLibrary(addedNote)).toBe(false)

    // Customizing study settings disqualifies
    const customSettings = {
      ...base,
      studySettings: [{ ...DEFAULT_STUDY_SETTINGS, dayStartHour: 4 }],
    }
    expect(isPristineStarterLibrary(customSettings)).toBe(false)
  })
})
