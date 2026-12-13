import type { MaterialTaskContext } from './materials'

export interface SourceDirectory {
  files: readonly { path: string; size: number; modified?: string }[]
  /** Read-only, user-authorized snapshot. Throws if the file changed after listing. */
  read(path: string): Promise<Blob>
}
export interface SourceConnectorItem {
  key: string
  title: string
  text: string
  format: 'plain' | 'markdown'
  url?: string
  path?: string
  /** Short-lived URL or an authorized directory path. Kept in memory, never in a library or backup. */
  original?: { name: string; format: 'pdf' | 'epub' } & (
    { url: string; path?: never } | { path: string; url?: never }
  )
  resources?: { path: string; blob: Blob }[]
  links?: { targetKey: string; label?: string; anchor?: string }[]
}
export interface SourceConnectorRequest {
  connectionId: string
  settings: Readonly<Record<string, unknown>>
  cursor?: string
  directory?: SourceDirectory
}
export interface SourceConnectorSnapshot {
  items: readonly SourceConnectorItem[]
  deletedKeys?: readonly string[]
  cursor?: string
  /** Only a complete snapshot may infer deletion from absence. */
  complete: boolean
}
export interface SourceConnectorContribution {
  id: string
  title: string
  kind: 'directory' | 'remote' | 'hybrid'
  fields?: readonly {
    key: string
    title: string
    type: 'select' | 'text'
    options?: readonly { value: string; label: string }[]
    default?: string
  }[]
  credentialHint?: string
  scan(
    request: SourceConnectorRequest,
    context: MaterialTaskContext,
  ): Promise<SourceConnectorSnapshot>
}
/** Scanning produces reviewable candidates. It never changes accepted materials. */
export declare function registerSourceConnector(
  contribution: SourceConnectorContribution,
): () => void
