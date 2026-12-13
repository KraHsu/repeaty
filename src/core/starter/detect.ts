import type { Library } from '../model'
import { DEFAULT_STUDY_SETTINGS } from '../study-settings'
import { content } from './content'

export const STARTER_DECK_NAMES = [content['zh-CN'].name, content.en.name] as const

const STARTER_MEDIA_NAMES = new Set(['recall-curves.png', 'ascending-tones.wav'])

function isDefaultStudySettings(library: Library): boolean {
  if (library.studySettings.length === 0) return true
  if (library.studySettings.length !== 1) return false
  const current = library.studySettings[0]!
  return (
    current.dayStartHour === DEFAULT_STUDY_SETTINGS.dayStartHour &&
    current.maxIntervalDays === DEFAULT_STUDY_SETTINGS.maxIntervalDays &&
    current.enableShortTerm === DEFAULT_STUDY_SETTINGS.enableShortTerm &&
    current.cardsPerReading === DEFAULT_STUDY_SETTINGS.cardsPerReading &&
    current.readingsPerCycle === DEFAULT_STUDY_SETTINGS.readingsPerCycle &&
    current.priorityMode === DEFAULT_STUDY_SETTINGS.priorityMode &&
    current.defaultPriority === DEFAULT_STUDY_SETTINGS.defaultPriority &&
    current.priorityRatio === DEFAULT_STUDY_SETTINGS.priorityRatio &&
    current.readingMode === DEFAULT_STUDY_SETTINGS.readingMode &&
    current.readingInitialDays === DEFAULT_STUDY_SETTINGS.readingInitialDays &&
    current.readingGrowthMin === DEFAULT_STUDY_SETTINGS.readingGrowthMin &&
    current.readingGrowthMax === DEFAULT_STUDY_SETTINGS.readingGrowthMax &&
    current.readingMaxDays === DEFAULT_STUDY_SETTINGS.readingMaxDays &&
    current.newCardWindowDays === DEFAULT_STUDY_SETTINGS.newCardWindowDays &&
    current.activeFsrsModelId === undefined &&
    current.statisticsSince === undefined
  )
}

/**
 * Returns true only when the library contains nothing except an untouched,
 * unreviewed auto-seeded starter deck (ignoring passive foreground activity ticks).
 */
export function isPristineStarterLibrary(library: Library): boolean {
  if (
    library.decks.length !== 1 ||
    library.reviews.length !== 0 ||
    library.practices.length !== 0 ||
    library.attempts.length !== 0 ||
    library.sources.length !== 0 ||
    library.savedSearches.length !== 0 ||
    library.materialFolders.length !== 0 ||
    library.materialCollections.length !== 0 ||
    library.sourceConnections.length !== 0 ||
    library.sourceCandidates.length !== 0 ||
    library.materialReceipts.length !== 0 ||
    library.automationReceipts.length !== 0 ||
    library.fsrsModels.length !== 0
  ) {
    return false
  }
  if (!isDefaultStudySettings(library)) return false

  const deck = library.decks[0]!
  const copy =
    deck.name === content['zh-CN'].name
      ? content['zh-CN']
      : deck.name === content.en.name
        ? content.en
        : null
  if (!copy) return false
  if (
    deck.description !== copy.description ||
    deck.color !== 'sage' ||
    deck.newLimit !== 30 ||
    deck.reviewLimit !== 200 ||
    deck.burySiblings !== true ||
    deck.leechThreshold !== 8 ||
    deck.desiredRetention !== 0.9 ||
    deck.studyPriority !== undefined
  ) {
    return false
  }

  if (library.notes.length !== copy.entries.length) return false
  const noteIds = new Set<string>()
  for (let i = 0; i < copy.entries.length; i++) {
    const note = library.notes[i]!
    const entry = copy.entries[i]!
    if (
      note.deckId !== deck.id ||
      note.updatedAt !== note.createdAt ||
      note.front !== entry.front ||
      note.back !== entry.back ||
      note.type !== (entry.type ?? 'basic') ||
      note.format !== (entry.format ?? 'markdown') ||
      note.tags.length !== 2 ||
      note.tags[0] !== 'starter' ||
      note.tags[1] !== entry.topic ||
      note.studyPriority !== undefined ||
      note.excerpt !== undefined
    ) {
      return false
    }
    noteIds.add(note.id)
  }

  if (!library.cards.length) return false
  for (const card of library.cards) {
    if (
      !noteIds.has(card.noteId) ||
      card.suspended ||
      card.leech ||
      card.schedule.reps !== 0 ||
      card.schedule.lapses !== 0 ||
      card.schedule.state !== 0
    ) {
      return false
    }
  }

  for (const asset of library.media) {
    if (!STARTER_MEDIA_NAMES.has(asset.name)) return false
  }

  return true
}
