<script setup lang="ts">
import { computed, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import { Upload } from '@lucide/vue'
import type { MaterialHostApi, MaterialImportPlan } from '@repeaty/plugin-api'
import { MAX_SOURCE_CHARACTERS, type SourceInput } from '../core/source-data'
import { usePluginManager } from '../plugins/manager'
import { t, type DisplayMessage } from '../i18n'
import AppModal from './AppModal.vue'
import { UiButton, UiInput, UiNotice, UiSelect, UiTextarea } from './ui'

const BUILTIN_MODE = 'builtin'
const BUILTIN_EXT_PATTERN = /\.(txt|md|markdown)$/i
const BUILTIN_ACCEPT = ['.txt', '.md', '.markdown', 'text/plain', 'text/markdown']

const props = defineProps<{
  open: boolean
  scope: string
  busy?: boolean
  readingFile?: boolean
  importError?: DisplayMessage
  actionError?: string
  importForm?: SourceInput
}>()

const emit = defineEmits<{
  close: []
  fileSelected: [file: File | undefined]
  'update:importField': [field: keyof SourceInput, value: string]
  submit: []
  imported: [sourceIds: readonly string[]]
}>()

const plugins = usePluginManager()
const importers = computed(() =>
  plugins.pluginRuntime.installations.flatMap((installation) =>
    (installation.importers ?? []).map((importer) => ({
      key: `${installation.plugin.id}:${importer.id}`,
      pluginId: installation.plugin.id,
      importer,
    })),
  ),
)

const form = computed<SourceInput>(
  () => props.importForm ?? { title: '', url: '', format: 'markdown', content: '' },
)

const choice = shallowRef<string>(BUILTIN_MODE)
const parsing = shallowRef(false)
const committing = shallowRef(false)
const pluginError = shallowRef('')
const autoDetectNote = shallowRef('')
const plan = shallowRef<MaterialImportPlan>()
const chosenFiles = shallowRef<File[]>([])
const relatedFiles = shallowRef<File[]>([])

const builtinFileInput = useTemplateRef<HTMLInputElement>('builtinFileInput')
const pluginFileInput = useTemplateRef<HTMLInputElement>('pluginFileInput')

const isBuiltin = computed(() => choice.value === BUILTIN_MODE)
const selected = computed(() => importers.value.find((entry) => entry.key === choice.value))
const supportsRelated = computed(() =>
  selected.value?.importer.extensions.some((ext) => ['.html', '.htm', '.xhtml'].includes(ext)),
)

const formatOptions = computed(() => [
  { value: BUILTIN_MODE, label: t('文本 / Markdown（内置）') },
  ...importers.value.map((entry) => ({
    value: entry.key,
    label: entry.importer.extensions.length
      ? `${entry.importer.title} (${entry.importer.extensions.join(', ')})`
      : entry.importer.title,
  })),
])

const builtinContentFormatItems = computed(() => [
  { label: 'Markdown', value: 'markdown' },
  { label: t('纯文本'), value: 'plain' },
])

const acceptExtensions = computed(() => {
  if (isBuiltin.value) {
    return [
      ...BUILTIN_ACCEPT,
      ...importers.value.flatMap((entry) => entry.importer.extensions),
    ].join(',')
  }
  return selected.value?.importer.extensions.join(',') ?? ''
})

const modalError = computed(() => pluginError.value || props.actionError || '')
const chosenFileNames = computed(() => chosenFiles.value.map((file) => file.name).join('、'))

let controller: AbortController | undefined
let api: MaterialHostApi | undefined
let operationId = ''
let sequence = 0
let alive = true

function matchesImporter(file: File, extensions: readonly string[]): boolean {
  const lower = file.name.toLowerCase()
  return extensions.some((ext) => lower.endsWith(ext.toLowerCase()))
}

function clearPlan() {
  sequence++
  controller?.abort()
  if (plan.value) {
    try {
      api?.discardImport(plan.value.id)
    } catch {
      /* The retired plugin or library has already discarded its plans. */
    }
  }
  plan.value = undefined
  api = undefined
  parsing.value = false
}

function clearPluginState() {
  clearPlan()
  pluginError.value = ''
  autoDetectNote.value = ''
  chosenFiles.value = []
  relatedFiles.value = []
}

function close() {
  if (committing.value) return
  clearPluginState()
  emit('close')
}

function onFormatChange(next: unknown) {
  const nextKey = String(next ?? BUILTIN_MODE)
  if (nextKey === choice.value) return
  clearPluginState()
  choice.value = nextKey
}

watch(
  () => props.open,
  (isOpen) => {
    clearPluginState()
    if (isOpen) choice.value = BUILTIN_MODE
  },
)

watch(
  () => props.scope,
  () => {
    clearPluginState()
    choice.value = BUILTIN_MODE
    if (props.open) emit('close')
  },
)

watch(importers, () => {
  if (props.open && !isBuiltin.value && !selected.value) {
    clearPlan()
    pluginError.value = t('材料导入器已不可用。')
  }
})

onUnmounted(() => {
  alive = false
  clearPlan()
})

async function chooseFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  pluginError.value = ''
  autoDetectNote.value = ''

  if (
    selected.value &&
    files.every((file) => matchesImporter(file, selected.value!.importer.extensions))
  ) {
    chosenFiles.value = files
    await parseFiles()
    return
  }

  if (files.length === 1 && BUILTIN_EXT_PATTERN.test(files[0]!.name)) {
    clearPluginState()
    choice.value = BUILTIN_MODE
    emit('fileSelected', files[0])
    return
  }

  const matchedPlugins = importers.value.filter((entry) =>
    files.every((file) => matchesImporter(file, entry.importer.extensions)),
  )
  if (matchedPlugins.length) {
    const target = matchedPlugins.find((entry) => entry.key === choice.value) ?? matchedPlugins[0]!
    const switched = target.key !== choice.value
    choice.value = target.key
    relatedFiles.value = []
    chosenFiles.value = files
    if (matchedPlugins.length > 1) {
      autoDetectNote.value = t('检测到多种可用格式，可在上方切换导入格式。')
    } else if (switched) {
      autoDetectNote.value = t('已自动识别为「{format}」。', { format: target.importer.title })
    }
    await parseFiles()
    return
  }

  clearPluginState()
  if (files.length === 1 && !importers.value.length) {
    emit('fileSelected', files[0])
    return
  }
  pluginError.value =
    files.length > 1
      ? t('所选文件格式不一致或暂不支持，请重新选择。')
      : t('暂不支持该文件格式，请选择文本 / Markdown 或已启用的插件格式。')
}

