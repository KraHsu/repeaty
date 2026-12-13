<script setup lang="ts">
import { UiButton, UiInput, UiSelect, UiCollapsible, UiStatus } from '../components/ui'
import { computed, onMounted, onUnmounted, ref, reactive, shallowRef, watch } from 'vue'
import {
  ArchiveRestore,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock,
  Database,
  ExternalLink,
  Files,
  FolderOpen,
  FolderPlus,
  History,
  Layers,
  RefreshCw,
  X,
} from '@lucide/vue'
import { z } from 'zod'
import { useOptionalApplication } from '../app/context'
import AppModal from '../components/AppModal.vue'
import AppPage from '../components/AppPage.vue'
import type { useLibrary } from '../composables/useLibrary'
import type { NoteInput } from '../core/model'
import { noteLifecycle, retiredSummarySchema, type RetiredNote } from '../core/retirement'
import type { SourceInput } from '../core/source-data'
import { prepareSource } from '../core/sources'
import { t, validationMessage, type DisplayMessage } from '../i18n'
import type { ChangeStatus, FileChange } from '../workspace/changes'
import { workspacePathKey } from '../workspace/changes'
import {
  readWorkspaceMarkdown,
  registerWorkspaceNote,
  registerWorkspaceSource,
  rewriteWorkspaceDocument,
  WorkspaceFormatError,
} from '../workspace/markdown'
import { previewScanSchema } from '../workspace/preview'
import { displayFilesystemPath } from './display-path'
import type { DocumentWrite } from './repository'
import { computeLineDiff } from './text-diff'
import { describeWorkspaceFile, folderBasename } from './workspace-file-display'
import WorkspaceFileInspector, { type InspectorViewMode } from './WorkspaceFileInspector.vue'
import { createInspector } from './workspace-inspector'
import { workspaceMonitor } from './workspace-monitor'
import WorkspaceRecovery from './WorkspaceRecovery.vue'
import { scanSchema, type WorkspaceScan } from './workspace-scan'
import {
  workspaceStatus as status,
  workspaceLoading,
  workspaceAttention,
  initializeWorkspaces,
  loadWorkspaceStatus,
  chooseWorkspace,
  closeWorkspace,
  openWorkspaceFolder,
  recentWorkspace,
  restoreWorkspace,
  workspaceApi,
  nativeError,
} from './workspaces'

const props = defineProps<{
  workspace: ReturnType<typeof useLibrary>
  focusPendingToken?: number
}>()
const emit = defineEmits<{ changed: [] }>()

const app = useOptionalApplication()
const inspector = createInspector()

const busy = shallowRef(true)
const error = shallowRef<DisplayMessage>('')
const files = shallowRef<FileChange[]>([])
const selected = shallowRef('')
const viewMode = shallowRef<InspectorViewMode>('preview')
const fileScope = shallowRef<'all' | 'pending'>('all')
const filesExpanded = shallowRef(false)
const query = shallowRef('')
const page = shallowRef(1)
const scan = shallowRef<WorkspaceScan>()
const archived = shallowRef<{ notes: z.infer<typeof retiredSummarySchema>[]; total: number }>({
  notes: [],
  total: 0,
})
const archiveQuery = shallowRef('')
const archivePage = shallowRef(1)

async function loadArchive(nextPage = 1) {
  const active = status.value?.active
  if (!active) return
  const value = z
    .object({ notes: z.array(retiredSummarySchema).max(50), total: z.number().int().nonnegative() })
    .parse(
      await workspaceApi('workspace_read', {
        token: active.token,
        request: { type: 'retired-list', query: archiveQuery.value, offset: (nextPage - 1) * 50 },
      }),
    )
  if (!alive) return
  const last = Math.max(1, Math.ceil(value.total / 50))
  if (nextPage > last) {
    await loadArchive(last)
    return
  }
  archived.value = value
  archivePage.value = nextPage
}

const locked = computed(() => busy.value || props.workspace.busy.value || workspaceLoading.value)

const workingByPath = computed(
  () => new Map((scan.value?.working ?? []).map((doc) => [doc.path, doc])),
)
const acceptedByKey = computed(() => {
  const byId = new Map<string, WorkspaceScan['accepted'][number]>()
  const byPath = new Map<string, WorkspaceScan['accepted'][number]>()
  for (const doc of scan.value?.accepted ?? []) {
    byId.set(`${doc.kind}:${doc.id}`, doc)
    byPath.set(doc.path, doc)
  }
  return { byId, byPath }
})

function findAccepted(file: FileChange | undefined) {
  if (!file) return undefined
  if (file.identity) {
    const matched = acceptedByKey.value.byId.get(`${file.identity.kind}:${file.identity.id}`)
    if (matched) return matched
  }
  return acceptedByKey.value.byPath.get(file.path)
}

const fileEntries = computed(() =>
  files.value.map((file) => {
    const workingDoc = workingByPath.value.get(file.path)
    const acceptedDoc = findAccepted(file)
    return {
      file,
      display: describeWorkspaceFile(
        file,
        props.workspace.library.value,
        workingDoc?.raw,
        acceptedDoc?.raw,
      ),
    }
  }),
)

