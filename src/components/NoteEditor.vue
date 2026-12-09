<script setup lang="ts">
import { matchesInputShortcut, useOptionalInputCommands } from '../input/controller'
import { UiSelect, UiButton, UiTextarea, UiInput, UiCheckbox, UiCollapsible } from './ui'
import { t, msg, LocalizedError, type DisplayMessage } from '../i18n'

import {
  computed,
  defineAsyncComponent,
  nextTick,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from 'vue'
import {
  noteTypes,
  variants,
  renderCard,
  newCard,
  type Library,
  type Note,
  type NoteInput,
  type MediaUpload,
} from '../core/model'
import { prepareMedia } from '../core/media'
import MediaList from './MediaList.vue'
import MediaAttachments from './MediaAttachments.vue'
import StudyPriorityField from './StudyPriorityField.vue'
import { effectiveSourcePriority } from '../core/study-priority'
import { studySettings } from '../core/study-settings'
import { studyPriorityOrigin } from './study-priority-label'
const CardContent = defineAsyncComponent(() => import('./CardContent.vue'))
import { usePlugins } from '../plugins'
import { usePluginManager } from '../plugins/manager'
const { enabledEditorPlugins, canReviewCard } = usePlugins()
const { holdPluginRuntime } = usePluginManager()
const releasePluginRuntime = holdPluginRuntime()
const confirmDiscard = shallowRef(false)
const outsideHint = shallowRef(false)
let outsideHintTimer: ReturnType<typeof setTimeout> | undefined
onUnmounted(() => {
  clearTimeout(outsideHintTimer)
  releasePluginRuntime()
})
import { insertCloze } from '../core/authoring'
const props = defineProps<{
  library: Library
  note?: Note
  initial?: Partial<NoteInput>
  initialUploads?: MediaUpload[]
  draft?: boolean
  saveDraft?: (input: NoteInput, uploads: MediaUpload[]) => Promise<boolean>
  deckId?: string
  busy: boolean
  getMedia: (id: string) => Promise<Blob | undefined>
  submit: (input: NoteInput, uploads: MediaUpload[], allowRemove: boolean) => Promise<boolean>
}>()
const emit = defineEmits<{
  close: []
}>()
const editor = ref<HTMLFormElement>()
const frontInput = ref<{ textareaRef?: HTMLTextAreaElement }>()
const savedCount = ref(0)
const form = reactive<NoteInput>({
  deckId:
    props.note?.deckId ?? props.initial?.deckId ?? props.deckId ?? props.library.decks[0]?.id ?? '',
  type: props.note?.type ?? props.initial?.type ?? 'basic',
  format: props.note?.format ?? props.initial?.format ?? 'markdown',
  plugin: props.note?.plugin,
  excerpt: props.note?.excerpt ?? props.initial?.excerpt,
  front: props.note?.front ?? props.initial?.front ?? '',
  back: props.note?.back ?? props.initial?.back ?? '',
  tags: [...(props.note?.tags ?? props.initial?.tags ?? [])],
  frontMedia: [...(props.note?.frontMedia ?? props.initial?.frontMedia ?? [])],
  backMedia: [...(props.note?.backMedia ?? props.initial?.backMedia ?? [])],
  studyPriority: props.note?.studyPriority ?? props.initial?.studyPriority,
})
const inheritedPriority = computed(() => {
  const source = props.library.sources.find((entry) => entry.id === form.excerpt?.sourceId)
  if (source) {
    const resolved = effectiveSourcePriority(source, props.library)
    if (resolved.kind !== 'default')
      return { value: resolved.value, from: studyPriorityOrigin(props.library, resolved) }
  }
  const deck = props.library.decks.find((entry) => entry.id === form.deckId)
  return deck?.studyPriority !== undefined
    ? { value: deck.studyPriority, from: deck.name }
    : { value: studySettings(props.library).defaultPriority, from: t('默认学习优先级') }
})
const pluginChoices = enabledEditorPlugins
const selectedPluginId = ref(props.note?.plugin?.id ?? pluginChoices.value[0]?.id)
const selectedPlugin = computed(() =>
  pluginChoices.value.find((plugin) => plugin.id === selectedPluginId.value),
)
const tagsText = ref(form.tags.join(', ')),
  uploads = ref<MediaUpload[]>(props.initialUploads ?? []),
  error = ref<DisplayMessage>(''),
  allowRemove = ref(false)
function formSnapshot() {
  return JSON.stringify({
    deckId: form.deckId,
    type: form.type,
    format: form.format,
    front: form.front,
    back: form.back,
    tagsText: tagsText.value,
    frontMedia: form.frontMedia,
    backMedia: form.backMedia,
    studyPriority: form.studyPriority ?? null,
    plugin: form.plugin ?? null,
  })
}
const baseline = shallowRef(formSnapshot())
const isDirty = computed(() => formSnapshot() !== baseline.value)
watch(
  () => formSnapshot(),
  () => {
    if (confirmDiscard.value) confirmDiscard.value = false
  },
)
function requestClose(source: 'close-button' | 'escape' | 'cancel' = 'close-button') {
  if (props.busy) return
  if (source === 'cancel' || !isDirty.value) {
    confirmDiscard.value = false
    emit('close')
    return
  }
  confirmDiscard.value = true
}
function notifyOutsideAttempt() {
  if (props.busy) return
  outsideHint.value = true
  clearTimeout(outsideHintTimer)
  outsideHintTimer = setTimeout(() => {
    outsideHint.value = false
  }, 3200)
}
defineExpose({
  requestClose,
  notifyOutsideAttempt,
  isDirty,
})
const media = computed(() => [...props.library.media, ...uploads.value.map((item) => item.meta)])
const generated = computed(() => {
  try {
    return variants(form)
  } catch {
    return []
  }
})
const removed = computed(() =>
  props.library.cards.filter(
    (card) => card.noteId === props.note?.id && !generated.value.includes(card.variant),
  ),
)
const previews = computed(() =>
  generated.value.map((variant) =>
    renderCard(newCard('preview', variant), {
      ...form,
      format: form.format ?? 'plain',
      id: 'preview',
      createdAt: '',
      updatedAt: '',
    }),
  ),
)
async function getMedia(id: string) {
  return uploads.value.find((entry) => entry.meta.id === id)?.blob ?? props.getMedia(id)
}
function attachFiles(files: File[], side: 'frontMedia' | 'backMedia') {
  if (props.busy) return
  try {
    if (files.length + form[side].length > 8)
      throw new LocalizedError(msg('每一面最多添加 8 个媒体文件。'))
    const prepared = files.map(prepareMedia)
    uploads.value.push(...prepared)
    form[side] = [...form[side], ...prepared.map((item) => item.meta.id)]
    error.value = ''
  } catch (issue) {
    error.value = issue as Error
  }
}
function paste(event: ClipboardEvent, side: 'frontMedia' | 'backMedia') {
  const files = [...(event.clipboardData?.files ?? [])].filter((file) =>
    file.type.startsWith('image/'),
  )
  if (!files.length) return
  event.preventDefault()
  attachFiles(files, side)
}
async function addCloze() {
  if (props.busy || !frontInput.value?.textareaRef) return
  try {
    const result = insertCloze(
      form.front,
      frontInput.value?.textareaRef.selectionStart,
      frontInput.value?.textareaRef.selectionEnd,
    )
    form.front = result.text
    form.type = 'cloze'
    error.value = ''
    await nextTick()
    frontInput.value?.textareaRef.focus()
    frontInput.value?.textareaRef.setSelectionRange(result.cursor, result.cursor)
  } catch (issue) {
    error.value = issue as Error
  }
}
function selectQuestionPlugin(id: string) {
  if (!pluginChoices.value.some((plugin) => plugin.id === id)) return
  form.type = 'plugin'
  selectedPluginId.value = id
}
const inputCommands = useOptionalInputCommands()
function shortcut(event: KeyboardEvent) {
  // Enter/Shift+C while an IME composition is open belongs to the IME, not to the form.
  if (event.isComposing || event.keyCode === 229) return
  if (event.defaultPrevented || event.repeat) return
  if (
    matchesInputShortcut(inputCommands, 'editor.cloze', event) &&
    event.target === frontInput.value?.textareaRef
  ) {
    event.preventDefault()
    void addCloze()
  } else if (matchesInputShortcut(inputCommands, 'editor.save', event)) {
    event.preventDefault()
    void save(!props.note && !props.initial?.excerpt)
  }
}
function remove(id: string, side: 'frontMedia' | 'backMedia') {
  form[side] = form[side].filter((entry) => entry !== id)
  uploads.value = uploads.value.filter((entry) => entry.meta.id !== id)
}
async function save(continueAdding = false) {
  if (props.busy || !editor.value?.reportValidity()) return
  if (removed.value.length && !allowRemove.value) return
  error.value = ''
  if (form.type === 'plugin' && (!selectedPlugin.value || (form.plugin && !canReviewCard(form)))) {
    error.value = '请先在插件页面启用对应插件，再编辑或保存题目。'
    return
  }
  const tags = [
    ...new Set(
      tagsText.value
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
  if (tags.length > 20 || tags.some((tag) => tag.length > 40)) {
    error.value = '最多 20 个标签，每个不超过 40 字。'
    return
  }
  if (!generated.value.length) {
    error.value = '请检查挖空格式，例如 {{c1::巴黎::城市}}。'
    return
  }
  if (form.type === 'plugin' && !form.plugin) {
    error.value = '读取题目后再保存。题面会保存在本地，提交判题需要联网。'
    return
  }
  if (
    await props.submit(
      { ...form, plugin: form.type === 'plugin' ? form.plugin : undefined, tags },
      uploads.value,
      allowRemove.value,
    )
  ) {
    if (continueAdding && !props.note) {
      form.plugin = undefined
      form.front = ''
      form.back = ''
      form.frontMedia = []
      form.backMedia = []
      uploads.value = []
      allowRemove.value = false
      confirmDiscard.value = false
      savedCount.value++
      baseline.value = formSnapshot()
      await nextTick()
      frontInput.value?.textareaRef?.focus()
    } else emit('close')
  }
}
async function keepDraft() {
  if (props.busy || !props.saveDraft) return
  const tags = [
    ...new Set(
      tagsText.value
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
  if (tags.length > 20 || tags.some((tag) => tag.length > 40)) {
    error.value = '最多 20 个标签，每个不超过 40 字。'
    return
  }
  error.value = ''
  if (await props.saveDraft({ ...form, tags }, uploads.value)) emit('close')
}
</script>
<template>
  <form
    ref="editor"
    class="editor-form note-editor"
    @submit.prevent="save(false)"
    @keydown="shortcut"
  >
    <fieldset class="editor-fields note-fields" :disabled="busy">
      <div class="editor-scroll">
        <p v-if="savedCount" class="editor-status" role="status">
          {{ t('已保存 {p0} 条笔记。', { p0: savedCount }) }}
        </p>
        <p v-if="error" class="import-warning" role="alert">{{ t(error) }}</p>
        <p v-if="saveDraft" class="form-note">{{ t('尚未完成时可先保存草稿，下次继续编辑。') }}</p>
        <UiCollapsible :unmount-on-hide="false" v-if="form.excerpt" class="source-note-excerpt">
          <template #default="{ open }"
            ><UiButton type="button" variant="ghost" :aria-expanded="open">
              {{ t('原文摘录') }} ·
              {{ library.sources.find((source) => source.id === form.excerpt?.sourceId)?.title }}
            </UiButton></template
          ><template #content>
            <blockquote>{{ form.excerpt.quote }}</blockquote>
          </template></UiCollapsible
        >
        <section class="note-meta-panel">
          <div class="note-metadata">
            <div class="form-field">
              <label for="note-type">{{ t('笔记类型') }}</label>
              <UiSelect
                :items="[
                  ...Object.entries(noteTypes).map(([key, label]) => ({
                    label: t(label),
                    value: key,
                    disabled: !!(key === 'plugin' && (draft || !pluginChoices.length)),
                  })),
                ]"
                id="note-type"
                v-model="form.type"
              ></UiSelect>
            </div>
            <div class="form-field">
              <label for="card-deck">{{ t('所属卡组') }}</label>
              <UiSelect
                :items="[...library.decks.map((deck) => ({ label: deck.name, value: deck.id }))]"
                id="card-deck"
                name="deckId"
                v-model="form.deckId"
                required
              ></UiSelect>
            </div>
            <div v-if="form.type !== 'plugin'" class="form-field">
              <label for="note-format">{{ t('内容格式') }}</label>
              <UiSelect
                :items="[
                  { label: t('Markdown / 数学公式'), value: 'markdown' },
                  { label: t('纯文本'), value: 'plain' },
                ]"
                id="note-format"
                v-model="form.format"
              ></UiSelect>
            </div>
            <div v-else class="form-field">
              <label for="question-plugin">{{ t('题目插件') }}</label>
              <UiSelect
                :items="[
                  ...(!selectedPlugin
                    ? [{ label: selectedPluginId ?? '', value: selectedPluginId ?? '' }]
                    : []),
                  ...pluginChoices.map((plugin) => ({ label: t(plugin.label), value: plugin.id })),
                ]"
                id="question-plugin"
                v-model="selectedPluginId"
                @change="form.plugin = undefined"
              ></UiSelect>
            </div>
          </div>
          <div class="note-meta-subrow">
            <StudyPriorityField
              id="note-study-priority"
              v-model="form.studyPriority"
              :inherited-value="inheritedPriority.value"
              :inherited-from="inheritedPriority.from"
              :disabled="busy"
            />
          </div>
          <div v-if="form.type !== 'plugin'" class="editor-hints">
            <p class="form-note">
              {{
                form.format === 'markdown'
                  ? t('支持 Markdown 和数学公式，图片可直接粘贴到输入框。')
                  : t('图片可直接粘贴到输入框。')
              }}
            </p>
            <UiButton
              variant="ghost"
              v-for="plugin in !draft ? pluginChoices.filter((entry) => entry.createLabel) : []"
              :key="plugin.id"
              type="button"
              class="plugin-shortcut"
              @click="selectQuestionPlugin(plugin.id)"
            >
              {{ t(plugin.createLabel!) }}
            </UiButton>
          </div>
        </section>
        <component
          v-if="form.type === 'plugin' && selectedPlugin?.editor"
          :is="selectedPlugin.editor"
          :key="savedCount"
          :model-value="form"
          @update:model-value="Object.assign(form, $event)"
        />
        <p v-if="form.type === 'plugin' && !selectedPlugin" class="import-warning" role="status">
          {{ t('请先在插件页面启用对应插件，再编辑或保存题目。') }}
        </p>
        <div class="note-sides" :class="{ 'single-side': form.type === 'plugin' }">
          <section v-if="form.type !== 'plugin'" class="note-side">
            <div class="note-side-heading">
              <label for="card-front">{{ t('正面 · 问题') }}</label>
              <div class="note-side-tools">
                <span v-if="form.front.length" class="note-char-count">{{
                  t('{count} 字', { count: form.front.length })
                }}</span>
                <UiButton
                  variant="ghost"
                  type="button"
                  class="cloze-button"
                  :aria-label="t('选中文字挖空 · Ctrl / ⌘ + Shift + C')"
                  :title="t('选中文字挖空 · Ctrl / ⌘ + Shift + C')"
                  @mousedown.prevent
                  @click="addCloze"
                >
                  {{ t('挖空') }}
                </UiButton>
              </div>
            </div>
            <UiTextarea
              id="card-front"
              ref="frontInput"
              v-model="form.front"
              @paste="paste($event, 'frontMedia')"
              required
              maxlength="10000"
              rows="6"
              autofocus
              :placeholder="
                form.type === 'cloze' ? t('法国的首都是 {{c1::巴黎::城市}}。') : t('输入问题')
              "
            />
            <p
              v-if="form.type === 'cloze'"
              class="form-note"
              v-text="
                t(
                  '将要记住的内容写在 {{c1::答案}} 中，也可写成 {{c1::答案::提示}}。显示答案时会自动还原；同编号一起隐藏，不同编号各生成一张卡片。',
                )
              "
            />
            <MediaAttachments
              :label="t('正面图片 / 音频')"
              :ids="form.frontMedia"
              :media="media"
              :get-media="getMedia"
              @attach="attachFiles($event, 'frontMedia')"
              @remove="remove($event, 'frontMedia')"
            />
          </section>
          <section class="note-side">
            <div class="note-side-heading">
              <label for="card-back"
                >{{
                  t(
                    form.type === 'plugin'
                      ? '解题笔记'
                      : form.type === 'cloze'
                        ? '补充说明'
                        : '背面 · 答案',
                  )
                }}<span v-if="form.type === 'cloze' || form.type === 'plugin'" class="optional">{{
                  t('可选')
                }}</span></label
              >
              <span v-if="form.back.length" class="note-char-count">{{
                t('{count} 字', { count: form.back.length })
              }}</span>
            </div>
            <UiTextarea
              id="card-back"
              v-model="form.back"
              @paste="paste($event, 'backMedia')"
              :required="form.type !== 'cloze' && form.type !== 'plugin'"
              maxlength="10000"
              rows="6"
              :placeholder="
                t(
                  form.type === 'cloze'
                    ? '答案来自正面的挖空内容，这里可留空。'
                    : '输入答案或补充说明',
                )
              "
            />
            <MediaAttachments
              :label="t('背面图片 / 音频')"
              :ids="form.backMedia"
              :media="media"
              :get-media="getMedia"
              @attach="attachFiles($event, 'backMedia')"
              @remove="remove($event, 'backMedia')"
            />
          </section>
        </div>
        <p class="form-note attachment-hint">{{ t('每面最多 8 个附件，每个不超过 10 MB。') }}</p>
        <div class="form-field note-tags">
          <label for="card-tags"
            >{{ t('标签') }}<span class="optional">{{ t('可选，用逗号分隔') }}</span></label
          >
          <UiInput
            id="card-tags"
            v-model="tagsText"
            maxlength="820"
            :placeholder="t('英语, 常用词')"
          />
        </div>
        <UiCollapsible :unmount-on-hide="false" v-if="form.type !== 'plugin'" class="note-preview">
          <template #default="{ open }"
            ><UiButton type="button" variant="ghost" :aria-expanded="open">
              {{ t('将生成 {p0} 张卡片 · 预览', { p0: generated.length }) }}
            </UiButton></template
          ><template #content>
            <article v-for="card in previews" :key="card.variant">
              <CardContent :text="card.front" :format="card.format" />
              <MediaList :ids="card.frontMedia" :media="media" :get-media="getMedia" />
              <hr />
              <CardContent :text="card.back" :format="card.format" />
              <MediaList :ids="card.backMedia" :media="media" :get-media="getMedia" />
            </article> </template
        ></UiCollapsible>
        <label v-if="removed.length" class="check-line import-warning">
          <UiCheckbox name="confirm-removed-cards" v-model="allowRemove" required />{{
            t('确认让不再生成的 {p0} 张卡片暂不复习，记录保留，重新添加后恢复。', {
              p0: removed.length,
            })
          }}
        </label>
      </div>
      <div v-if="confirmDiscard" class="editor-discard-guard" role="alert">
        <span>{{ t('当前卡片有未保存的编辑内容，确定放弃并关闭吗？') }}</span>
        <div class="editor-discard-actions">
          <UiButton variant="secondary" type="button" @click="confirmDiscard = false">
            {{ t('继续编辑') }}
          </UiButton>
          <UiButton variant="danger" type="button" @click="emit('close')">
            {{ t('放弃并关闭') }}
          </UiButton>
        </div>
      </div>
      <div v-else-if="outsideHint" class="editor-outside-hint" role="status">
        {{ t('已开启防误触，点击空白处不会关闭编辑弹窗。') }}
      </div>
      <div class="form-actions editor-actions">
        <UiButton
          variant="secondary"
          v-if="saveDraft"
          type="button"
          :disabled="busy"
          @click="keepDraft"
        >
          {{ t('保存草稿') }}
        </UiButton>
        <UiButton
          variant="secondary"
          v-if="!note && !initial?.excerpt"
          type="button"
          class="save-continue"
          :disabled="busy"
          @click="save(true)"
        >
          {{ t('保存并继续') }}
        </UiButton>
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy"
          @click="requestClose('cancel')"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy">
          {{ busy ? t('保存中…') : t(draft ? '确认并保存卡片' : '保存卡片') }}
        </UiButton>
      </div>
    </fieldset>
  </form>
</template>