async function chooseRelated(event: Event) {
  const input = event.target as HTMLInputElement
  relatedFiles.value = Array.from(input.files ?? [])
  input.value = ''
  await parseFiles()
}

async function parseFiles() {
  const files = chosenFiles.value
  clearPlan()
  pluginError.value = ''
  const entry = selected.value
  if (!files.length || !entry) return
  const current = ++sequence
  const scope = props.scope
  controller = new AbortController()
  const bound = plugins.materialApiFor(entry.pluginId)
  if (!bound) return
  api = bound
  parsing.value = true
  try {
    const result = await bound.prepareImport(
      {
        importerId: entry.importer.id,
        files,
        relatedFiles: supportsRelated.value ? relatedFiles.value : undefined,
      },
      controller.signal,
    )
    if (!alive || sequence !== current || scope !== props.scope) {
      bound.discardImport(result.id)
      return
    }
    plan.value = result
    operationId = crypto.randomUUID()
  } catch (issue) {
    if (
      alive &&
      sequence === current &&
      !(issue instanceof DOMException && issue.name === 'AbortError')
    )
      pluginError.value = t(issue as Error)
  } finally {
    if (alive && sequence === current) parsing.value = false
  }
}

async function confirmPluginImport() {
  const pending = plan.value
  const bound = api
  const scope = props.scope
  if (!pending || !bound || committing.value || props.busy) return
  committing.value = true
  pluginError.value = ''
  try {
    const result = await bound.commitImport({
      planId: pending.id,
      expectedRevision: pending.revision,
      operationId,
    })
    if (alive && scope === props.scope && plan.value === pending) {
      bound.discardImport(pending.id)
      plan.value = undefined
      emit('imported', result.sourceIds)
      emit('close')
    }
  } catch (issue) {
    if (alive && scope === props.scope) pluginError.value = t(issue as Error)
  } finally {
    if (alive) committing.value = false
  }
}
</script>

