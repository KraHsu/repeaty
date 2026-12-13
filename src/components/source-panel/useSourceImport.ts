import { onUnmounted, reactive, ref } from 'vue'
import type { DisplayMessage } from '../../i18n'
import { MAX_SOURCE_BYTES, MAX_SOURCE_CHARACTERS, type SourceInput } from '../../core/source-data'

export interface UseSourceImportOptions {
  scope: () => string
  busy: () => boolean
  isAlive: () => boolean
  flushBeforeOpen: () => Promise<boolean>
  clearNotice: () => void
  saveSource: (input: SourceInput, scope: string) => Promise<boolean>
  onSaved: () => void
}

export function useSourceImport({
  scope,
  busy,
  isAlive,
  flushBeforeOpen,
  clearNotice,
  saveSource,
  onSaved,
}: UseSourceImportOptions) {
  const importing = ref(false)
  const readingFile = ref(false)
  const importError = ref<DisplayMessage>('')
  const form = reactive<SourceInput>({ title: '', url: '', format: 'markdown', content: '' })
  let fileGeneration = 0

  async function openImport() {
    const activeScope = scope()
    if (!(await flushBeforeOpen()) || !isAlive() || scope() !== activeScope) return
    clearNotice()
    fileGeneration++
    readingFile.value = false
    Object.assign(form, { title: '', url: '', format: 'markdown', content: '' })
    importError.value = ''
    importing.value = true
  }

  function closeImport() {
    importing.value = false
    fileGeneration++
    readingFile.value = false
  }

  async function handleFileSelected(file: File | undefined) {
    if (!file) return
    const generation = ++fileGeneration
    readingFile.value = true
    importError.value = ''
    try {
      if (file.size > MAX_SOURCE_BYTES) throw new Error('文本或 Markdown 文件不能超过 1 MB。')
      if (!/\.(txt|md|markdown)$/i.test(file.name))
        throw new Error('请选择 UTF-8 的 .txt、.md 或 .markdown 文件。')
      let content: string
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      } catch {
        throw new Error('无法读取文件，请使用 UTF-8 编码。')
      }
      if (generation !== fileGeneration) return
      if (content.length > MAX_SOURCE_CHARACTERS || !content.trim())
        throw new Error('正文不能为空，且不能超过 250000 个字符。')
      form.content = content
      form.title = file.name.replace(/\.(txt|md|markdown)$/i, '').slice(0, 160)
      form.format = /\.(md|markdown)$/i.test(file.name) ? 'markdown' : 'plain'
    } catch (issue) {
      if (generation === fileGeneration) importError.value = issue as Error
    } finally {
      if (generation === fileGeneration) readingFile.value = false
    }
  }

  async function submitImport() {
    if (busy() || readingFile.value) return
    const activeScope = scope()
    const generation = fileGeneration
    if (
      (await saveSource({ ...form }, activeScope)) &&
      isAlive() &&
      scope() === activeScope &&
      fileGeneration === generation
    ) {
      importing.value = false
      onSaved()
    }
  }

  onUnmounted(() => {
    fileGeneration++
  })

  return {
    importing,
    readingFile,
    importError,
    form,
    openImport,
    closeImport,
    handleFileSelected,
    submitImport,
  }
}
