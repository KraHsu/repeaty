import type { Source } from './source-data'

export function materialSequenceLocks(sources: readonly Source[]): ReadonlyMap<string, number> {
  const minIncomplete = new Map<string, number>()
  for (const other of sources) {
    const seq = other.studySequence
    if (!seq || seq.completed) continue
    const prev = minIncomplete.get(seq.groupId)
    if (prev === undefined || seq.index < prev) minIncomplete.set(seq.groupId, seq.index)
  }
  return minIncomplete
}
export function materialLocked(
  source: Source,
  sourcesOrLocks: readonly Source[] | ReadonlyMap<string, number>,
) {
  const sequence = source.studySequence
  if (!sequence || sequence.mode !== 'sequential') return false
  if (sourcesOrLocks instanceof Map) {
    const minIncomplete = sourcesOrLocks.get(sequence.groupId)
    return minIncomplete !== undefined && minIncomplete < sequence.index
  }
  return (sourcesOrLocks as readonly Source[]).some(
    (other) =>
      other.studySequence?.groupId === sequence.groupId &&
      other.studySequence.index < sequence.index &&
      !other.studySequence.completed,
  )
}
export function validateMaterialSequences(
  sources: readonly Source[],
  problem: (message: string) => void,
) {
  const byId = new Map(sources.map((source) => [source.id, source]))
  const groups = new Map<string, Source[]>()
  for (const source of sources) {
    if (!source.studySequence) continue
    const group = groups.get(source.studySequence.groupId) ?? []
    group.push(source)
    groups.set(source.studySequence.groupId, group)
  }
  for (const [id, entries] of groups) {
    const root = byId.get(id)
    if (
      !root?.document?.container ||
      root.studySequence ||
      new Set(entries.map((source) => source.studySequence!.index)).size !== entries.length ||
      new Set(entries.map((source) => source.studySequence!.mode)).size !== 1
    )
      problem('章节分组、顺序或阅读模式不一致')
  }
}