<template>
  <AppModal
    v-if="open"
    wide
    :title="t('导入材料')"
    :busy="busy || readingFile || committing"
    :error="modalError"
    @close="close"
  >
    <form v-if="isBuiltin" class="editor-form source-import-form" @submit.prevent="emit('submit')">
      <template v-if="importers.length">
        <label for="material-importer">{{ t('导入格式') }}</label>
        <UiSelect
          id="material-importer"
          :model-value="choice"
          :disabled="busy || readingFile || parsing || committing"
          :items="formatOptions"
          @update:model-value="onFormatChange"
        />
      </template>
      <p class="form-note">
        {{
          t(
            importers.length
              ? '支持文本 / Markdown（可粘贴正文），以及已启用插件支持的格式；选择文件后将自动识别。'
              : '支持 UTF-8 文本和 Markdown，文件最大 1 MB，正文最多 250000 个字符。',
          )
        }}
      </p>
      <input
        id="source-file"
        ref="builtinFileInput"
        data-testid="material-import-files"
        class="sr-only"
        type="file"
        :multiple="importers.length > 0"
        :accept="acceptExtensions"
        :disabled="busy || readingFile"
        :aria-label="t('选择材料文件')"
        @change="chooseFiles"
      />
      <UiButton
        variant="secondary"
        type="button"
        class="attachment-button"
        :disabled="busy || readingFile"
        @click="builtinFileInput?.click()"
      >
        <Upload :size="18" aria-hidden="true" />{{ t('选择材料文件') }}
      </UiButton>
      <label for="source-title">{{ t('材料标题') }}</label>
      <UiInput
        id="source-title"
        :model-value="form.title"
        required
        maxlength="160"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'title', String($event ?? ''))"
      />
      <label for="source-url">{{ t('来源链接（可选）') }}</label>
      <UiInput
        id="source-url"
        :model-value="form.url"
        type="url"
        maxlength="2048"
        placeholder="https://"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'url', String($event ?? ''))"
      />
      <label for="source-format">{{ t('内容格式') }}</label>
      <UiSelect
        id="source-format"
        :items="builtinContentFormatItems"
        :model-value="form.format"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'format', String($event ?? 'markdown'))"
      />
      <label for="source-content">{{ t('粘贴正文') }}</label>
      <UiTextarea
        id="source-content"
        :model-value="form.content"
        required
        rows="10"
        :maxlength="MAX_SOURCE_CHARACTERS"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'content', String($event ?? ''))"
      />
      <p v-if="readingFile" role="status">{{ t('正在读取原文…') }}</p>
      <p v-if="importError" class="import-warning" role="alert">{{ t(importError) }}</p>
      <div class="form-actions">
        <UiButton variant="secondary" type="button" :disabled="busy" @click="close">
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy || readingFile">
          {{ t('保存材料') }}
        </UiButton>
      </div>
    </form>

    <div v-else class="material-import-form app-section-stack">
      <label for="material-importer">{{ t('导入格式') }}</label>
      <UiSelect
        id="material-importer"
        :model-value="choice"
        :disabled="parsing || committing"
        :items="formatOptions"
        @update:model-value="onFormatChange"
      />
      <p v-if="autoDetectNote" class="form-note" role="status">{{ autoDetectNote }}</p>
      <input
        id="material-import-files"
        ref="pluginFileInput"
        data-testid="material-import-files"
        class="sr-only"
        type="file"
        multiple
        :accept="acceptExtensions"
        :disabled="parsing || committing || !selected"
        :aria-label="t('选择材料文件')"
        @change="chooseFiles"
      />
      <UiButton
        variant="secondary"
        type="button"
        class="attachment-button"
        :disabled="parsing || committing || !selected"
        @click="pluginFileInput?.click()"
      >
        <Upload :size="18" aria-hidden="true" />{{ t('选择材料文件') }}
      </UiButton>
      <p v-if="chosenFiles.length" class="form-note">
        {{
          t('已选择 {count} 个文件：{names}', { count: chosenFiles.length, names: chosenFileNames })
        }}
      </p>
      <template v-if="supportsRelated">
        <label for="material-related-files">{{ t('本地资源文件夹（可选）') }}</label>
        <input
          id="material-related-files"
          data-testid="material-related-files"
          type="file"
          webkitdirectory
          multiple
          :disabled="parsing || committing"
          @change="chooseRelated"
        />
        <p class="form-note">
          {{ t('选择 HTML 旁的资源文件夹以保留本地图片；网页中的远程资源不会自动下载。') }}
        </p>
        <p v-if="relatedFiles.length" class="form-note">
          {{ t('已选择 {count} 个关联文件', { count: relatedFiles.length }) }}
        </p>
      </template>
      <p class="form-note">
        {{ t('解析后先预览，再一次保存所选文件。原始文件和文本副本一起保留。') }}
      </p>
      <p v-if="parsing" role="status">{{ t('正在解析材料…') }}</p>
      <template v-if="plan">
        <ul class="material-import-candidates" :aria-label="t('导入预览')">
          <li v-for="candidate in plan.candidates" :key="candidate.key">
            <span>{{ candidate.title }}</span
            ><span class="muted">{{
              t(candidate.duplicate ? '已导入，将保留已有材料' : '新增')
            }}</span>
          </li>
        </ul>
        <UiNotice>{{
          t('确认后使用新的材料格式，旧版本软件将无法打开此学习库。已有学习内容保留。')
        }}</UiNotice>
      </template>
      <div class="form-actions">
        <UiButton variant="secondary" type="button" :disabled="committing" @click="close">
          {{ t('取消') }}
        </UiButton>
        <UiButton
          variant="primary"
          type="button"
          :disabled="!plan || parsing || committing || busy"
          @click="confirmPluginImport"
        >
          {{ t('确认导入') }}
        </UiButton>
      </div>
    </div>
  </AppModal>
