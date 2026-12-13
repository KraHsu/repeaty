import type { InlineMedia } from '../core/inline-media'
import type { Library } from '../core/model'
import type { FileChange } from '../workspace/changes'
import { readWorkspaceMarkdown } from '../workspace/markdown'

export interface WorkspaceFilePreview {
  kind: 'note' | 'source'
  title?: string
  front?: string
  back?: string
  body?: string
  format: 'plain' | 'markdown'
  deckName?: string
  tags?: string[]
  inlineMedia?: InlineMedia
}

export interface WorkspaceFileDisplay {
  title: string
  subtitle: string
  kind: 'note' | 'source' | 'other'
  deckName?: string
  preview: WorkspaceFilePreview | null
}

function summarizeTitle(text: string): string {
  const cleaned = text
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\{\{c\d+::([^}:]*)(?:::[^}]*)?\}\}/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[`*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > 72 ? `${cleaned.slice(0, 72)}…` : cleaned
}

function stripFrontmatter(raw: string): string {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---\n')) return normalized
  const end = normalized.indexOf('\n---\n', 4)
  if (end === -1) return normalized
  return normalized.slice(end + 5)
}

function splitAnswerMarker(body: string): { front: string; back: string } {
  const match = body.match(/^[ \t]*<!--\s*repeaty:answer\s*-->[ \t]*$/m)
  if (!match || match.index === undefined) return { front: body.trim(), back: '' }
  return {
    front: body.slice(0, match.index).trim(),
    back: body.slice(match.index + match[0].length).trim(),
  }
}

export function folderBasename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? path
}

export function describeWorkspaceFile(
  file: FileChange,
  library: Library,
  workingRaw: string | undefined,
  acceptedRaw: string | undefined,
): WorkspaceFileDisplay {
  const filename = file.path.split('/').at(-1) ?? file.path
  const fallbackTitle = filename.replace(/\.md$/i, '') || filename
  const kind: 'note' | 'source' | 'other' = file.path.startsWith('sources/')
    ? 'source'
    : file.path.startsWith('notes/')
      ? 'note'
      : 'other'

  const deckNames = new Map(library.decks.map((deck) => [deck.id, deck.name]))
  const activeRaw = workingRaw ?? acceptedRaw ?? ''

  const matchedNote =
    file.identity?.kind === 'note'
      ? library.notes.find((note) => note.id === file.identity?.id)
      : undefined
  const matchedSource =
    file.identity?.kind === 'source'
      ? library.sources.find((source) => source.id === file.identity?.id)
      : undefined

  let preview: WorkspaceFilePreview | null = null
  let parsedTitle = ''
  let deckName = matchedNote ? deckNames.get(matchedNote.deckId) : undefined

  if (activeRaw.trim()) {
    try {
      const parsed = readWorkspaceMarkdown(activeRaw)
      if (parsed.status === 'managed') {
        const doc = parsed.document
        if (doc.content.kind === 'note') {
          deckName = (doc.header.deckId ? deckNames.get(doc.header.deckId) : undefined) ?? deckName
          const tags = Array.isArray(doc.properties.tags)
            ? doc.properties.tags.filter((tag): tag is string => typeof tag === 'string')
            : matchedNote?.tags
          parsedTitle = summarizeTitle(doc.content.front)
          preview = {
            kind: 'note',
            front: doc.content.front,
            back: doc.content.back,
            format: doc.header.format ?? matchedNote?.format ?? 'markdown',
            deckName,
            tags,
            inlineMedia: matchedNote?.inlineMedia,
          }
        } else if (doc.content.kind === 'source') {
          const propTitle =
            typeof doc.properties.title === 'string' && doc.properties.title.trim()
              ? doc.properties.title.trim()
              : ''
          parsedTitle = propTitle || matchedSource?.title || summarizeTitle(doc.content.body)
          preview = {
            kind: 'source',
            title: parsedTitle || fallbackTitle,
            body: doc.content.body,
            format: doc.header.format ?? matchedSource?.format ?? 'markdown',
          }
        }
      } else if (kind === 'note' && file.status !== 'conflict') {
        const stripped = stripFrontmatter(activeRaw)
        const { front, back } = splitAnswerMarker(stripped)
        if (front || back) {
          parsedTitle = summarizeTitle(front || back)
          preview = {
            kind: 'note',
            front,
            back,
            format: matchedNote?.format ?? 'markdown',
            deckName,
            tags: matchedNote?.tags,
            inlineMedia: matchedNote?.inlineMedia,
          }
        }
      } else if (kind === 'source' && file.status !== 'conflict') {
        const stripped = stripFrontmatter(activeRaw).trim()
        if (stripped) {
          parsedTitle = matchedSource?.title || summarizeTitle(stripped)
          preview = {
            kind: 'source',
            title: parsedTitle || fallbackTitle,
            body: stripped,
            format: matchedSource?.format ?? 'markdown',
          }
        }
      }
    } catch {
      // Malformed files stay safely inspectable in raw/diff view.
    }
  }

  const title =
    parsedTitle ||
    (matchedNote ? summarizeTitle(matchedNote.front) : '') ||
    matchedSource?.title ||
    fallbackTitle

  const subtitle = deckName || (kind === 'source' ? '学习材料' : kind === 'note' ? '笔记' : '')

  return {
    title,
    subtitle,
    kind,
    deckName,
    preview,
  }
}