const entryByPath = computed(
  () => new Map(fileEntries.value.map((entry) => [entry.file.path, entry])),
)
const current = computed(() => files.value.find((file) => file.path === selected.value))
const currentDisplay = computed(() => entryByPath.value.get(selected.value)?.display)
const accepted = computed(() => findAccepted(current.value))
const observed = computed(() => workingByPath.value.get(selected.value))
const raw = computed(
  () =>
    (viewMode.value === 'accepted' ? accepted.value?.raw : observed.value?.raw) ??
    accepted.value?.raw ??
    '',
)
const diff = computed(() => computeLineDiff(accepted.value?.raw ?? '', observed.value?.raw ?? ''))

const filteredEntries = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return fileEntries.value.filter((entry) => {
    if (fileScope.value === 'pending' && entry.file.status === 'unchanged') return false
    if (!needle) return true
    return (
      entry.file.path.toLowerCase().includes(needle) ||
      entry.display.title.toLowerCase().includes(needle) ||
      entry.display.subtitle.toLowerCase().includes(needle)
    )
  })
})

const pages = computed(() => Math.max(1, Math.ceil(filteredEntries.value.length / 50)))
const visibleEntries = computed(() =>
  filteredEntries.value.slice((page.value - 1) * 50, page.value * 50),
)
const pendingCount = computed(
  () => files.value.filter((file) => file.status !== 'unchanged').length,
)
const showInspector = computed(() =>
  Boolean(scan.value && files.value.length && (filesExpanded.value || pendingCount.value > 0)),
)
const workspaceName = computed(() => {
  const path = displayFilesystemPath(status.value?.active?.path ?? '')
  return folderBasename(path)
})
const libraryStats = computed(() => {
  const lib = props.workspace.library.value
  return {
    decks: lib.decks.length,
    cards: lib.cards.length,
    sources: lib.sources.length,
    reviews: lib.reviews.length,
  }
})
const recentEntries = computed(() => {
  const activeId = status.value?.active?.id
  const activePath = status.value?.active?.path
  return (status.value?.recent ?? []).map((entry) => {
    const displayPath = displayFilesystemPath(entry.path)
    return {
      ...entry,
      name: folderBasename(displayPath),
      displayPath,
      isCurrent: Boolean(
        activeId && entry.id === activeId && (!activePath || entry.path === activePath),
      ),
    }
  })
})

const syncSummary = computed<{
  label: string
  tone: 'neutral' | 'success' | 'warning' | 'danger' | 'busy'
} | null>(() => {
  const state = app?.deviceSync?.state.value
  if (!state?.available) return null
  if (state.phase === 'busy') return { label: t('正在同步…'), tone: 'busy' }
  if (state.phase === 'error' || state.error) return { label: t('同步出错'), tone: 'danger' }
  if (!state.groupId || !state.enabled) return { label: t('未开启'), tone: 'neutral' }
  if (state.paused) return { label: t('同步已暂停'), tone: 'neutral' }
  if ((state.unresolvedConflictCount ?? 0) > 0 || state.conflicts.length > 0) {
    return { label: t('需要处理冲突'), tone: 'warning' }
  }
  if (state.pending > 0) return { label: t('有待合入更新'), tone: 'neutral' }
  return { label: t('已是最新'), tone: 'success' }
})

const labels: Record<ChangeStatus, string> = {
  unchanged: '未变化',
  modified: '文件已修改',
  renamed: '文件已改名',
  'renamed-modified': '改名并修改',
  new: '尚未接受',
  unmanaged: '待添加 · Markdown',
  unregistered: '缺少 Repeaty 标记',
  pending: '需要检查',
  conflict: '存在冲突',
  missing: '文件缺失',
}

let mediaCheck = 0
async function checkMedia(path: string) {
  const sequence = ++mediaCheck
  const active = status.value?.active
  const file = files.value.find((entry) => entry.path === path)
  if (!active || !file?.identity || file.status !== 'unchanged') return
  try {
    const result = z.object({ changed: z.array(z.string()) }).parse(
      await workspaceApi('workspace_read', {
        token: active.token,
        request: { type: 'check-media', kind: file.identity.kind, id: file.identity.id },
      }),
    )
    if (!alive || sequence !== mediaCheck || selected.value !== path) return
    if (result.changed.length) {
      files.value = files.value.map((entry) =>
        entry === file ? { ...entry, status: 'modified', reason: 'media-changed' } : entry,
      )
      filesExpanded.value = true
    }
  } catch (issue) {
    if (alive && sequence === mediaCheck) error.value = issue as Error
  }
}

function defaultViewMode(file: FileChange | undefined): InspectorViewMode {
  if (!file) return 'preview'
  if (fileScope.value === 'pending') {
    if (file.status === 'modified' || file.status === 'renamed-modified') {
      return file.reason === 'media-changed' ? 'working' : 'diff'
    }
    if (
      file.status === 'conflict' &&
      workingByPath.value.has(file.path) &&
      Boolean(findAccepted(file))
    ) {
      return 'diff'
    }
  }
  if (file.status === 'conflict') return 'working'
  const display = entryByPath.value.get(file.path)?.display
  return display?.preview ? 'preview' : 'working'
}

function setFileScope(scope: 'all' | 'pending') {
  fileScope.value = scope
  page.value = 1
  const pool =
    scope === 'pending' ? files.value.filter((file) => file.status !== 'unchanged') : files.value
  if (!pool.some((file) => file.path === selected.value)) {
    const next = pool[0]
    selected.value = next?.path ?? ''
    viewMode.value = defaultViewMode(next)
    if (selected.value) void checkMedia(selected.value)
  } else if (scope === 'pending') {
    viewMode.value = defaultViewMode(current.value)
  }
}

