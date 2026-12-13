import type { MaterialImportResult, MaterialMutationContext } from '@repeaty/plugin-api'

export interface CollectionImportRequest {
  files?: readonly File[]
  /** Explicit parser for an ambiguous relative file path, in pluginId:importerId form. */
  importers?: Readonly<Record<string, string>>
  text?: { text: string; title?: string; url?: string; format?: 'plain' | 'markdown' }
  destination: 'inbox' | 'library'
  kind?: 'file' | 'clipboard' | 'global'
}

export interface CollectionImporter {
  pluginId: string
  id: string
  title: string
  extensions: readonly string[]
}

export interface CollectionImportPlan {
  id: string
  revision: number
  candidates: readonly {
    key: string
    title: string
    duplicate: boolean
    format: string
    sourceName: string
  }[]
  skipped: readonly { name: string; reason: string }[]
}

export interface CollectionHostApi {
  /** Available parsers. Plain text and Markdown always use the host's built-in reader. */
  importers?(): readonly CollectionImporter[]
  prepareCollection(
    request: CollectionImportRequest,
    signal?: AbortSignal,
  ): Promise<CollectionImportPlan>
  commitCollection(
    request: MaterialMutationContext & { planId: string; selection?: string[] },
  ): Promise<MaterialImportResult>
  discardCollection(planId: string): void
  organizeInbox(
    request: MaterialMutationContext & {
      sourceId: string
      title?: string
      url?: string
      action: 'file' | 'archive' | 'restore'
    },
  ): Promise<{ revision: number }>
  snapshot(): { revision: number; workspaceScope: string }
}
