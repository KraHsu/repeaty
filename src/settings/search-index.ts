/**
 * Material full-text search keeps a lazy, in-memory index per open material view. Settings
 * can rebuild it without owning the view: live indexes register here by library scope, and a
 * rebuild drops their documents so the next search rereads every material. Nothing is written
 * to the learning library.
 */
export interface RebuildableSearchIndex {
  rebuild(): void
}

const live = new Map<string, Set<RebuildableSearchIndex>>()

/** Register a live index for one library scope; call the returned function on dispose. */
export function registerMaterialSearchIndex(scope: string, index: RebuildableSearchIndex) {
  const indexes = live.get(scope) ?? new Set<RebuildableSearchIndex>()
  indexes.add(index)
  live.set(scope, indexes)
  return () => {
    indexes.delete(index)
    if (!indexes.size && live.get(scope) === indexes) live.delete(scope)
  }
}

/**
 * Drop every live index for the scope. Indexes that already closed (scope switch, unmount)
 * reject the call; they are unregistered because a fresh view builds a fresh index anyway.
 */
export function rebuildMaterialSearchIndex(scope: string): { rebuilt: number } {
  const indexes = live.get(scope)
  let rebuilt = 0
  for (const index of [...(indexes ?? [])]) {
    try {
      index.rebuild()
      rebuilt++
    } catch {
      indexes!.delete(index)
    }
  }
  if (indexes && !indexes.size) live.delete(scope)
  return { rebuilt }
}
