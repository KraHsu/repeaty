<script setup lang="ts">
import { matchesInputShortcut, useOptionalInputCommands } from '../input/controller'
import { UiSelect, UiButton, UiTextarea, UiInput, UiCheckbox, UiCollapsible } from './ui'
import { t, msg, LocalizedError, type DisplayMessage } from '../i18n'
import {
  Bold,
  Italic,
  Strikethrough,
  Heading2,
  Code,
  SquareCode,
  List,
  ListOrdered,
  Quote,
  Link2,
  Sigma,
  Rows2,
  Columns2,
} from '@lucide/vue'
import {
  applyMarkdownAction,
  continueMarkdownList,
  matchMarkdownShortcut,
  type MarkdownFormatAction,
} from '../core/markdown-edit'
import { useOptionalNotifications } from '../notifications'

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
onUnmounted(releasePluginRuntime)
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
const backInput = ref<{ textareaRef?: HTMLTextAreaElement }>()
const activeSide = shallowRef<'front' | 'back'>('front')
const stackedLayout = shallowRef(false)
const notifications = useOptionalNotifications()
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
defineExpose({
  requestClose,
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
function notifyEditor(
  message: DisplayMessage,
  level: 'info' | 'warning' | 'error' = 'warning',
  title?: DisplayMessage,
) {
  if (notifications) {
    error.value = ''
    notifications.notify(message, level, 'note-editor', {
      title,
      skipLog: true,
      autoDismissMs: level === 'error' ? undefined : 4500,
    })
  } else {
    error.value = message
  }
}
async function formatMarkdown(action: MarkdownFormatAction, explicitSide?: 'front' | 'back') {
  if (props.busy || form.format !== 'markdown') return
  const side = explicitSide ?? (form.type === 'plugin' ? 'back' : activeSide.value)
  const textarea = side === 'front' ? frontInput.value?.textareaRef : backInput.value?.textareaRef
  if (!textarea) return
  const start = textarea.selectionStart ?? form[side].length
  const end = textarea.selectionEnd ?? form[side].length
  const result = applyMarkdownAction(form[side], start, end, action)
  if (!result) {
    notifyEditor(msg('内容超过 10000 字。'), 'warning', '无法插入格式')
    return
  }
  form[side] = result.text
  error.value = ''
  await nextTick()
  textarea.focus()
  textarea.setSelectionRange(result.selectionStart, result.selectionEnd)
}
const markdownToolbar = [
  { action: 'bold', icon: Bold, label: '加粗 · Ctrl / ⌘ + B' },
  { action: 'italic', icon: Italic, label: '斜体 · Ctrl / ⌘ + I' },
  { action: 'strike', icon: Strikethrough, label: '删除线 · Ctrl / ⌘ + Shift + X' },
  { action: 'heading', icon: Heading2, label: '二级标题 · Ctrl / ⌘ + Shift + H' },
  { action: 'code', icon: Code, label: '行内代码 · Ctrl / ⌘ + E' },
  { action: 'codeblock', icon: SquareCode, label: '代码块 · Ctrl / ⌘ + Alt + C' },
  { action: 'ul', icon: List, label: '无序列表 · Ctrl / ⌘ + Shift + 8' },
  { action: 'ol', icon: ListOrdered, label: '有序列表 · Ctrl / ⌘ + Shift + 7' },
  { action: 'quote', icon: Quote, label: '引用 · Ctrl / ⌘ + Shift + 9' },
  { action: 'link', icon: Link2, label: '链接 · Ctrl / ⌘ + K' },
  { action: 'math', icon: Sigma, label: '数学公式 · Ctrl / ⌘ + Shift + M' },
] as const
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
    notifyEditor(issue as Error, 'warning', '附件超出限制')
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
    notifyEditor(issue as Error, 'warning', '无法插入挖空')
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
  } else if (
    form.format === 'markdown' &&
    (event.target === frontInput.value?.textareaRef ||
      event.target === backInput.value?.textareaRef)
  ) {
    const side = event.target === frontInput.value?.textareaRef ? 'front' : 'back'
    const markdownAction = matchMarkdownShortcut(event)
    if (markdownAction) {
      event.preventDefault()
      void formatMarkdown(markdownAction, side)
      return
    }
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const textarea = event.target as HTMLTextAreaElement
      const continued = continueMarkdownList(
        form[side],
        textarea.selectionStart,
        textarea.selectionEnd,
      )
      if (continued) {
        event.preventDefault()
        form[side] = continued.text
        void nextTick(() => {
          textarea.focus()
          textarea.setSelectionRange(continued.selectionStart, continued.selectionEnd)
        })
      }
    }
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
    notifyEditor('请先在插件页面启用对应插件，再编辑或保存题目。', 'warning', '插件未启用')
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
    notifyEditor('最多 20 个标签，每个不超过 40 字。', 'warning', '无法保存卡片')
    return
  }
  if (!generated.value.length) {
    notifyEditor('请检查挖空格式，例如 {{c1::巴黎::城市}}。', 'warning', '无法保存卡片')
    return
  }
  if (form.type === 'plugin' && !form.plugin) {
    notifyEditor(
      '读取题目后再保存。题面会保存在本地，提交判题需要联网。',
      'warning',
      '无法保存卡片',
    )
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
      notifyEditor(msg('已保存 {p0} 条笔记。', { p0: savedCount.value }), 'info', '卡片已保存')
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
    notifyEditor('最多 20 个标签，每个不超过 40 字。', 'warning', '无法保存卡片')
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
        <p v-if="error && !notifications" class="import-warning" role="alert">{{ t(error) }}</p>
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
            <StudyPriorityField
              id="note-study-priority"
              compact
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
        <div
          v-if="form.type !== 'plugin' || form.format === 'markdown'"
          class="editor-toolbar"
          role="toolbar"
          :aria-label="t('Markdown 格式工具栏')"
        >
          <div v-if="form.format === 'markdown'" class="editor-md-tools">
            <UiButton
              v-for="item in markdownToolbar"
              :key="item.action"
              variant="ghost"
              icon
              type="button"
              class="editor-md-button"
              :aria-label="t(item.label)"
              :title="t(item.label)"
              @mousedown.prevent
              @click="formatMarkdown(item.action)"
            >
              <component :is="item.icon" :size="15" aria-hidden="true" />
            </UiButton>
          </div>
          <UiButton
            v-if="form.type !== 'plugin'"
            variant="ghost"
            type="button"
            class="editor-layout-toggle"
            :aria-pressed="stackedLayout"
            :title="t(stackedLayout ? '恢复左右并排输入' : '展开为上下排列便于长文输入')"
            @click="stackedLayout = !stackedLayout"
          >
            <component :is="stackedLayout ? Columns2 : Rows2" :size="15" aria-hidden="true" />
            <span>{{ t(stackedLayout ? '左右并排' : '展开上下排布') }}</span>
          </UiButton>
        </div>
        <div
          class="note-sides"
          :class="{ 'single-side': form.type === 'plugin', stacked: stackedLayout }"
        >
          <section v-if="form.type !== 'plugin'" class="note-side" @focusin="activeSide = 'front'">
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
              @focus="activeSide = 'front'"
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
          <section class="note-side" @focusin="activeSide = 'back'">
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
              ref="backInput"
              v-model="form.back"
              @focus="activeSide = 'back'"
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
