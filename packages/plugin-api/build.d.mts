import type { PluginManifest } from './index.js'

export interface PluginAsset {
  type: string
  base64: string
}

export interface BuiltPluginBundle {
  manifest: PluginManifest
  main: string
  styles: string
  readme?: string
  assets?: Record<string, PluginAsset>
}

/** Independently build a plugin project with the public SDK runtime bindings. */
export declare function buildPlugin(
  directory: string,
  options?: { outdir?: string },
): Promise<BuiltPluginBundle>