function focusPending() {
  fileScope.value = 'pending'
  filesExpanded.value = true
  page.value = 1
  const pendingFiles = files.value.filter((file) => file.status !== 'unchanged')
  const target = pendingFiles.find((file) => file.path === selected.value) ?? pendingFiles[0]
  if (target) {
    selected.value = target.path
    viewMode.value = defaultViewMode(target)
    void checkMedia(target.path)
  } else {
    selected.value = ''
    viewMode.value = 'working'
  }
}

function toggleFileBrowser() {
  filesExpanded.value = !filesExpanded.value
  if (filesExpanded.value && !selected.value && files.value.length) {
    const first = files.value[0]!
    selected.value = first.path
    viewMode.value = defaultViewMode(first)
    void checkMedia(first.path)
  }
}

function selectFile(path: string) {
  selected.value = path
  const file = files.value.find((entry) => entry.path === path)
  viewMode.value = defaultViewMode(file)
  void checkMedia(path)
}

function reasonText(reason: string) {
  const messages: Record<string, string> = {
    'registered-identity-removed':
      '文件里缺少 Repeaty 标记，无法与原卡片对应。请恢复第一行的标记后再接受修改。',
    'registered-identity-changed':
      '文件中的 Repeaty 标记与原卡片不同，无法与原卡片对应，请检查文件开头。',
    'duplicate-id': '多个文件使用了同一个 Repeaty 标记，请保留一份后重新扫描。',
    'duplicate-path': '文件路径重复，请改名后重新扫描。',
    'confirm-stable-deletion': '磁盘上缺少文件，已接受的内容和学习记录仍保留。',
    'media-changed': '正文引用的附件已变化，接受后保存新的附件版本。',
  }
  return t(messages[reason] ?? '文件格式或引用无效，请检查后重新扫描。')
}

let alive = true
async function run(task: () => unknown | Promise<unknown>) {
  if (locked.value) return
  busy.value = true
  error.value = ''
  try {
    await task()
  } catch (issue) {
    error.value = issue as Error
  } finally {
    if (alive) busy.value = false
  }
}

async function refresh() {
  if (!alive) return
  const active = status.value?.active
  if (!active) return
  const monitor = workspaceMonitor.value
  if (monitor?.active.token === active.token) {
    await monitor.refresh()
    if (alive && monitor.snapshot.value)
      await applyScan(monitor.snapshot.value, monitor.changes.value, true)
    return
  }
  const value = scanSchema.parse(
    await workspaceApi('workspace_read', { token: active.token, request: { type: 'scan' } }),
  )
  if (!alive) return
  const changes = await inspector.inspect(
    previewScanSchema.parse({
      token: active.token,
      complete: true,
      accepted: value.accepted.map((doc) => ({
        id: doc.id,
        path: doc.path,
        raw: doc.raw,
        cards:
          doc.kind === 'note'
            ? props.workspace.library.value.cards
                .filter((card) => card.noteId === doc.id)
                .map((card) => ({ id: card.id, variant: card.variant, lifecycle: 'active' }))
            : [],
      })),
      observations: value.working.map((doc) => ({ path: doc.path, raw: doc.raw })),
      issues: [],
    }),
  )
  if (!alive) return
  await applyScan(value, changes, true)
}

let displaySequence = 0
async function applyScan(value: WorkspaceScan, changes: FileChange[], resetPage = false) {
  if (!alive) return
  const sequence = ++displaySequence
  scan.value = value
  if (archiveQuery.value || archivePage.value > 1) await loadArchive(archivePage.value)
  else archived.value = { notes: value.retired, total: value.retiredCount }
  if (!alive || sequence !== displaySequence) return
  files.value = changes
  workspaceAttention.value = value.attention
  const hasPending = changes.some((file) => file.status !== 'unchanged')
  if (hasPending) filesExpanded.value = true
  const pool =
    fileScope.value === 'pending' ? changes.filter((file) => file.status !== 'unchanged') : changes
  if (!pool.some((file) => file.path === selected.value)) {
    const next = pool[0]
    selected.value = next?.path ?? ''
    viewMode.value = defaultViewMode(next)
  } else {
    const currentFile = pool.find((file) => file.path === selected.value)
    if (currentFile?.status === 'conflict' && viewMode.value === 'preview') {
      viewMode.value = defaultViewMode(currentFile)
    }
  }
  page.value = resetPage
    ? 1
    : Math.min(page.value, Math.max(1, Math.ceil(filteredEntries.value.length / 50)))
  if (resetPage || !workspaceMonitor.value) await checkMedia(selected.value)
}

type Action = {
  mode: 'accept' | 'remove' | 'restore'
  id: string
  path: string
  raw: string
  retired: RetiredNote
  expectedHash: string | null
  workingHash?: string
  scanHash: string
}
const action = ref<Action>()
const form = reactive({
  deckId: '',
  type: 'basic' as NoteInput['type'],
  format: 'markdown' as 'plain' | 'markdown',
  path: '',
})
const canAccept = computed(
  () =>
    !!current.value &&
    ((['new', 'modified', 'renamed', 'renamed-modified'].includes(current.value.status) &&
      ['note', 'source'].includes(current.value.identity?.kind ?? '')) ||
      ['unmanaged', 'unregistered'].includes(current.value.status)) &&
    (current.value.path.startsWith('notes/') || current.value.path.startsWith('sources/')),
)
const sourceAction = ref<{
  id: string
  path: string
  raw: string
  workingHash: string
  expectedHash: string | null
  scanHash: string
}>()
const sourceForm = reactive({ title: '', url: '', format: 'markdown' as 'plain' | 'markdown' })

