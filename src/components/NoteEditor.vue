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
  Undo2,
  Redo2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  Info,
} from '@lucide/vue'
import {
  applyMarkdownAction,
  continueMarkdownList,
  matchMarkdownShortcut,
  type MarkdownFormatAction,
} from '../core/markdown-edit'
import { matchTextHistoryShortcut, useTextHistory } from '../composables/useTextHistory'
import { useOptionalNotifications } from '../notifications'

import {
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  shallowRef,
  toRaw,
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
  submit: (
    input: NoteInput,
    uploads: MediaUpload[],
    allowRemove: boolean,
    targetNoteId?: string,
  ) => Promise<boolean | string>
}>()
const emit = defineEmits<{
  close: []
}>()
interface EditorDraftState {
  deckId: string
  type: NoteInput['type']
  format: NoteInput['format']
  plugin: NoteInput['plugin']
  front: string
  back: string
  tagsText: string
  frontMedia: string[]
  backMedia: string[]
  studyPriority: NoteInput['studyPriority']
  uploads: MediaUpload[]
  selectedPluginId: string | undefined
}
const editor = ref<HTMLFormElement>()
const frontInput = ref<{ textareaRef?: HTMLTextAreaElement }>()
const backInput = ref<{ textareaRef?: HTMLTextAreaElement }>()
const activeSide = shallowRef<'front' | 'back'>('front')
const stackedLayout = shallowRef(false)
const mobileNoteTypes = [
  { value: 'basic', label: noteTypes.basic },
  { value: 'reversed', label: noteTypes.reversed },
  { value: 'cloze', label: noteTypes.cloze },
] as const
function detectMobileSheet() {
  if (typeof window === 'undefined') return false
  if (typeof document !== 'undefined' && document.querySelector('.app-layout.desktop-window'))
    return false
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 720px)').matches
    : window.innerWidth <= 720
}
const isMobileSheet = shallowRef(detectMobileSheet())
const initialNoteType = props.note?.type ?? props.initial?.type ?? 'basic'
const initialFormat = props.note?.format ?? props.initial?.format ?? 'markdown'
const initialPriority = props.note?.studyPriority ?? props.initial?.studyPriority
const mobileMoreOpen = shallowRef(initialNoteType === 'plugin')
const desktopMoreOpen = shallowRef(
  initialNoteType !== 'basic' || initialFormat !== 'markdown' || initialPriority !== undefined,
)
const keyboardInset = shallowRef(0)
let mobileMediaQuery: MediaQueryList | undefined
function updateMobileSheet() {
  isMobileSheet.value = detectMobileSheet()
}
function updateKeyboardInset() {
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null
  if (!viewport) {
    keyboardInset.value = 0
    return
  }
  const inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop))
  keyboardInset.value = inset > 60 ? inset : 0
}
onMounted(() => {
  updateMobileSheet()
  if (typeof window !== 'undefined') {
    if (typeof window.matchMedia === 'function') {
      mobileMediaQuery = window.matchMedia('(max-width: 720px)')
      mobileMediaQuery.addEventListener('change', updateMobileSheet)
    }
    window.addEventListener('resize', updateMobileSheet)
  }
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null
  if (!viewport) return
  updateKeyboardInset()
  viewport.addEventListener('resize', updateKeyboardInset)
  viewport.addEventListener('scroll', updateKeyboardInset)
})
let alive = true
onUnmounted(() => {
  alive = false
  mobileMediaQuery?.removeEventListener('change', updateMobileSheet)
  if (typeof window !== 'undefined') window.removeEventListener('resize', updateMobileSheet)
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null
  if (!viewport) return
  viewport.removeEventListener('resize', updateKeyboardInset)
  viewport.removeEventListener('scroll', updateKeyboardInset)
})
const notifications = useOptionalNotifications()
const submitting = shallowRef(false)
const isLocked = computed(() => props.busy || submitting.value)
const savedCount = ref(0)
const continuousMode = computed(() => !props.note && !props.initial?.excerpt && !props.draft)
const sessionNoteIds = ref<string[]>([])
const sessionIndex = shallowRef(0)
const pendingDraft = shallowRef<EditorDraftState | null>(null)
const activeSessionNoteId = computed(() =>
  continuousMode.value && sessionIndex.value < sessionNoteIds.value.length
    ? sessionNoteIds.value[sessionIndex.value]
    : undefined,
)
const isReviewingSessionNote = computed(() => Boolean(activeSessionNoteId.value))
const activeNoteId = computed(() => props.note?.id ?? activeSessionNoteId.value)
function unwrapReactive(value: unknown): unknown {
  const raw = toRaw(value)
  if (Array.isArray(raw)) return raw.map(unwrapReactive)
  if (raw && typeof raw === 'object') {
    const proto = Object.getPrototypeOf(raw)
    if (proto === Object.prototype || proto === null) {
      return Object.fromEntries(
        Object.entries(raw).map(([key, entry]) => [key, unwrapReactive(entry)]),
      )
    }
  }
  return raw
}
function clonePlain<T>(value: T): T {
  return structuredClone(unwrapReactive(value)) as T
}
const form = reactive<NoteInput>({
  deckId:
    props.note?.deckId ?? props.initial?.deckId ?? props.deckId ?? props.library.decks[0]?.id ?? '',
  type: props.note?.type ?? props.initial?.type ?? 'basic',
  format: props.note?.format ?? props.initial?.format ?? 'markdown',
  plugin: props.note?.plugin ? clonePlain(props.note.plugin) : undefined,
  excerpt: props.note?.excerpt ?? props.initial?.excerpt,
  front: props.note?.front ?? props.initial?.front ?? '',
  back: props.note?.back ?? props.initial?.back ?? '',
  tags: [...(props.note?.tags ?? props.initial?.tags ?? [])],
  frontMedia: [...(props.note?.frontMedia ?? props.initial?.frontMedia ?? [])],
  backMedia: [...(props.note?.backMedia ?? props.initial?.backMedia ?? [])],
  studyPriority: props.note?.studyPriority ?? props.initial?.studyPriority,
})
const frontHistory = useTextHistory({
  element: () => frontInput.value?.textareaRef,
  get: () => form.front,
  set: (value) => {
    form.front = value
  },
})
const backHistory = useTextHistory({
  element: () => backInput.value?.textareaRef,
  get: () => form.back,
  set: (value) => {
    form.back = value
  },
})
const activeHistory = computed(() =>
  form.type === 'plugin' || activeSide.value === 'back' ? backHistory : frontHistory,
)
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
const desktopMoreSummary = computed(() => {
  const parts = [t(noteTypes[form.type])]
  if (form.type !== 'plugin') {
    parts.push(t(form.format === 'markdown' ? 'Markdown / 数学公式' : '纯文本'))
  } else if (selectedPlugin.value) {
    parts.push(t(selectedPlugin.value.label))
  }
  return parts.join(' · ')
})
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
const newCardBaseline = shallowRef(baseline.value)
const isDirty = computed(() => formSnapshot() !== baseline.value)
const hasPendingDraftEdits = computed(
  () =>
    pendingDraft.value !== null &&
    Boolean(
      pendingDraft.value.front.trim() ||
      pendingDraft.value.back.trim() ||
      pendingDraft.value.frontMedia.length ||
      pendingDraft.value.backMedia.length ||
      pendingDraft.value.plugin,
    ),
)
const hasUnsavedChanges = computed(() => isDirty.value || hasPendingDraftEdits.value)
watch(
  () => form.type,
  (type) => {
    if (type === 'plugin') {
      mobileMoreOpen.value = true
      desktopMoreOpen.value = true
    }
  },
)
watch(
  () => formSnapshot(),
  () => {
    if (confirmDiscard.value) confirmDiscard.value = false
  },
)
watch(
  () => props.library.notes,
  (notes) => {
    if (!sessionNoteIds.value.length) return
    const existingIds = new Set(notes.map((entry) => entry.id))
    const currentId = activeSessionNoteId.value
    const nextIds = sessionNoteIds.value.filter((id) => existingIds.has(id))
    if (nextIds.length === sessionNoteIds.value.length) return
    sessionNoteIds.value = nextIds
    if (currentId) {
      const nextIndex = nextIds.indexOf(currentId)
      if (nextIndex >= 0) {
        sessionIndex.value = nextIndex
      } else {
        sessionIndex.value = nextIds.length
        restoreNewCardSlot()
      }
    } else {
      sessionIndex.value = nextIds.length
    }
  },
)
function captureNewCardDraft(): EditorDraftState {
  return {
    deckId: form.deckId,
    type: form.type,
    format: form.format,
    plugin: form.plugin ? clonePlain(form.plugin) : undefined,
    front: form.front,
    back: form.back,
    tagsText: tagsText.value,
    frontMedia: [...form.frontMedia],
    backMedia: [...form.backMedia],
    studyPriority: form.studyPriority,
    uploads: [...uploads.value],
    selectedPluginId: selectedPluginId.value,
  }
}
function loadNoteIntoForm(target: Note) {
  form.deckId = target.deckId
  form.type = target.type
  form.format = target.format
  form.plugin = target.plugin ? clonePlain(target.plugin) : undefined
  form.excerpt = target.excerpt
  form.front = target.front
  form.back = target.back
  form.tags = [...target.tags]
  form.frontMedia = [...target.frontMedia]
  form.backMedia = [...target.backMedia]
  form.studyPriority = target.studyPriority
  selectedPluginId.value = target.plugin?.id ?? pluginChoices.value[0]?.id
  tagsText.value = target.tags.join(', ')
  uploads.value = []
  allowRemove.value = false
  confirmDiscard.value = false
  error.value = ''
  baseline.value = formSnapshot()
  frontHistory.reset(form.front)
  backHistory.reset(form.back)
}
function restoreNewCardSlot(resetBlank = false) {
  if (!resetBlank && pendingDraft.value) {
    const draftState = pendingDraft.value
    form.deckId = draftState.deckId
    form.type = draftState.type
    form.format = draftState.format
    form.plugin = draftState.plugin ? clonePlain(draftState.plugin) : undefined
    form.excerpt = undefined
    form.front = draftState.front
    form.back = draftState.back
    form.tags = []
    form.frontMedia = [...draftState.frontMedia]
    form.backMedia = [...draftState.backMedia]
    form.studyPriority = draftState.studyPriority
    selectedPluginId.value = draftState.selectedPluginId
    tagsText.value = draftState.tagsText
    uploads.value = [...draftState.uploads]
    pendingDraft.value = null
    allowRemove.value = false
    confirmDiscard.value = false
    error.value = ''
    baseline.value = newCardBaseline.value
  } else {
    pendingDraft.value = null
    form.plugin = undefined
    form.excerpt = undefined
    form.front = ''
    form.back = ''
    form.frontMedia = []
    form.backMedia = []
    uploads.value = []
    allowRemove.value = false
    confirmDiscard.value = false
    error.value = ''
    const snapshot = formSnapshot()
    baseline.value = snapshot
    newCardBaseline.value = snapshot
  }
  frontHistory.reset(form.front)
  backHistory.reset(form.back)
}
async function navigateSession(step: -1 | 1) {
  if (isLocked.value || !continuousMode.value || !sessionNoteIds.value.length) return
  const nextIndex = sessionIndex.value + step
  if (nextIndex < 0 || nextIndex > sessionNoteIds.value.length) return
  if (isReviewingSessionNote.value && isDirty.value) {
    notifyEditor('当前卡片有未保存的修改，请先保存后再切换。', 'warning', '有未保存的修改')
    return
  }
  if (!isReviewingSessionNote.value) {
    pendingDraft.value = captureNewCardDraft()
  }
  sessionIndex.value = nextIndex
  if (nextIndex === sessionNoteIds.value.length) {
    restoreNewCardSlot()
  } else {
    const targetId = sessionNoteIds.value[nextIndex]
    const target = props.library.notes.find((entry) => entry.id === targetId)
    if (!target) {
      sessionIndex.value = sessionNoteIds.value.length
      restoreNewCardSlot()
    } else {
      loadNoteIntoForm(target)
    }
  }
  await nextTick()
  if (!alive) return
  if (form.type === 'plugin') backInput.value?.textareaRef?.focus()
  else frontInput.value?.textareaRef?.focus()
}
// Cancel, Escape, the X button and protected backdrop attempts share one guard:
// unsaved edits always ask before they are discarded.
function requestClose(_source: 'close-button' | 'escape' | 'cancel' = 'close-button') {
  if (isLocked.value) return
  if (!hasUnsavedChanges.value) {
    confirmDiscard.value = false
    emit('close')
    return
  }
  confirmDiscard.value = true
}
defineExpose({
  requestClose,
  isDirty: hasUnsavedChanges,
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
    (card) => card.noteId === activeNoteId.value && !generated.value.includes(card.variant),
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
  if (isLocked.value || form.format !== 'markdown') return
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
  ;(side === 'front' ? frontHistory : backHistory).record(
    result.text,
    result.selectionStart,
    result.selectionEnd,
    { start, end },
  )
  form[side] = result.text
  error.value = ''
  await nextTick()
  if (!alive) return
  textarea.focus()
  textarea.setSelectionRange(result.selectionStart, result.selectionEnd)
}
function runTextHistory(action: 'undo' | 'redo', explicitSide?: 'front' | 'back') {
  if (isLocked.value) return
  const side = explicitSide ?? (form.type === 'plugin' ? 'back' : activeSide.value)
  const history = side === 'front' ? frontHistory : backHistory
  if (action === 'undo') history.undo()
  else history.redo()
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
  if (isLocked.value) return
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
  if (isLocked.value || !frontInput.value?.textareaRef) return
  try {
    const start = frontInput.value.textareaRef.selectionStart
    const end = frontInput.value.textareaRef.selectionEnd
    const result = insertCloze(form.front, start, end)
    frontHistory.record(result.text, result.cursor, result.cursor, { start, end })
    form.front = result.text
    form.type = 'cloze'
    error.value = ''
    await nextTick()
    if (!alive) return
    const target = frontInput.value?.textareaRef
    target?.focus()
    target?.setSelectionRange(result.cursor, result.cursor)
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
const isMacPlatform =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)
const modKeyLabel = isMacPlatform ? '⌘' : 'Ctrl'
const saveShortcutLabel = computed(() => {
  const bound = inputCommands?.bindings('editor.save')
  if (bound?.length) return bound[0]!.replace(/\bMod\b/g, modKeyLabel)
  return `${modKeyLabel}+Enter`
})
const saveAndCloseShortcutLabel = computed(() => `${modKeyLabel}+Shift+Enter`)
function shortcut(event: KeyboardEvent) {
  // Enter/Shift+C while an IME composition is open belongs to the IME, not to the form.
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
  const isFront = event.target === frontInput.value?.textareaRef
  const isBack = event.target === backInput.value?.textareaRef
  if (isFront || isBack) {
    const historyAction = matchTextHistoryShortcut(event)
    if (historyAction) {
      event.preventDefault()
      runTextHistory(historyAction, isFront ? 'front' : 'back')
      return
    }
  }
  if (event.repeat) return
  if (matchesInputShortcut(inputCommands, 'editor.cloze', event) && isFront) {
    event.preventDefault()
    void addCloze()
  } else if (
    continuousMode.value &&
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key === 'Enter'
  ) {
    event.preventDefault()
    void save(false)
  } else if (matchesInputShortcut(inputCommands, 'editor.save', event)) {
    event.preventDefault()
    void save(continuousMode.value)
  } else if (form.format === 'markdown' && (isFront || isBack)) {
    const side = isFront ? 'front' : 'back'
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
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const continued = continueMarkdownList(form[side], start, end)
      if (continued) {
        event.preventDefault()
        ;(side === 'front' ? frontHistory : backHistory).record(
          continued.text,
          continued.selectionStart,
          continued.selectionEnd,
          { start, end },
        )
        form[side] = continued.text
        void nextTick(() => {
          if (!alive) return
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
  if (isLocked.value || !editor.value?.reportValidity()) return
  if (removed.value.length && !allowRemove.value) return
  error.value = ''
  if (form.type === 'plugin' && (!selectedPlugin.value || (form.plugin && !canReviewCard(form)))) {
    notifyEditor('请先在插件页面启用对应插件，再编辑或保存题目。', 'warning', '插件未启用')
    return
  }
  if (
    form.type !== 'plugin' &&
    !form.front.trim() &&
    (form.type === 'cloze' || !form.frontMedia.length)
  ) {
    notifyEditor('请填写问题内容或添加正面附件。', 'warning', '无法保存卡片')
    frontInput.value?.textareaRef?.focus()
    return
  }
  if (
    form.type !== 'cloze' &&
    form.type !== 'plugin' &&
    !form.back.trim() &&
    !form.backMedia.length
  ) {
    notifyEditor('请填写答案内容或添加背面附件。', 'warning', '无法保存卡片')
    backInput.value?.textareaRef?.focus()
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
  const targetNoteId = activeSessionNoteId.value
  submitting.value = true
  try {
    const result = await props.submit(
      { ...form, plugin: form.type === 'plugin' ? form.plugin : undefined, tags },
      uploads.value,
      allowRemove.value,
      targetNoteId,
    )
    if (result) {
      if (targetNoteId && continuousMode.value) {
        const updatedIndex = sessionIndex.value + 1
        uploads.value = []
        allowRemove.value = false
        confirmDiscard.value = false
        baseline.value = formSnapshot()
        if (continueAdding) {
          sessionIndex.value = sessionNoteIds.value.length
          restoreNewCardSlot()
          notifyEditor(
            msg('已保存对第 {p0} 张卡片的修改。', { p0: updatedIndex }),
            'info',
            '卡片已保存',
          )
          await nextTick()
          if (!alive) return
          if (form.type === 'plugin') backInput.value?.textareaRef?.focus()
          else frontInput.value?.textareaRef?.focus()
        } else {
          notifyEditor(
            msg('已保存对第 {p0} 张卡片的修改。', { p0: updatedIndex }),
            'info',
            '卡片已保存',
          )
        }
        return
      }
      if (continueAdding && !props.note) {
        savedCount.value++
        if (continuousMode.value && typeof result === 'string') {
          sessionNoteIds.value = [...sessionNoteIds.value, result]
          sessionIndex.value = sessionNoteIds.value.length
        }
        restoreNewCardSlot(true)
        notifyEditor(msg('已保存 {p0} 条笔记。', { p0: savedCount.value }), 'info', '卡片已保存')
        await nextTick()
        if (!alive) return
        frontInput.value?.textareaRef?.focus()
      } else emit('close')
    }
  } finally {
    submitting.value = false
  }
}
async function keepDraft() {
  if (isLocked.value || !props.saveDraft) return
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
  submitting.value = true
  try {
    if (await props.saveDraft({ ...form, tags }, uploads.value)) emit('close')
  } finally {
    submitting.value = false
  }
}
</script>
<template>
  <form
    ref="editor"
    class="editor-form note-editor"
    :style="keyboardInset ? { '--editor-kb-offset': `${keyboardInset}px` } : undefined"
    @submit.prevent="save(false)"
    @keydown="shortcut"
  >
    <fieldset class="editor-fields note-fields" :disabled="isLocked">
      <div
        v-if="continuousMode"
        class="editor-session-bar"
        role="navigation"
        :aria-label="t('连续添加卡片导航')"
      >
        <UiButton
          variant="ghost"
          type="button"
          class="editor-session-nav"
          :disabled="isLocked || sessionIndex <= 0"
          @click="navigateSession(-1)"
        >
          <ChevronLeft :size="15" aria-hidden="true" />
          <span>{{ t('上一张') }}</span>
        </UiButton>
        <span class="editor-session-status" :class="{ 'is-revisiting': isReviewingSessionNote }">
          {{
            isReviewingSessionNote
              ? t('本次第 {current} / {total} 张', {
                  current: sessionIndex + 1,
                  total: sessionNoteIds.length,
                })
              : t('新建卡片 · 本次已添加 {count} 张', { count: sessionNoteIds.length })
          }}
        </span>
        <UiButton
          variant="ghost"
          type="button"
          class="editor-session-nav"
          :disabled="isLocked || sessionIndex >= sessionNoteIds.length"
          :title="
            sessionIndex === sessionNoteIds.length - 1 ? t('下一张 · 返回新建卡片') : t('下一张')
          "
          @click="navigateSession(1)"
        >
          <span>{{ t('下一张') }}</span>
          <ChevronRight :size="15" aria-hidden="true" />
        </UiButton>
      </div>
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
        <section class="note-meta-panel" :class="{ 'mobile-more-open': mobileMoreOpen }">
          <div v-if="!isMobileSheet" class="note-meta-desktop">
            <div class="form-field note-field-deck">
              <label for="card-deck">{{ t('所属卡组') }}</label>
              <UiSelect
                :items="[...library.decks.map((deck) => ({ label: deck.name, value: deck.id }))]"
                id="card-deck"
                name="deckId"
                v-model="form.deckId"
                required
              ></UiSelect>
            </div>
            <UiCollapsible
              v-model:open="desktopMoreOpen"
              :unmount-on-hide="false"
              class="note-desktop-more"
            >
              <template #default="{ open }">
                <UiButton
                  variant="ghost"
                  type="button"
                  class="note-desktop-more-trigger"
                  :aria-expanded="open"
                >
                  <SlidersHorizontal :size="14" aria-hidden="true" />
                  <span>{{ t('更多选项') }}</span>
                  <span class="note-desktop-more-summary">{{ desktopMoreSummary }}</span>
                  <ChevronUp v-if="open" :size="14" aria-hidden="true" />
                  <ChevronDown v-else :size="14" aria-hidden="true" />
                </UiButton>
              </template>
              <template #content>
                <div class="note-desktop-more-body">
                  <div class="note-metadata note-metadata-secondary">
                    <div class="form-field note-field-type">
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
                    <div v-if="form.type !== 'plugin'" class="form-field note-field-format">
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
                    <div v-else class="form-field note-field-plugin">
                      <label for="question-plugin">{{ t('题目插件') }}</label>
                      <UiSelect
                        :items="[
                          ...(!selectedPlugin
                            ? [{ label: selectedPluginId ?? '', value: selectedPluginId ?? '' }]
                            : []),
                          ...pluginChoices.map((plugin) => ({
                            label: t(plugin.label),
                            value: plugin.id,
                          })),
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
                      v-for="plugin in !draft
                        ? pluginChoices.filter((entry) => entry.createLabel)
                        : []"
                      :key="plugin.id"
                      type="button"
                      class="plugin-shortcut"
                      @click="selectQuestionPlugin(plugin.id)"
                    >
                      {{ t(plugin.createLabel!) }}
                    </UiButton>
                  </div>
                </div>
              </template>
            </UiCollapsible>
          </div>
          <template v-else>
            <div class="note-metadata">
              <div class="form-field note-field-deck">
                <label for="card-deck">{{ t('所属卡组') }}</label>
                <UiSelect
                  :items="[...library.decks.map((deck) => ({ label: deck.name, value: deck.id }))]"
                  id="card-deck"
                  name="deckId"
                  v-model="form.deckId"
                  required
                ></UiSelect>
              </div>
              <div v-if="form.type !== 'plugin'" class="form-field note-field-format">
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
              <div v-else class="form-field note-field-plugin">
                <label for="question-plugin">{{ t('题目插件') }}</label>
                <UiSelect
                  :items="[
                    ...(!selectedPlugin
                      ? [{ label: selectedPluginId ?? '', value: selectedPluginId ?? '' }]
                      : []),
                    ...pluginChoices.map((plugin) => ({
                      label: t(plugin.label),
                      value: plugin.id,
                    })),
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
            <div class="note-mobile-row2">
              <div class="note-type-segmented" role="group" :aria-label="t('笔记类型')">
                <UiButton
                  v-for="item in mobileNoteTypes"
                  :key="item.value"
                  variant="ghost"
                  type="button"
                  class="note-type-seg-btn"
                  :aria-pressed="form.type === item.value"
                  :disabled="busy"
                  @click="form.type = item.value"
                >
                  {{ t(item.label) }}
                </UiButton>
              </div>
              <UiButton
                variant="ghost"
                type="button"
                class="note-more-toggle"
                :aria-expanded="mobileMoreOpen"
                :disabled="busy"
                @click="mobileMoreOpen = !mobileMoreOpen"
              >
                <SlidersHorizontal :size="14" aria-hidden="true" />
                <span>{{ t('显示更多') }}</span>
                <ChevronDown :size="14" aria-hidden="true" />
              </UiButton>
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
          </template>
        </section>
        <component
          v-if="form.type === 'plugin' && selectedPlugin?.editor"
          :is="selectedPlugin.editor"
          :key="`${savedCount}:${activeSessionNoteId ?? 'new'}`"
          :model-value="form"
          @update:model-value="Object.assign(form, $event)"
        />
        <p v-if="form.type === 'plugin' && !selectedPlugin" class="import-warning" role="status">
          {{ t('请先在插件页面启用对应插件，再编辑或保存题目。') }}
        </p>
        <div
          v-if="!isMobileSheet"
          class="editor-toolbar"
          role="toolbar"
          :aria-label="t('Markdown 格式工具栏')"
        >
          <div class="editor-history-tools">
            <UiButton
              variant="ghost"
              icon
              type="button"
              class="editor-md-button"
              :disabled="busy || !activeHistory.canUndo.value"
              :aria-label="t('撤销 · Ctrl / ⌘ + Z')"
              :title="t('撤销 · Ctrl / ⌘ + Z')"
              @mousedown.prevent
              @click="runTextHistory('undo')"
            >
              <Undo2 :size="15" aria-hidden="true" />
            </UiButton>
            <UiButton
              variant="ghost"
              icon
              type="button"
              class="editor-md-button"
              :disabled="busy || !activeHistory.canRedo.value"
              :aria-label="t('重做 · Ctrl / ⌘ + Shift + Z')"
              :title="t('重做 · Ctrl / ⌘ + Shift + Z')"
              @mousedown.prevent
              @click="runTextHistory('redo')"
            >
              <Redo2 :size="15" aria-hidden="true" />
            </UiButton>
          </div>
          <span v-if="form.format === 'markdown'" class="editor-toolbar-sep" aria-hidden="true" />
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
              :required="form.type === 'cloze' || !form.frontMedia.length"
              maxlength="10000"
              rows="6"
              :autoresize="!isMobileSheet"
              :maxrows="0"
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
              :required="form.type !== 'cloze' && form.type !== 'plugin' && !form.backMedia.length"
              maxlength="10000"
              rows="6"
              :autoresize="!isMobileSheet"
              :maxrows="0"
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
        <p class="form-note attachment-hint" :title="t('每面最多 8 个附件，每个不超过 10 MB。')">
          <Info :size="13" aria-hidden="true" /><span aria-hidden="true">{{ t('附件限制') }}</span
          ><span class="sr-only">{{ t('每面最多 8 个附件，每个不超过 10 MB。') }}</span>
        </p>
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
              <CardContent v-if="card.front.trim()" :text="card.front" :format="card.format" />
              <MediaList :ids="card.frontMedia" :media="media" :get-media="getMedia" />
              <hr />
              <CardContent v-if="card.back.trim()" :text="card.back" :format="card.format" />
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
      <div
        v-if="isMobileSheet"
        class="editor-toolbar editor-toolbar-docked"
        role="toolbar"
        :aria-label="t('Markdown 格式工具栏')"
      >
        <div class="editor-history-tools">
          <UiButton
            variant="ghost"
            icon
            type="button"
            class="editor-md-button"
            :disabled="busy || !activeHistory.canUndo.value"
            :aria-label="t('撤销 · Ctrl / ⌘ + Z')"
            :title="t('撤销 · Ctrl / ⌘ + Z')"
            @mousedown.prevent
            @click="runTextHistory('undo')"
          >
            <Undo2 :size="15" aria-hidden="true" />
          </UiButton>
          <UiButton
            variant="ghost"
            icon
            type="button"
            class="editor-md-button"
            :disabled="busy || !activeHistory.canRedo.value"
            :aria-label="t('重做 · Ctrl / ⌘ + Shift + Z')"
            :title="t('重做 · Ctrl / ⌘ + Shift + Z')"
            @mousedown.prevent
            @click="runTextHistory('redo')"
          >
            <Redo2 :size="15" aria-hidden="true" />
          </UiButton>
        </div>
        <span v-if="form.format === 'markdown'" class="editor-toolbar-sep" aria-hidden="true" />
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
          v-if="saveDraft"
          variant="secondary"
          type="button"
          class="editor-save-draft"
          :disabled="isLocked"
          @click="keepDraft"
        >
          {{ t('保存草稿') }}
        </UiButton>
        <UiButton
          v-if="!note && !initial?.excerpt"
          variant="secondary"
          type="button"
          class="save-continue"
          :aria-keyshortcuts="continuousMode ? 'Control+Enter Meta+Enter' : undefined"
          :disabled="isLocked"
          @click="save(true)"
        >
          <span>{{ t(isReviewingSessionNote ? '保存并返回新建' : '保存并继续') }}</span>
          <kbd v-if="continuousMode" class="editor-btn-kbd" aria-hidden="true">{{
            saveShortcutLabel
          }}</kbd>
        </UiButton>
        <UiButton
          variant="secondary"
          type="button"
          class="editor-cancel"
          :disabled="isLocked"
          @click="requestClose('cancel')"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton
          variant="primary"
          type="submit"
          class="editor-submit"
          :aria-keyshortcuts="
            continuousMode ? 'Control+Shift+Enter Meta+Shift+Enter' : 'Control+Enter Meta+Enter'
          "
          :disabled="isLocked"
        >
          <span>{{
            isLocked
              ? t('保存中…')
              : t(draft ? '确认并保存卡片' : isReviewingSessionNote ? '保存修改' : '保存卡片')
          }}</span>
          <kbd v-if="!isLocked" class="editor-btn-kbd editor-btn-kbd--primary" aria-hidden="true">{{
            continuousMode ? saveAndCloseShortcutLabel : saveShortcutLabel
          }}</kbd>
        </UiButton>
      </div>
    </fieldset>
  </form>
</template>

<style scoped>
.note-meta-desktop {
  display: grid;
  gap: 0.75rem;
}
.note-desktop-more {
  display: grid;
  gap: 0.75rem;
}
.note-desktop-more-trigger {
  justify-content: flex-start;
  width: 100%;
  gap: 0.5rem;
  padding-inline: 0.5rem;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
}
.note-desktop-more-trigger:hover {
  color: var(--ui-text);
}
.note-desktop-more-summary {
  margin-left: auto;
  font-size: var(--font-size-caption);
  color: var(--ui-text-dimmed);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note-desktop-more-body {
  display: grid;
  gap: 0.75rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--ui-border-muted);
}
.note-metadata-secondary {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
/* The per-side limit is reference text: a quiet caption with the full rule in a tooltip. */
.attachment-hint {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  width: fit-content;
  color: var(--ui-text-dimmed);
  cursor: help;
}

/* macOS footer: secondary save actions on the left, Cancel beside the primary. */
.editor-actions .save-continue {
  margin-right: 0;
}
.editor-actions .editor-cancel {
  margin-left: auto;
}
.editor-btn-kbd {
  display: inline-flex;
  align-items: center;
  padding: 0.0625rem 0.375rem;
  margin-left: 0.25rem;
  border-radius: var(--radius-xs);
  background: var(--app-fill-subtle);
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-regular);
  line-height: 1.3;
}
.editor-btn-kbd--primary {
  background: color-mix(in srgb, currentColor 16%, transparent);
  color: inherit;
}
@media (pointer: coarse) {
  .editor-btn-kbd {
    display: none;
  }
}
@media (max-width: 720px) {
  .editor-actions .editor-cancel {
    margin-left: 0;
  }
}
</style>

<style>
@media (max-width: 720px) {
  body:has(.app-layout.desktop-window) .note-editor .note-metadata-secondary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