</template>

<style scoped>
.source-import-form,
.material-import-form {
  overflow: auto;
  padding: 1.25rem 1.75rem;
}
.material-import-form {
  --app-content-gap: 0.75rem;
}
.source-import-form .form-actions,
.material-import-form .form-actions {
  position: sticky;
  bottom: -1.25rem;
  margin-inline: -1.75rem;
  margin-block-end: -1.25rem;
  padding-inline: 1.75rem;
  padding-block-end: 1rem;
  background: var(--ui-bg);
  border-top: 1px solid var(--ui-border);
  box-shadow: none;
}
.source-import-form .attachment-button,
.material-import-form .attachment-button {
  justify-self: start;
}
.source-import-form input[type='file'],
.material-import-form input.sr-only[type='file'] {
  width: 1px;
  min-height: 0;
  height: 1px;
}
.material-import-candidates {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 18rem;
  overflow: auto;
}
.material-import-candidates li {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.65rem 0;
  border-bottom: 1px solid var(--line);
}
@media (max-width: 720px) {
  .source-import-form,
  .material-import-form {
    padding: 1rem;
  }
  .source-import-form .form-actions,
  .material-import-form .form-actions {
    bottom: -1rem;
    margin-inline: -1rem;
    margin-block-end: -1rem;
    padding-inline: 1rem;
  }
}
</style>