async function prepareSourceFile() {
  const path = selected.value
  await refresh()
  if (selected.value !== path) throw nativeError('working-file-changed')
  if (!observed.value?.raw || !observed.value.hash || !scan.value) return
  const parsed = readWorkspaceMarkdown(observed.value.raw)
  const doc = parsed.status === 'managed' ? parsed.document : undefined
  if (
    (doc?.properties.title !== undefined && typeof doc.properties.title !== 'string') ||
    (doc?.properties.url !== undefined && typeof doc.properties.url !== 'string')
  )
    throw nativeError('invalid-data')
  const id = doc?.identity.id ?? crypto.randomUUID()
  const source = props.workspace.library.value.sources.find((entry) => entry.id === id)
  sourceForm.title = String(
    doc?.properties.title ??
      source?.title ??
      selected.value.split('/').at(-1)!.replace(/\.md$/, ''),
  )
  sourceForm.url = String(doc?.properties.url ?? source?.url ?? '')
  sourceForm.format = doc?.header.format ?? source?.format ?? 'markdown'
  sourceAction.value = {
    id,
    path: selected.value,
    raw: observed.value.raw,
    expectedHash: accepted.value?.hash ?? null,
    workingHash: observed.value.hash,
    scanHash: scan.value.scanHash,
  }
}

const sourceProposal = computed(() => {
  if (!sourceAction.value) return undefined
  try {
    let doc = registerWorkspaceSource(sourceAction.value.raw, {
      id: sourceAction.value.id,
      format: sourceForm.format,
    })
    if (doc.content.kind !== 'source') throw nativeError('invalid-data')
    const input: SourceInput = { ...sourceForm, content: doc.content.body }
    prepareSource(input)
    if (
      doc.properties.title !== sourceForm.title ||
      (doc.properties.url ?? '') !== sourceForm.url
    ) {
      const rewritten = rewriteWorkspaceDocument(
        doc,
        { title: sourceForm.title, url: sourceForm.url },
        doc.content,
      )
      const parsed = readWorkspaceMarkdown(rewritten)
      if (parsed.status !== 'managed') throw nativeError('invalid-data')
      doc = parsed.document
    }
    return { input, doc }
  } catch (issue) {
    return { error: actionError(issue) }
  }
})

async function confirmSource() {
  const value = sourceAction.value
  const prepared = sourceProposal.value
  if (!value || !prepared || 'error' in prepared) return
  await props.workspace.acceptExternalSource(
    value.id,
    prepared.input!,
    {
      kind: 'source',
      id: value.id,
      path: value.path,
      raw: prepared.doc!.raw,
      expectedHash: value.expectedHash,
      workingHash: value.workingHash,
    },
    value.scanHash,
  )
  sourceAction.value = undefined
  emit('changed')
  await refresh()
}

const canRemove = computed(
  () =>
    current.value?.status === 'missing' &&
    current.value.identity?.kind === 'note' &&
    props.workspace.library.value.notes.some((note) => note.id === current.value?.identity?.id),
)

function actionError(issue: unknown): DisplayMessage {
  if (issue instanceof z.ZodError) return validationMessage(issue)
  if (issue instanceof WorkspaceFormatError) {
    if (issue.message === 'missing-answer-boundary')
      return '题面和答案之间请单独放一行 <!-- repeaty:answer -->。'
    if (issue.message === 'invalid-cloze')
      return '挖空格式应为 {{c1::答案}} 或 {{c1::答案::提示}}，编号为 1–99，不支持嵌套挖空。'
    return '文件格式或引用无效，请检查后重新扫描。'
  }
  return issue instanceof Error ? issue : '内容无效，修改未保存。'
}

async function prepare(mode: Action['mode'], retiredId?: string) {
  const pathBefore = selected.value
  await refresh()
  if (mode !== 'restore' && selected.value !== pathBefore) throw nativeError('working-file-changed')
  if (!scan.value) return
  const file = current.value
  const doc = accepted.value
  const working = observed.value
  const id = retiredId ?? file?.identity?.id ?? crypto.randomUUID()
  const retired = await props.workspace.readRetiredNote(id)
  const saved = props.workspace.library.value.notes.find((note) => note.id === id) ?? retired.note
  const parseRaw = mode === 'restore' ? retired.document?.raw : working?.raw
  const parsed = parseRaw !== undefined ? readWorkspaceMarkdown(parseRaw) : undefined
  const header = parsed?.status === 'managed' ? parsed.document.header : undefined
  const path = mode === 'restore' ? retired.document?.path : file?.path
  if (
    !path ||
    (mode === 'accept' && !working) ||
    (mode === 'restore' && (!retired.note || !retired.document))
  )
    throw nativeError('not-found')
  form.deckId = header?.deckId ?? saved?.deckId ?? props.workspace.library.value.decks[0]?.id ?? ''
  if (!props.workspace.library.value.decks.some((deck) => deck.id === form.deckId))
    form.deckId = props.workspace.library.value.decks[0]?.id ?? ''
  form.type = header?.type ?? saved?.type ?? 'basic'
  form.format = header?.format ?? saved?.format ?? 'markdown'
  form.path = path
  action.value = {
    mode,
    id,
    path,
    raw: mode === 'restore' ? retired.document!.raw : (working?.raw ?? doc?.raw ?? ''),
    retired,
    expectedHash: mode === 'restore' ? null : (doc?.hash ?? null),
    workingHash: working?.hash,
    scanHash: scan.value.scanHash,
  }
}

