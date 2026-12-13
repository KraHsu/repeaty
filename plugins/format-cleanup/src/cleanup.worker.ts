import { cleanupText, type CleanupOptions } from './cleanup'

self.onmessage = ({ data }: MessageEvent<{ text: string; options: CleanupOptions }>) => {
  try {
    self.postMessage({ text: cleanupText(data.text, data.options) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