const proposal = computed(() => {
  const value = action.value
  if (!value || value.mode === 'remove') return undefined
  try {
    if (!props.workspace.library.value.decks.length)
      return { error: '请先创建卡组，再添加或恢复笔记。' as DisplayMessage }
    if (
      !form.path.startsWith('notes/') ||
      !form.path.endsWith('.md') ||
      !workspacePathKey(form.path)
    )
      throw new Error(t('文件路径必须位于 notes/ 下，并以 .md 结尾。'))
    const doc = registerWorkspaceNote(value.raw, {
      id: value.id,
      deckId: form.deckId,
      type: form.type,
      format: form.format,
    })
    if (doc.content.kind !== 'note') throw nativeError('invalid-data')
    const previous =
      props.workspace.library.value.notes.find((note) => note.id === value.id) ?? value.retired.note
    const input: NoteInput = {
      deckId: form.deckId,
      type: form.type,
      format: form.format,
      plugin: doc.header.plugin,
      front: doc.content.front,
      back: doc.content.back,
      tags: Array.isArray(doc.properties.tags)
        ? (doc.properties.tags as string[])
        : (previous?.tags ?? []),
      frontMedia: doc.header.frontMedia?.map((media) => media.id) ?? previous?.frontMedia ?? [],
      backMedia: doc.header.backMedia?.map((media) => media.id) ?? previous?.backMedia ?? [],
      excerpt: previous?.excerpt,
      inlineMedia: previous?.inlineMedia,
    }
    const plan = noteLifecycle(props.workspace.library.value, input, value.id, value.retired, true)
    return { input, doc, plan }
  } catch (issue) {
    return { error: actionError(issue) }
  }
})

const removeCount = computed(
  () =>
    props.workspace.library.value.cards.filter((card) => card.noteId === action.value?.id).length,
)

async function confirmAction() {
  const value = action.value
  if (!value) return
  const prepared = proposal.value
  if (value.mode !== 'remove' && (!prepared || 'error' in prepared)) return
  const document: DocumentWrite = {
    kind: 'note',
    id: value.id,
    path: value.mode === 'restore' ? form.path : value.path,
    raw: value.mode === 'remove' ? null : prepared!.doc!.raw,
    expectedHash: value.expectedHash,
    ...(value.mode === 'accept' ? { workingHash: value.workingHash } : { missing: true }),
  }
  try {
    if (value.mode === 'remove')
      await props.workspace.removeExternalNote(value.id, document, value.scanHash)
    else
      await props.workspace.acceptExternalNote(
        value.id,
        prepared!.input!,
        document,
        value.mode === 'restore' ? undefined : value.scanHash,
      )
    action.value = undefined
    emit('changed')
    await refresh()
  } catch (issue) {
    error.value = actionError(issue)
  }
}

watch(
  () => props.focusPendingToken,
  (next, previous) => {
    if (next && next > 0 && next !== previous) focusPending()
  },
  { immediate: true },
)

watch(
  [() => workspaceMonitor.value?.changes.value, () => locked.value, action, sourceAction],
  async () => {
    const monitor = workspaceMonitor.value
    if (
      !alive ||
      locked.value ||
      action.value ||
      sourceAction.value ||
      !monitor?.snapshot.value ||
      monitor.active.token !== status.value?.active?.token
    )
      return
    await applyScan(monitor.snapshot.value, monitor.changes.value)
  },
)

onMounted(async () => {
  try {
    await initializeWorkspaces()
    if (!alive) return
    await loadWorkspaceStatus()
    if (!alive) return
    await refresh()
  } catch (issue) {
    if (alive) error.value = issue as Error
  } finally {
    if (alive) busy.value = false
  }
})

onUnmounted(() => {
  alive = false
  inspector.dispose()
})
</script>

<template>
  <AppPage
    class="workspace-manager"
    :title="t('学习库')"
    :description="t('管理当前学习库文件夹、查看数据概览，或在需要时检查外部文件修改。')"
    :aria-busy="locked"
  >
    <template #actions>
      <UiButton
        variant="secondary"
        type="button"
        :disabled="locked || !status"
        @click="run(() => chooseWorkspace('open'))"
      >
        <FolderOpen :size="18" aria-hidden="true" />{{ t('打开目录') }}
      </UiButton>
      <UiButton
        :variant="status?.active ? 'secondary' : 'primary'"
        type="button"
        :disabled="locked || !status"
        @click="run(() => chooseWorkspace('create'))"
      >
        <FolderPlus :size="18" aria-hidden="true" />{{ t('创建学习库') }}
      </UiButton>
    </template>

    <div class="workspace-content">
      <p v-if="workspaceLoading" role="status">{{ t('正在读取工作目录…') }}</p>
      <p v-if="workspaceMonitor?.error.value" class="import-warning" role="alert">
        {{ t(workspaceMonitor.error.value) }}
      </p>
      <p v-if="error" class="import-warning" role="alert">{{ t(error) }}</p>
      <div v-if="status?.error" class="workspace-card" role="alert">
        <p>{{ t(nativeError(status.error)) }}</p>
        <UiButton
          variant="secondary"
          type="button"
          :disabled="locked"
          @click="run(restoreWorkspace)"
        >
          {{ t('重试') }}
        </UiButton>
      </div>

      <section v-if="status?.active" class="workspace-card workspace-overview">
        <div class="workspace-active">
          <div class="workspace-identity">
            <span class="workspace-identity-icon" aria-hidden="true"
              ><FolderOpen :size="24"
            /></span>
            <div>
              <p class="workspace-eyebrow">{{ t('当前学习库') }}</p>
              <h2>{{ workspaceName }}</h2>
              <p class="workspace-path">{{ displayFilesystemPath(status.active.path) }}</p>
            </div>
          </div>
          <div class="workspace-actions">
            <UiButton
              variant="secondary"
              type="button"
              :disabled="locked"
              @click="run(openWorkspaceFolder)"
            >
              <ExternalLink :size="15" aria-hidden="true" />{{ t('在文件管理器中打开') }}
            </UiButton>
            <UiButton variant="ghost" type="button" :disabled="locked" @click="run(closeWorkspace)">
              <X :size="16" aria-hidden="true" />{{ t('关闭目录') }}
            </UiButton>
          </div>
        </div>

        <dl class="workspace-stats" :aria-label="t('学习库概览')">
          <div class="workspace-stat">
            <dt><Layers :size="14" aria-hidden="true" />{{ t('卡组') }}</dt>
            <dd>{{ libraryStats.decks }}</dd>
          </div>
          <div class="workspace-stat">
            <dt><Files :size="14" aria-hidden="true" />{{ t('卡片') }}</dt>
            <dd>{{ libraryStats.cards }}</dd>
          </div>
          <div class="workspace-stat">
            <dt><BookOpen :size="14" aria-hidden="true" />{{ t('学习材料') }}</dt>
            <dd>{{ libraryStats.sources }}</dd>
          </div>
          <div class="workspace-stat">
            <dt><History :size="14" aria-hidden="true" />{{ t('复习记录') }}</dt>
            <dd>{{ libraryStats.reviews }}</dd>
          </div>
        </dl>

        <div v-if="app" class="workspace-shortcuts">
          <button
            v-if="syncSummary"
            type="button"
            class="workspace-shortcut"
            :disabled="locked"
            @click="app.openSyncSettings?.()"
          >
            <span class="workspace-shortcut-copy">
              <strong>{{ t('设备同步') }}</strong>
              <UiStatus :tone="syncSummary.tone">{{ syncSummary.label }}</UiStatus>
            </span>
            <ArrowRight :size="15" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="workspace-shortcut"
            :disabled="locked"
            @click="app.navigate('data')"
          >
            <span class="workspace-shortcut-copy">
              <Database :size="15" aria-hidden="true" />
              <strong>{{ t('备份与恢复') }}</strong>
              <span class="workspace-shortcut-meta">{{ t('管理完整备份与空间释放') }}</span>
            </span>
            <ArrowRight :size="15" aria-hidden="true" />
          </button>
        </div>
      </section>

      <section v-else-if="!workspaceLoading" class="workspace-card workspace-welcome">
        <h2>{{ t('打开文件夹，开始学习') }}</h2>
        <p>{{ t('首次使用请选择空文件夹创建学习库，入门卡组会自动添加。') }}</p>
        <p>{{ t('已有学习库请选择之前用 Repeaty 创建过的学习库文件夹。') }}</p>
        <div class="workspace-actions">
          <UiButton
            variant="primary"
            type="button"
            :disabled="locked || !status"
            @click="run(() => chooseWorkspace('create'))"
          >
            <FolderPlus :size="17" aria-hidden="true" />{{ t('创建学习库') }}
          </UiButton>
          <UiButton
            variant="secondary"
            type="button"
            :disabled="locked || !status"
            @click="run(() => chooseWorkspace('open'))"
          >
            <FolderOpen :size="17" aria-hidden="true" />{{ t('打开目录') }}
          </UiButton>
        </div>
      </section>

      <WorkspaceRecovery v-if="status && !status.active && !workspaceLoading" standalone />

      <section
        v-if="recentEntries.length"
        class="workspace-card workspace-recent workspace-recent-card"
      >
        <h2 class="workspace-recent-heading">
          <History :size="18" aria-hidden="true" />
          <span>{{ t('最近打开') }}</span>
          <span class="workspace-count">{{ recentEntries.length }}</span>
        </h2>
        <ul class="workspace-recent-list">
          <li v-for="entry in recentEntries" :key="entry.path">
            <UiButton
              variant="ghost"
              type="button"
              class="workspace-recent-entry rounded-none"
              :disabled="locked || entry.isCurrent"
              @click="run(() => recentWorkspace(entry.path, entry.id))"
            >
              <FolderOpen :size="18" aria-hidden="true" />
              <span class="workspace-recent-copy">
                <span class="workspace-recent-name-row">
                  <strong class="workspace-recent-name">{{ entry.name }}</strong>
                  <UiStatus v-if="entry.isCurrent" tone="success">{{ t('当前') }}</UiStatus>
                </span>
                <span class="workspace-recent-path">{{ entry.displayPath }}</span>
              </span>
            </UiButton>
          </li>
        </ul>
      </section>

      <p v-if="workspaceAttention.length" class="import-warning" role="status">
        {{ t('部分正文文件需要检查。已保存的学习进度仍保留在当前目录。') }}
      </p>

      <section
        v-if="status?.active"
        class="workspace-review"
        aria-labelledby="workspace-review-title"
      >
        <header class="workspace-review-heading">
          <div>
            <div class="workspace-review-title">
              <h2 id="workspace-review-title">{{ t('外部文件检查') }}</h2>
              <span
                v-if="scan"
                class="workspace-summary"
                :class="{ 'has-pending': pendingCount > 0 }"
              >
                <CheckCircle2 v-if="!pendingCount" :size="15" aria-hidden="true" />
                {{
                  pendingCount
                    ? t('{count} 项待处理', { count: pendingCount })
                    : t('暂无待处理的文件')
                }}
              </span>
            </div>
            <p v-if="workspaceMonitor?.available.value === false" class="form-note">
              {{ t('自动检测暂不可用，可手动重新扫描；返回窗口时会补检。') }}
            </p>
            <p v-else class="form-note">
              {{
                t(
                  '使用外部编辑器直接修改目录中的 Markdown 文件时，改动会自动列在这里，确认后才会用于学习。',
                )
              }}
            </p>
          </div>
          <div class="workspace-scan-action">
            <span
              v-if="workspaceMonitor?.available.value && !workspaceMonitor.error.value"
              class="workspace-watch-status"
            >
              <span aria-hidden="true"></span>{{ t('自动检测中') }}
            </span>
            <UiButton
              variant="secondary"
              type="button"
              :disabled="locked"
              :busy="busy"
              @click="run(refresh)"
            >
              <RefreshCw :size="16" aria-hidden="true" />{{ t('重新扫描') }}
            </UiButton>
            <UiButton
              v-if="scan && files.length && pendingCount === 0"
              variant="ghost"
              type="button"
              :aria-expanded="showInspector"
              @click="toggleFileBrowser"
            >
              {{
                showInspector
                  ? t('收起文件列表')
                  : t('浏览全部文件 ({count})', { count: files.length })
              }}
            </UiButton>
          </div>
        </header>

        <WorkspaceFileInspector
          v-if="showInspector"
          :files="files"
          :visible-entries="visibleEntries"
          :filtered-count="filteredEntries.length"
          :pending-count="pendingCount"
          :file-scope="fileScope"
          :query="query"
          :page="page"
          :pages="pages"
          :selected="selected"
          :current="current"
          :current-display="currentDisplay"
          :view-mode="viewMode"
          :raw="raw"
          :diff="diff"
          :can-accept="canAccept"
          :can-remove="canRemove"
          :locked="locked"
          :labels="labels"
          :reason-text="reasonText"
          :library="workspace.library.value"
          :get-media="workspace.getMedia"
          @update:query="query = $event"
          @update:page="page = $event"
          @update:view-mode="viewMode = $event"
          @set-scope="setFileScope"
          @select-file="selectFile"
          @accept="
            run(() =>
              current?.path.startsWith('sources/') ? prepareSourceFile() : prepare('accept'),
            )
          "
          @remove="run(() => prepare('remove'))"
        />
        <div
          v-else-if="!scan || !files.length"
          class="workspace-empty"
          :class="{ 'is-waiting': !scan }"
        >
          <CheckCircle2 v-if="scan" :size="28" aria-hidden="true" />
          <Clock v-else :size="28" aria-hidden="true" />
          <p>{{ t(scan ? '目录中暂无可检查的文件' : '等待检查') }}</p>
        </div>
      </section>

      <UiCollapsible
        v-if="scan?.retiredCount"
        class="workspace-card workspace-retired workspace-management"
        :default-open="false"
        :unmount-on-hide="false"
      >
        <template #default="{ open }">
          <UiButton variant="ghost" type="button" class="workspace-management-toggle">
            <ArchiveRestore :size="20" aria-hidden="true" />
            <span>{{ t('已移除的笔记') }}</span>
            <span class="workspace-count">{{ scan.retiredCount }}</span>
            <ChevronDown
              :size="18"
              class="workspace-disclosure"
              :class="{ 'is-open': open }"
              aria-hidden="true"
            />
          </UiButton>
        </template>
        <template #content>
          <div class="workspace-management-content">
            <p class="form-note">{{ t('笔记和学习记录仍保存在目录中，可以恢复后继续学习。') }}</p>
            <form
              class="workspace-actions workspace-archive-search"
              @submit.prevent="run(() => loadArchive())"
            >
              <label for="archive-search">{{ t('查找已移除的笔记') }}</label
              ><UiInput id="archive-search" v-model="archiveQuery" :disabled="locked" /><UiButton
                variant="secondary"
                type="submit"
                :disabled="locked"
              >
                {{ t('查找') }}
              </UiButton>
            </form>
            <p class="form-note">{{ t('共 {count} 条', { count: archived.total }) }}</p>
            <div class="workspace-retired-list">
              <div v-for="entry in archived.notes" :key="entry.id" class="workspace-retired-entry">
                <div>
                  <strong>{{ entry.title }}</strong>
                  <p>{{ t('{count} 张卡片', { count: entry.cards }) }} · {{ entry.path }}</p>
                </div>
                <UiButton
                  variant="secondary"
                  type="button"
                  :disabled="locked"
                  @click="run(() => prepare('restore', entry.id))"
                >
                  {{ t('恢复笔记') }}
                </UiButton>
              </div>
            </div>
            <div v-if="archived.total > 50" class="workspace-actions">
              <UiButton
                variant="secondary"
                type="button"
                :disabled="locked || archivePage === 1"
                @click="run(() => loadArchive(archivePage - 1))"
              >
                {{ t('上一页') }}</UiButton
              ><span>{{ archivePage }} / {{ Math.ceil(archived.total / 50) }}</span
              ><UiButton
                variant="secondary"
                type="button"
                :disabled="locked || archivePage * 50 >= archived.total"
                @click="run(() => loadArchive(archivePage + 1))"
              >
                {{ t('下一页') }}
              </UiButton>
            </div>
          </div>
        </template>
      </UiCollapsible>

      <AppModal
        v-if="sourceAction"
        :title="t('接受材料修改')"
        :busy="locked"
        :error="error ? t(error) : undefined"
        @close="sourceAction = undefined"
      >
        <label class="workspace-field"
          >{{ t('材料标题')
          }}<UiInput v-model="sourceForm.title" :disabled="locked" maxlength="160"
        /></label>
        <label class="workspace-field"
          >{{ t('来源链接（选填）')
          }}<UiInput v-model="sourceForm.url" :disabled="locked" maxlength="2048"
        /></label>
        <label class="workspace-field"
          >{{ t('内容格式')
          }}<UiSelect
            :items="[
              { label: t('Markdown / 数学公式'), value: 'markdown' },
              { label: t('纯文本'), value: 'plain' },
            ]"
            v-model="sourceForm.format"
            :disabled="locked"
          ></UiSelect
        ></label>
        <p v-if="sourceProposal && 'error' in sourceProposal" role="alert" class="import-warning">
          {{ t(sourceProposal.error!) }}
        </p>
        <p>
          {{
            t(
              '正文或附件变更后，从新版开头阅读；只改标题或文件名会保留当前位置。阅读安排、摘录和卡片进度不变。',
            )
          }}
        </p>
        <div class="workspace-actions workspace-confirm">
          <UiButton
            variant="secondary"
            type="button"
            :disabled="locked"
            @click="sourceAction = undefined"
          >
            {{ t('取消') }}</UiButton
          ><UiButton
            variant="primary"
            type="button"
            :disabled="locked || !sourceProposal || 'error' in sourceProposal"
            @click="run(confirmSource)"
          >
            {{ t('确认接受') }}
          </UiButton>
        </div>
      </AppModal>

      <AppModal
        v-if="action"
        :title="
          t(
            action.mode === 'remove'
              ? '确认移除笔记'
              : action.mode === 'restore'
                ? '恢复笔记'
                : '接受文件修改',
          )
        "
        :busy="busy || workspace.busy.value"
        :error="error ? t(error) : undefined"
        @close="action = undefined"
      >
        <p v-if="action.mode === 'remove'">
          {{
            t('磁盘文件已不存在。确认后，{count} 张卡片将退出学习队列，笔记和历史记录仍可恢复。', {
              count: removeCount,
            })
          }}
        </p>
        <template v-else>
          <label class="workspace-field"
            >{{ t('所属卡组')
            }}<UiSelect
              :items="[
                ...workspace.library.value.decks.map((deck) => ({
                  label: deck.name,
                  value: deck.id,
                })),
              ]"
              v-model="form.deckId"
              :disabled="locked"
            ></UiSelect
          ></label>
          <label class="workspace-field"
            >{{ t('笔记类型')
            }}<UiSelect
              :items="[
                { label: t('正反面'), value: 'basic' },
                { label: t('双向卡'), value: 'reversed' },
                { label: t('挖空卡'), value: 'cloze' },
                ...(form.type === 'plugin' ? [{ label: t('插件题目'), value: 'plugin' }] : []),
              ]"
              v-model="form.type"
              :disabled="locked"
            ></UiSelect
          ></label>
          <label class="workspace-field"
            >{{ t('内容格式')
            }}<UiSelect
              :items="[
                { label: t('Markdown / 数学公式'), value: 'markdown' },
                { label: t('纯文本'), value: 'plain' },
              ]"
              v-model="form.format"
              :disabled="locked"
            ></UiSelect
          ></label>
          <label v-if="action.mode === 'restore'" class="workspace-field"
            >{{ t('文件路径') }}<UiInput v-model="form.path" :disabled="locked"
          /></label>
          <p v-if="proposal && 'error' in proposal" class="import-warning" role="alert">
            {{ t(proposal.error!) }}
          </p>
          <p v-else-if="proposal?.plan" class="workspace-plan">
            {{
              t(
                '保留 {keep} 张，恢复 {restore} 张，新增 {create} 张，停用 {retire} 张（保留记录，可恢复）。',
                {
                  keep: proposal.plan.keep,
                  restore: proposal.plan.restore,
                  create: proposal.plan.create,
                  retire: proposal.plan.retire,
                },
              )
            }}
          </p>
          <p>
            {{
              t(
                '停用（保留记录，可恢复）的卡片不再进入复习，历史记录保留；重新添加相同方向或挖空编号时恢复。',
              )
            }}
          </p>
        </template>
        <div class="workspace-actions workspace-confirm">
          <UiButton
            variant="secondary"
            type="button"
            :disabled="locked"
            @click="action = undefined"
          >
            {{ t('取消') }}</UiButton
          ><UiButton
            :variant="action.mode === 'remove' ? 'danger' : 'primary'"
            type="button"
            :disabled="locked || (action.mode !== 'remove' && (!proposal || 'error' in proposal))"
            @click="run(confirmAction)"
          >
            {{
              t(
                action.mode === 'remove'
                  ? '确认移除'
                  : action.mode === 'restore'
                    ? '确认恢复'
                    : '确认接受',
              )
            }}
          </UiButton>
        </div>
      </AppModal>
    </div>
  </AppPage>
</template>

<style scoped src="../styles/workspace.css"></style>
<style scoped>
.workspace-empty.is-waiting > svg {
  color: var(--ui-text-muted);
}
</style>
