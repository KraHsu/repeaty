<script setup lang="ts">
import '../app/views/backup/backup.css'
import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Ellipsis,
  FolderOpen,
  Pin,
  RefreshCw,
  Search,
} from '@lucide/vue'
import AppModal from '../components/AppModal.vue'
import {
  SettingGroup,
  UiButton,
  UiCheckbox,
  UiIconButton,
  UiInput,
  UiNotice,
  UiProgress,
  UiStatus,
} from '../components/ui'
import { t } from '../i18n'
import { useOptionalLogs } from '../logs'
import { useOptionalNotifications } from '../notifications'
import {
  abbreviateHomePath,
  formatBytes,
  formatFullDateTime,
  formatRelativeTime,
  formatSmartDateTime,
} from '../core/format-time'
import { currentWorkspace, nativeError, recentWorkspace, workspaceStatus } from './workspaces'
import { displayFilesystemPath } from './display-path'
import {
  activeBackupJob,
  automaticBackupReport,
  createWorkspaceBackups,
  listenBackupProgress,
  type BackupEntry,
  type BackupHit,
  type BackupPolicy,
  type BackupProgress,
  type BackupReport,
} from './workspace-backups'
import WorkspaceAttachments from './WorkspaceAttachments.vue'
import RetiredNotesPanel from '../app/views/backup/RetiredNotesPanel.vue'
import SnapshotRenameDialog from '../app/views/backup/SnapshotRenameDialog.vue'
import type { BackupTab } from '../app/views/backup/backup-view-store'

const props = withDefaults(
  defineProps<{
    standalone?: boolean
    /** Which part of 备份与恢复 this instance renders (desktop-only pieces of the shared page). */
    view?: 'full' | 'overview' | 'storage'
  }>(),
  { standalone: false, view: 'full' },
)
const emit = defineEmits<{
  openTab: [tab: BackupTab]
  attention: [messages: string[]]
  focusSnapshots: [input: { revisions: number[]; ids: string[]; cleanup: boolean }]
  changed: []
}>()
const logs = useOptionalLogs()
const notifications = useOptionalNotifications()
let client: ReturnType<typeof createWorkspaceBackups> | undefined
let alive = true
let initialEpoch: string | undefined
const token = ref(''),
  busy = ref(false),
  error = ref(''),
  message = ref(''),
  job = ref<string>()
watch(error, (value) => {
  if (value && notifications) {
    notifications.notify(value, 'error', 'workspace', {
      title: '备份操作失败',
      presentation: 'toast',
    })
  }
})
watch(message, (value) => {
  if (value && notifications) {
    notifications.notify(value, 'info', 'workspace', {
      title: '备份提示',
      skipLog: true,
    })
  }
})
const config =
  shallowRef<Awaited<ReturnType<ReturnType<typeof createWorkspaceBackups>['configuration']>>>()
const policy = ref<BackupPolicy>(),
  entries = shallowRef<BackupEntry[]>([]),
  reports = shallowRef<BackupReport[]>([])
const searched = ref(false)
const preview = shallowRef<BackupEntry>(),
  hits = shallowRef<BackupHit[]>([]),
  query = ref(''),
  selected = ref<string[]>([])
const restored = shallowRef<{ path: string; id?: string }>()
const diagnostics =
  shallowRef<Awaited<ReturnType<ReturnType<typeof createWorkspaceBackups>['maintenance']>>>()
const auto = computed(() =>
  automaticBackupReport.value?.token === token.value ? automaticBackupReport.value : undefined,
)
const errors = computed(() =>
  [...reports.value, ...(auto.value?.reports ?? [])].filter((report) => report.error),
)
const bytes = formatBytes

// Determinate progress (S11): our own job, or the app-wide automatic one for this library.
const progress = shallowRef<BackupProgress>()
const automaticJob = computed(() =>
  activeBackupJob.value?.token === token.value && activeBackupJob.value.automatic
    ? activeBackupJob.value
    : undefined,
)
const stageLabels: Record<string, string> = {
  preparing: '正在准备…',
  snapshotting: '正在读取学习库…',
  streaming: '正在写入备份…',
  verifying: '正在校验备份…',
  unpacking: '正在解包…',
  finalizing: '正在完成…',
}
const progressLabel = computed(() => {
  const value = progress.value
  if (value) return t(stageLabels[value.stage] ?? '正在处理…')
  if (automaticJob.value) return t('自动备份进行中…')
  return t('正在读取或校验备份…')
})
let stopProgress: (() => void) | undefined

async function act(action: () => Promise<void>) {
  if (!alive || busy.value || !client) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    await action()
  } catch (issue) {
    if (alive) error.value = t(issue instanceof Error ? issue : String(issue))
  } finally {
    if (alive) {
      busy.value = false
      progress.value = undefined
    }
  }
}
async function refresh() {
  const [configuration, list] = await Promise.all([client!.configuration(), client!.list()])
  if (!alive) return
  config.value = configuration
  policy.value = { ...configuration.policy }
  entries.value = list.entries
  reports.value = list.errors
}
onMounted(async () => {
  try {
    if (props.standalone) {
      initialEpoch = workspaceStatus.value?.epoch
      client = createWorkspaceBackups('')
    } else {
      const active = await currentWorkspace()
      if (!alive) return
      initialEpoch = workspaceStatus.value?.epoch
      token.value = active.token
      client = createWorkspaceBackups(active.token)
    }
    const stop = await listenBackupProgress((event) => {
      if (!alive) return
      if (event.job === job.value || event.job === automaticJob.value?.job) progress.value = event
    })
    if (!alive) stop()
    else stopProgress = stop
    if (!props.standalone && props.view !== 'storage') await act(refresh)
  } catch (issue) {
    if (alive) error.value = t(issue instanceof Error ? issue : String(issue))
  }
})
onScopeDispose(() => {
  alive = false
  stopProgress?.()
  if (job.value) void client?.cancel(job.value).catch(() => {})
})
watch(
  () => [workspaceStatus.value?.active?.token, workspaceStatus.value?.epoch] as const,
  ([current, epoch]) => {
    if (
      client &&
      (props.standalone ? !!current || epoch !== initialEpoch : current !== token.value)
    ) {
      alive = false
      if (job.value) void client?.cancel(job.value).catch(() => {})
      preview.value = undefined
      entries.value = []
      config.value = undefined
      busy.value = false
      error.value = t(nativeError('stale-workspace-session'))
    }
  },
  { flush: 'sync' },
)
// Finishing an automatic run refreshes the list so new archives appear without a manual reload.
watch(automaticJob, (value, previous) => {
  if (previous && !value) {
    progress.value = undefined
    if (props.view !== 'storage' && !props.standalone) void act(refresh)
  }
})

async function chooseTarget(slot: number, clear = false) {
  await act(async () => {
    const value = await client!.target(slot, clear)
    if (value && alive) {
      config.value = value
      await refresh()
    }
  })
}
async function backup() {
  if (automaticJob.value) return
  await act(async () => {
    job.value = crypto.randomUUID()
    try {
      const result = await client!.run(job.value)
      await refresh()
      if (alive) {
        reports.value = result
        if (automaticBackupReport.value?.token === token.value)
          automaticBackupReport.value = undefined
        const pruned = result.reduce((sum, report) => sum + (report.backup ? report.pruned : 0), 0)
        if (result.some((report) => report.backup))
          message.value = pruned
            ? t('完整备份已写入并校验，已按保留规则清理 {count} 份旧备份。', { count: pruned })
            : t('完整备份已写入并通过校验。')
      }
    } finally {
      job.value = undefined
    }
  })
}
async function inspect(key?: string) {
  await act(async () => {
    job.value = crypto.randomUUID()
    try {
      const value = await client!.inspect(key, job.value)
      if (value && alive) {
        if (!value.summary.verified) throw new Error(t('备份损坏或校验不一致，未恢复任何内容。'))
        preview.value = value
        query.value = ''
        selected.value = []
        hits.value = []
        searched.value = false
        restored.value = undefined
      }
    } finally {
      job.value = undefined
    }
  })
}
async function search() {
  await act(async () => {
    job.value = crypto.randomUUID()
    try {
      const value = await client!.search(preview.value!.key, query.value, job.value)
      if (alive) {
        hits.value = value
        searched.value = true
        selected.value = []
      }
    } finally {
      job.value = undefined
    }
  })
}
async function restore(onlySelected: boolean) {
  await act(async () => {
    job.value = crypto.randomUUID()
    try {
      const result = await client!.restore(
        preview.value!.key,
        job.value,
        onlySelected ? selected.value : undefined,
      )
      if (result && alive) {
        const value = result.result as { newWorkspaceId?: string; restoredPath?: string }
        restored.value = { path: value?.restoredPath ?? result.path, id: value?.newWorkspaceId }
        message.value = t(
          onlySelected
            ? '所选内容已恢复为文件副本，可重新导入；当前学习库保持不变。'
            : '已恢复为新学习库，当前学习库保持不变。',
        )
      }
    } finally {
      job.value = undefined
    }
  })
}
function toggle(path: string, checked: boolean | 'indeterminate') {
  selected.value =
    checked === true
      ? [...new Set([...selected.value, path])]
      : selected.value.filter((item) => item !== path)
}
const countLabels: Record<string, string> = {
  decks: '卡组',
  notes: '笔记',
  cards: '卡片',
  reviews: '复习记录',
  sources: '学习材料',
  attempts: '练习记录',
  card_drafts: '制卡草稿',
  source_drafts: '材料草稿',
  materialFolders: '材料文件夹',
  materialCollections: '材料集合',
  retired_notes: '已停用笔记',
  retired_cards: '已停用卡片',
  retired_records: '已停用记录',
  media: '学习附件',
  assets: '附件对象',
  savedSearches: '常用筛选',
  practices: '练习记录',
  materialReceipts: '材料导入记录',
  automationReceipts: '自动化操作记录',
  studySettings: '学习设置',
  studyEvents: '学习活动',
  studyActivity: '活跃使用时间',
  fsrsModels: '个人记忆参数',
  values_store: '设置与插件数据',
}
const previewCounts = computed(() => {
  const counts = preview.value?.summary.counts ?? {}
  return Object.fromEntries(
    ['notes', 'cards', 'sources', 'reviews', 'retired_notes', 'card_drafts'].map((key) => [
      key,
      counts[key] ?? 0,
    ]),
  )
})

// Instant-save policy (S9): the switch applies at once; numbers save when committed.
async function savePolicy(next: BackupPolicy, note = '备份规则已保存。') {
  if (!client || !config.value) return
  await act(async () => {
    const value = await client!.policy(next)
    if (alive) {
      config.value = value
      policy.value = { ...value.policy }
      message.value = t(note)
    }
  })
  if (alive && config.value) policy.value = { ...config.value.policy }
}
function setEnabled(enabled: boolean) {
  if (!config.value) return
  void savePolicy(
    { ...config.value.policy, enabled },
    enabled ? '自动备份已开启。' : '自动备份已关闭。',
  )
}
function commitPolicyField(key: Exclude<keyof BackupPolicy, 'enabled'>) {
  const saved = config.value?.policy
  const draft = policy.value
  if (!saved || !draft) return
  const value = draft[key]
  const min = key === 'intervalMinutes' ? 15 : 0
  const max = key === 'intervalMinutes' ? 10080 : 1000
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    policy.value = { ...saved }
    return
  }
  if (saved[key] === Math.round(value)) return
  void savePolicy({ ...saved, [key]: Math.round(value) })
}
const retentionFields = [
  ['hourly', '每小时一份，保留'],
  ['daily', '每天一份，保留'],
  ['weekly', '每周一份，保留'],
  ['monthly', '每月一份，保留'],
] as const
const numberUi = { base: 'text-right tabular-nums' }
const numberFormat = { useGrouping: false, maximumFractionDigits: 0 }

// Target folders and grouping (S12).
function runTime(target: string) {
  const run = config.value?.runs?.[target]
  const value = run?.succeededAt
  if (!value) return undefined
  return new Date(value < 1e12 ? value * 1000 : value).toISOString()
}
const groups = computed(() => {
  const targets = config.value?.targets ?? []
  const result = targets.map((target, index) => ({
    key: `target-${index}`,
    title: index === 0 ? '备份目录' : '额外副本',
    path: target,
    lastSuccess: runTime(target),
    items: entries.value.filter(
      (entry) =>
        entry.targetIndex === index || (entry.targetIndex == null && entry.target === target),
    ),
  }))
  const rest = entries.value.filter((entry) => !result.some((group) => group.items.includes(entry)))
  if (rest.length)
    result.push({ key: 'other', title: '其他位置', path: '', lastSuccess: undefined, items: rest })
  return result
})
const groupPages = ref<Record<string, number>>({})
function visibleItems(group: { key: string; items: BackupEntry[] }) {
  return group.items.slice(0, (groupPages.value[group.key] ?? 1) * 12)
}
function entryTitle(entry: BackupEntry) {
  return entry.label?.trim() || formatSmartDateTime(entry.summary.createdAt)
}
function entryCounts(entry: BackupEntry) {
  const counts = entry.counts ?? {
    notes: entry.summary.counts.notes ?? 0,
    cards: entry.summary.counts.cards ?? 0,
    sources: entry.summary.counts.sources ?? 0,
    reviews: entry.summary.counts.reviews ?? 0,
  }
  return t('{notes} 条笔记 · {cards} 张卡片 · {sources} 份材料 · {reviews} 次复习', counts)
}
const labelTarget = shallowRef<BackupEntry>()
const deleteTarget = shallowRef<BackupEntry>()
function entryMenu(entry: BackupEntry): DropdownMenuItem[][] {
  return [
    [
      {
        label: t('预览与恢复…'),
        icon: 'i-lucide-archive-restore',
        disabled: busy.value,
        onSelect: () => void inspect(entry.key),
      },
    ],
    [
      {
        label: t('在文件管理器中显示'),
        icon: 'i-lucide-folder-open',
        disabled: busy.value,
        onSelect: () => void reveal(entry),
      },
      {
        label: t('重命名标签…'),
        icon: 'i-lucide-pencil',
        disabled: busy.value,
        onSelect: () => (labelTarget.value = entry),
      },
      {
        label: entry.pinned ? t('取消固定') : t('固定'),
        icon: entry.pinned ? 'i-lucide-pin-off' : 'i-lucide-pin',
        disabled: busy.value,
        onSelect: () => void pin(entry),
      },
    ],
    [
      {
        label: t('删除…'),
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        disabled: busy.value,
        onSelect: () => (deleteTarget.value = entry),
      },
    ],
  ]
}
async function reveal(entry: BackupEntry) {
  await act(async () => {
    await client!.reveal(entry.key)
  })
}
async function pin(entry: BackupEntry) {
  await act(async () => {
    await client!.pin(entry.key, !entry.pinned)
    await refresh()
    if (alive)
      message.value = t(
        entry.pinned ? '已取消固定，此备份会按保留规则清理。' : '已固定，此备份不会被自动清理。',
      )
  })
}
async function saveLabel(label: string | null) {
  const entry = labelTarget.value
  if (!entry) return
  await act(async () => {
    await client!.label(entry.key, label)
    await refresh()
    if (alive) labelTarget.value = undefined
  })
}
async function confirmDelete() {
  const entry = deleteTarget.value
  if (!entry) return
  await act(async () => {
    const result = await client!.delete(entry.key)
    await refresh()
    if (alive) {
      deleteTarget.value = undefined
      message.value = t('已删除完整备份，释放 {size}。', { size: bytes(result.freedBytes) })
    }
  })
}

// Overview rows + attention (only when warranted).
const STALE_MS = 7 * 86_400_000
const primaryTarget = computed(() => config.value?.targets[0])
const primaryLast = computed(() => (primaryTarget.value ? runTime(primaryTarget.value) : undefined))
const extraTarget = computed(() => config.value?.targets[1])
const extraLast = computed(() => (extraTarget.value ? runTime(extraTarget.value) : undefined))
const latestEntry = computed(
  () =>
    [...entries.value].sort((a, b) => b.summary.createdAt.localeCompare(a.summary.createdAt))[0],
)
const lastFull = computed(() => primaryLast.value ?? latestEntry.value?.summary.createdAt)
const stale = computed(() => !!lastFull.value && Date.now() - Date.parse(lastFull.value) > STALE_MS)
const attention = computed(() => {
  if (!config.value) return []
  const list: string[] = []
  if (!config.value.targets.length)
    list.push('还没有设置完整备份目录，硬盘故障时快照无法保护学习库。')
  else if (!lastFull.value) list.push('还没有完整备份，建议立即备份一次。')
  else if (stale.value) list.push('完整备份已超过 7 天未执行。')
  if (auto.value?.error) list.push(t(auto.value.error))
  for (const report of errors.value)
    list.push(
      `${abbreviateHomePath(displayFilesystemPath(report.target))} · ${t(nativeError(report.error))}`,
    )
  return list
})
watch(attention, (value) => emit('attention', value), { immediate: true })

// Storage tab: check + vacuum (S13: releasing space runs the integrity check first when needed).
const retiredHighlight = shallowRef<string[]>([])
const maintain = (vacuum = false) =>
  act(async () => {
    if (vacuum && diagnostics.value?.integrity !== 'ok') {
      const checked = await client!.maintenance(false)
      if (!alive) return
      diagnostics.value = checked
      if (checked.integrity !== 'ok') return
    }
    const value = await client!.maintenance(vacuum)
    if (alive) {
      const before = diagnostics.value?.databaseBytes
      diagnostics.value = value
      if (vacuum)
        message.value =
          before !== undefined && before > value.databaseBytes
            ? t('已释放 {size} 磁盘空间。', { size: bytes(before - value.databaseBytes) })
            : t('学习库已整理，没有可释放的空间。')
      logs?.appendLog({
        level: value.integrity === 'ok' ? 'info' : 'warning',
        channel: 'workspace',
        summary: '学习库检查与空间释放',
        raw: value,
      })
      if (vacuum) emit('changed')
    }
  })
async function showRetired(ids: string[]) {
  retiredHighlight.value = ids
  await nextTick()
  document
    .getElementById('backup-retired-notes')
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <SettingGroup
    v-if="standalone"
    :title="t('从完整备份恢复')"
    :description="
      t('从之前保存的完整备份（.repeaty-workspace）创建新的学习库文件夹，不影响已有数据。')
    "
    :aria-busy="busy"
    class="recovery-standalone"
  >
    <template #actions>
      <UiButton variant="primary" :disabled="busy || !alive" @click="inspect()">
        <ArchiveRestore :size="16" />{{ t('打开完整备份') }}
      </UiButton>
    </template>
    <UiNotice v-if="!notifications && error" tone="error">{{ error }}</UiNotice>
    <UiNotice v-if="!notifications && message && !preview" tone="success">{{ message }}</UiNotice>
    <div v-if="busy" class="bk-progress recovery-progress" role="status">
      <div class="bk-progress-head">
        <span>{{ progressLabel }}</span>
        <UiButton v-if="job" variant="ghost" @click="client?.cancel(job)">{{ t('取消') }}</UiButton>
      </div>
      <UiProgress v-if="progress" :model-value="progress.percent" :max="100" />
    </div>
  </SettingGroup>

  <!-- 概览: status rows rendered inside the host's grouped list. -->
  <template v-else-if="view === 'overview'">
    <li class="bk-row">
      <span
        class="bk-dot"
        :class="
          !config
            ? 'is-off'
            : !config.targets.length || stale || errors.length || auto?.error
              ? 'is-warn'
              : lastFull
                ? 'is-ok'
                : 'is-warn'
        "
        aria-hidden="true"
      />
      <div class="bk-row-main">
        <p class="bk-row-title">{{ t('完整备份') }}</p>
        <p v-if="automaticJob || (busy && job)" class="bk-row-sub">
          {{ t('自动备份进行中…') }}
          <span v-if="progress" class="bk-num">{{ progress.percent }}%</span>
        </p>
        <p v-else-if="config && config.targets.length" class="bk-row-sub bk-num">
          <span v-if="lastFull" :title="formatFullDateTime(lastFull)">
            {{ t('最近 {time}', { time: formatRelativeTime(lastFull) }) }}
          </span>
          <span v-else>{{ t('尚未备份') }}</span>
          ·
          <span :title="displayFilesystemPath(primaryTarget!)">{{
            abbreviateHomePath(displayFilesystemPath(primaryTarget!))
          }}</span>
          · {{ t(config.policy.enabled ? '自动备份已开启' : '自动备份未开启') }}
        </p>
        <p v-else class="bk-row-sub">{{ t('未设置备份目录') }}</p>
      </div>
      <div class="bk-row-actions">
        <UiButton variant="ghost" class="bk-link" @click="emit('openTab', 'full')">
          {{ t('管理') }}
        </UiButton>
        <UiButton
          v-if="config && !config.targets.length"
          variant="primary"
          :disabled="busy"
          @click="chooseTarget(0)"
        >
          <FolderOpen :size="16" aria-hidden="true" />{{ t('选择备份目录…') }}
        </UiButton>
        <UiButton
          v-else
          variant="primary"
          :disabled="busy || !config || !!automaticJob"
          @click="backup"
        >
          <Archive :size="16" aria-hidden="true" />{{
            automaticJob ? t('自动备份进行中…') : t('立即备份')
          }}
        </UiButton>
      </div>
    </li>
    <li class="bk-row">
      <span class="bk-dot" :class="extraTarget ? 'is-ok' : 'is-off'" aria-hidden="true" />
      <div class="bk-row-main">
        <p class="bk-row-title">{{ t('额外副本') }}</p>
        <p v-if="extraTarget" class="bk-row-sub bk-num">
          <span v-if="extraLast" :title="formatFullDateTime(extraLast)">
            {{ t('最近 {time}', { time: formatRelativeTime(extraLast) }) }} ·
          </span>
          <span :title="displayFilesystemPath(extraTarget)">{{
            abbreviateHomePath(displayFilesystemPath(extraTarget))
          }}</span>
        </p>
        <p v-else class="bk-row-sub">{{ t('未设置，可在另一块磁盘或同步盘保存第二份') }}</p>
      </div>
      <div class="bk-row-actions">
        <UiButton
          v-if="!extraTarget"
          variant="secondary"
          :disabled="busy || !config?.targets.length"
          @click="chooseTarget(1)"
        >
          {{ t('设置…') }}
        </UiButton>
        <UiButton v-else variant="ghost" class="bk-link" @click="emit('openTab', 'full')">
          {{ t('管理') }}
        </UiButton>
      </div>
    </li>
  </template>

  <!-- 存储空间: desktop-only maintenance, attachments and retired notes. -->
  <div v-else-if="view === 'storage'" class="bk-stack recovery-storage" :aria-busy="busy">
    <UiNotice v-if="!notifications && error" tone="error">{{ error }}</UiNotice>
    <UiNotice v-if="!notifications && message" tone="success">{{ message }}</UiNotice>
    <WorkspaceAttachments
      embedded
      @focus-snapshots="emit('focusSnapshots', $event)"
      @show-retired="showRetired"
    />
    <RetiredNotesPanel :highlight="retiredHighlight" @changed="emit('changed')" />
    <section class="bk-section" aria-labelledby="bk-maintenance-title">
      <div class="bk-section-head">
        <h2 id="bk-maintenance-title" class="bk-section-title">{{ t('学习库检查与空间释放') }}</h2>
      </div>
      <ul class="bk-group">
        <li class="bk-row">
          <span
            class="bk-dot"
            :class="!diagnostics ? 'is-off' : diagnostics.integrity === 'ok' ? 'is-ok' : 'is-warn'"
            aria-hidden="true"
          />
          <div class="bk-row-main" role="status">
            <p class="bk-row-title">
              {{
                t(
                  !diagnostics
                    ? '尚未检查'
                    : diagnostics.integrity === 'ok'
                      ? '学习库完好'
                      : '需要检查',
                )
              }}
            </p>
            <p v-if="diagnostics" class="bk-row-sub bk-num">
              {{ t('当前占用') }} {{ bytes(diagnostics.databaseBytes) }} · {{ t('可释放空间') }}
              {{ bytes(diagnostics.reclaimableBytes) }}
            </p>
            <p v-else class="bk-row-sub">
              {{ t('检查是否完好并释放已删除内容占用的空间，不会删除学习内容。') }}
            </p>
          </div>
          <div class="bk-row-actions">
            <UiButton variant="secondary" :disabled="busy" @click="maintain()">
              {{ t('检查学习库是否完好') }}
            </UiButton>
            <UiButton
              variant="secondary"
              :disabled="busy || (!!diagnostics && diagnostics.integrity !== 'ok')"
              @click="maintain(true)"
            >
              {{ t('释放磁盘空间') }}
            </UiButton>
          </div>
        </li>
      </ul>
      <p class="bk-footnote">
        {{ t('释放磁盘空间会先检查学习库；操作期间写入会短暂等待。') }}
      </p>
    </section>
  </div>

  <!-- 完整备份 tab. -->
  <div v-else class="bk-stack recovery-stack" :aria-busy="busy">
    <div class="bk-toolbar" role="toolbar" :aria-label="t('完整备份工具栏')">
      <UiButton
        variant="primary"
        :disabled="busy || !config?.targets.length || !!automaticJob"
        @click="backup"
      >
        <Archive :size="16" aria-hidden="true" />{{
          automaticJob ? t('自动备份进行中…') : t('立即备份')
        }}
      </UiButton>
      <UiButton variant="secondary" :disabled="busy || !alive" @click="inspect()">
        <ArchiveRestore :size="16" aria-hidden="true" />{{ t('打开完整备份') }}
      </UiButton>
      <span class="bk-toolbar-spacer" />
      <UiButton variant="ghost" :disabled="busy" @click="act(refresh)">
        <RefreshCw :size="15" aria-hidden="true" />{{ t('刷新') }}
      </UiButton>
    </div>

    <UiNotice v-if="!notifications && error" tone="error">{{ error }}</UiNotice>
    <UiNotice v-if="!notifications && message && !preview" tone="success">{{ message }}</UiNotice>
    <div
      v-if="(busy && !preview) || automaticJob"
      class="bk-progress recovery-progress"
      role="status"
    >
      <div class="bk-progress-head">
        <span>
          {{ progressLabel }}
          <span v-if="progress" class="bk-num">{{ progress.percent }}%</span>
        </span>
        <UiButton v-if="job" variant="ghost" @click="client?.cancel(job)">{{ t('取消') }}</UiButton>
      </div>
      <UiProgress
        :model-value="progress ? progress.percent : null"
        :max="100"
        :aria-label="progressLabel"
      />
    </div>
    <div v-for="(item, index) in attention" :key="index" class="bk-notice" role="status">
      <AlertCircle :size="16" aria-hidden="true" />
      <p>{{ item }}</p>
    </div>

    <section v-if="config" class="bk-section" aria-labelledby="bk-targets-title">
      <div class="bk-section-head">
        <h2 id="bk-targets-title" class="bk-section-title">{{ t('备份位置') }}</h2>
      </div>
      <ul class="bk-group recovery-targets">
        <li v-for="(target, index) in config.targets" :key="target" class="bk-row">
          <FolderOpen :size="18" class="recovery-target-icon" aria-hidden="true" />
          <div class="bk-row-main">
            <p class="bk-row-title">{{ t(index === 0 ? '备份目录' : '额外副本') }}</p>
            <p class="bk-row-sub" :title="displayFilesystemPath(target)">
              {{ abbreviateHomePath(displayFilesystemPath(target)) }}
            </p>
          </div>
          <div class="bk-row-actions">
            <UiButton variant="ghost" :disabled="busy" @click="chooseTarget(index)">
              {{ t('更换') }}
            </UiButton>
            <UiButton variant="ghost" :disabled="busy" @click="chooseTarget(index, true)">
              {{ t('移除位置') }}
            </UiButton>
          </div>
        </li>
        <li v-if="config.targets.length < 2" class="bk-row">
          <FolderOpen :size="18" class="recovery-target-icon" aria-hidden="true" />
          <div class="bk-row-main">
            <p class="bk-row-title">
              {{ t(config.targets.length ? '额外副本' : '备份目录') }}
            </p>
            <p class="bk-row-sub">
              {{
                t(
                  config.targets.length
                    ? '可选：在另一块磁盘或同步盘保存第二份'
                    : '选择独立目录保存完整备份。使用另一块磁盘可减少设备故障造成的损失。',
                )
              }}
            </p>
          </div>
          <div class="bk-row-actions">
            <UiButton
              :variant="config.targets.length ? 'secondary' : 'primary'"
              :disabled="busy"
              @click="chooseTarget(config.targets.length)"
            >
              {{ t(config.targets.length ? '添加额外副本位置' : '选择备份目录') }}
            </UiButton>
          </div>
        </li>
      </ul>
    </section>

    <section v-if="config && policy" class="bk-section recovery-policy">
      <div class="bk-section-head">
        <h2 class="bk-section-title">{{ t('自动备份') }}</h2>
      </div>
      <div class="sheet-form">
        <div class="sheet-group">
          <div class="sheet-row">
            <label class="sheet-row-label" for="recovery-auto">{{ t('应用运行时自动备份') }}</label>
            <div class="sheet-row-control">
              <USwitch
                id="recovery-auto"
                :model-value="config.policy.enabled"
                :disabled="busy || !config.targets.length"
                @update:model-value="setEnabled($event === true)"
              />
            </div>
          </div>
          <div class="sheet-row">
            <label class="sheet-row-label" for="recovery-interval">{{ t('间隔（分钟）') }}</label>
            <div class="sheet-row-control">
              <UInputNumber
                id="recovery-interval"
                v-model="policy.intervalMinutes"
                class="sheet-number"
                orientation="vertical"
                :min="15"
                :max="10080"
                :step="15"
                :format-options="numberFormat"
                :ui="numberUi"
                :disabled="busy"
                @blur="commitPolicyField('intervalMinutes')"
                @update:model-value="commitPolicyField('intervalMinutes')"
              />
              <!-- Reserves the unit column so every stepper shares one right edge. -->
              <span class="sheet-value recovery-unit-spacer" aria-hidden="true">{{
                t('份备份')
              }}</span>
            </div>
          </div>
          <div v-for="[key, label] in retentionFields" :key="key" class="sheet-row">
            <label class="sheet-row-label" :for="`recovery-${key}`">{{ t(label) }}</label>
            <div class="sheet-row-control">
              <UInputNumber
                :id="`recovery-${key}`"
                v-model="policy[key]"
                class="sheet-number"
                orientation="vertical"
                :min="0"
                :max="1000"
                :step="1"
                :format-options="numberFormat"
                :ui="numberUi"
                :disabled="busy"
                @blur="commitPolicyField(key)"
                @update:model-value="commitPolicyField(key)"
              />
              <span class="sheet-value">{{ t('份备份') }}</span>
            </div>
          </div>
        </div>
        <p class="sheet-group-footnote">
          {{
            t(
              '修改即时生效。每个时间段保留最新一份，按 UTC 分组，始终保留最新备份；已固定的备份不参与清理。新备份校验成功后才清理旧备份；移除位置不会删除文件。',
            )
          }}
        </p>
      </div>
    </section>

    <section
      v-for="group in groups"
      :key="group.key"
      class="bk-section"
      :aria-label="t(group.title)"
    >
      <div class="bk-section-head">
        <h2 class="bk-section-title">
          {{ t(group.title) }}
          <span
            v-if="group.path"
            class="bk-section-meta"
            :title="displayFilesystemPath(group.path)"
          >
            · {{ abbreviateHomePath(displayFilesystemPath(group.path)) }}
          </span>
        </h2>
        <span class="bk-section-meta">
          <template v-if="group.lastSuccess">
            {{ t('最近成功 {time}', { time: formatRelativeTime(group.lastSuccess) }) }} ·
          </template>
          {{ t('{count} 份', { count: group.items.length }) }}
        </span>
      </div>
      <ul v-if="group.items.length" class="bk-group recovery-list">
        <li
          v-for="entry in visibleItems(group)"
          :key="entry.key"
          class="bk-row recovery-entry"
          tabindex="0"
          :aria-label="entryTitle(entry)"
          @dblclick="inspect(entry.key)"
          @keydown.enter.prevent="inspect(entry.key)"
        >
          <span class="bk-snap-icon" :class="{ 'is-pinned': entry.pinned }" aria-hidden="true">
            <Pin v-if="entry.pinned" :size="14" />
            <Archive v-else :size="14" />
          </span>
          <div class="bk-row-main">
            <p class="bk-row-title" :title="formatFullDateTime(entry.summary.createdAt)">
              {{ entryTitle(entry) }}
              <span v-if="entry.label" class="bk-section-meta">
                · {{ formatSmartDateTime(entry.summary.createdAt) }}
              </span>
            </p>
            <p class="bk-row-sub bk-num">
              {{ entryCounts(entry) }} · {{ bytes(entry.summary.totalBytes) }}
            </p>
          </div>
          <UDropdownMenu :items="entryMenu(entry)" :content="{ align: 'end' }">
            <UiIconButton :label="t('备份操作')" :disabled="busy" @click.stop>
              <Ellipsis :size="16" aria-hidden="true" />
            </UiIconButton>
          </UDropdownMenu>
        </li>
      </ul>
      <p v-else class="bk-footnote">
        {{ t('此位置还没有完整备份。也可以打开其他设备保存的 .repeaty-workspace 文件。') }}
      </p>
      <UiButton
        v-if="visibleItems(group).length < group.items.length"
        variant="ghost"
        class="bk-link recovery-more"
        @click="groupPages[group.key] = (groupPages[group.key] ?? 1) + 1"
      >
        {{ t('显示更多') }}
      </UiButton>
    </section>
    <p v-if="config && !config.targets.length && !entries.length" class="bk-footnote">
      {{ t('也可以打开其他设备保存的 .repeaty-workspace 文件，恢复为新学习库。') }}
    </p>
  </div>

  <SnapshotRenameDialog
    v-if="labelTarget"
    :title="t('重命名备份标签')"
    :initial="labelTarget.label ?? ''"
    :placeholder="formatSmartDateTime(labelTarget.summary.createdAt)"
    :busy="busy"
    @close="labelTarget = undefined"
    @save="saveLabel"
  />
  <AppModal
    v-if="deleteTarget"
    :title="t('删除此完整备份？')"
    size="sm"
    role="alertdialog"
    :busy="busy"
    @close="deleteTarget = undefined"
  >
    <p class="confirmation-text">
      {{
        t('将删除 {time} 的完整备份文件（{size}），无法恢复。当前学习库不会改变。', {
          time: formatFullDateTime(deleteTarget.summary.createdAt),
          size: bytes(deleteTarget.summary.totalBytes),
        })
      }}
    </p>
    <template #footer>
      <UiButton variant="secondary" :disabled="busy" @click="deleteTarget = undefined">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="danger" :busy="busy" @click="confirmDelete">{{ t('删除') }}</UiButton>
    </template>
  </AppModal>

  <AppModal
    v-if="preview"
    :title="t('预览完整备份')"
    size="lg"
    :busy="busy"
    :error="error"
    @close="preview = undefined"
  >
    <div class="recovery-preview">
      <p class="bk-meta-line">
        <strong>{{ formatFullDateTime(preview.summary.createdAt) }}</strong> · {{ t('校验通过') }} ·
        {{ bytes(preview.summary.totalBytes) }}
      </p>
      <p
        class="bk-meta-line recovery-path"
        :title="displayFilesystemPath(preview.summary.archivePath)"
      >
        {{ abbreviateHomePath(displayFilesystemPath(preview.summary.archivePath)) }}
      </p>
      <dl class="recovery-counts">
        <div v-for="(count, key) in previewCounts" :key="key">
          <dt>{{ t(countLabels[key] ?? key) }}</dt>
          <dd>{{ count }}</dd>
        </div>
      </dl>
      <p class="form-note">
        {{
          t(
            '恢复会在所选位置创建新的学习库文件夹，不覆盖当前库。完整恢复保留记录与调度，插件需在本设备重新信任。',
          )
        }}
      </p>
      <div v-if="busy" class="bk-progress" role="status">
        <div class="bk-progress-head">
          <span>
            {{ progressLabel }}
            <span v-if="progress" class="bk-num">{{ progress.percent }}%</span>
          </span>
        </div>
        <UiProgress :model-value="progress ? progress.percent : null" :max="100" />
      </div>
      <form class="recovery-search" @submit.prevent="search">
        <UiInput
          v-model="query"
          icon="i-lucide-search"
          :placeholder="t('搜索备份中的标题或正文')"
          :aria-label="t('搜索备份中的标题或正文')"
          maxlength="200"
          :disabled="busy"
        />
        <UiButton type="submit" variant="secondary" :disabled="busy">
          <Search :size="16" />{{ t('搜索') }}
        </UiButton>
      </form>
      <ul v-if="hits.length" class="recovery-hits">
        <li v-for="(hit, index) in hits" :key="hit.restoreKey ?? `${hit.store}:${hit.id}:${index}`">
          <UiCheckbox
            v-if="hit.restoreKey"
            :model-value="selected.includes(hit.restoreKey)"
            :aria-label="t('选择 {title}', { title: hit.title })"
            :disabled="busy"
            @update:model-value="toggle(hit.restoreKey!, $event)"
          />
          <div>
            <strong>{{ hit.title }}</strong>
            <UiStatus v-if="hit.retired" tone="neutral" class="recovery-hit-badge">
              {{ t('已停用') }}
            </UiStatus>
            <UiStatus
              v-if="hit.store.startsWith('history.')"
              tone="neutral"
              class="recovery-hit-badge"
            >
              {{ t('快照中的历史版本') }}
            </UiStatus>
            <p>{{ hit.excerpt }}</p>
          </div>
        </li>
      </ul>
      <p v-if="searched && !hits.length" class="form-note" role="status">
        {{ t('此备份中没有匹配的内容。') }}
      </p>
      <p v-if="hits.length === 100" class="form-note">{{ t('显示前 100 项，请缩小搜索范围。') }}</p>
      <p v-if="selected.length" class="form-note">
        {{ t('所选内容恢复为可导入的文件副本及附件，不合并当前库的调度或历史。') }}
      </p>
      <div v-if="restored" class="recovery-result" role="status">
        <p>{{ message }}</p>
        <p class="recovery-path">{{ displayFilesystemPath(restored.path) }}</p>
        <UiButton
          v-if="restored.id"
          variant="secondary"
          :disabled="busy"
          @click="act(() => recentWorkspace(restored!.path, restored!.id!))"
        >
          {{ t('打开恢复的学习库') }}
        </UiButton>
      </div>
    </div>
    <template #footer-start>
      <UiButton v-if="job" variant="ghost" @click="client?.cancel(job)">
        {{ t('取消') }}
      </UiButton>
    </template>
    <template #footer>
      <UiButton variant="secondary" :disabled="busy || !selected.length" @click="restore(true)">
        {{ t('恢复所选文件副本') }}
      </UiButton>
      <UiButton variant="primary" :disabled="busy" @click="restore(false)">
        {{ t('恢复为新学习库（不覆盖当前库）') }}
      </UiButton>
    </template>
  </AppModal>
</template>

<style scoped>
.recovery-standalone {
  margin-bottom: 0;
}
.recovery-target-icon {
  flex-shrink: 0;
  color: var(--ui-text-muted);
}
.recovery-entry {
  cursor: default;
  outline: none;
}
.recovery-entry:hover {
  background: var(--app-fill-subtle);
}
.recovery-entry:focus-visible {
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--ui-primary) 45%, transparent);
}
.recovery-more {
  justify-self: start;
  margin-left: 0.25rem;
}
.recovery-unit-spacer {
  visibility: hidden;
}
.recovery-path {
  overflow-wrap: anywhere;
  color: var(--ui-text-muted);
}
.recovery-preview {
  display: grid;
  gap: 1rem;
}
.recovery-preview p {
  margin: 0;
}
/* Hairline-divided stat row (tabular numbers) instead of grey boxes. */
.recovery-counts {
  display: flex;
  flex-wrap: wrap;
  margin: 0;
}
.recovery-counts > div {
  display: grid;
  flex: 1 1 6rem;
  gap: 0.125rem;
  padding: 0.125rem 0.875rem;
}
.recovery-counts > div:first-child {
  padding-left: 0;
}
.recovery-counts > div + div {
  border-left: 1px solid var(--ui-border-muted);
}
.recovery-counts dt {
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
}
.recovery-counts dd {
  margin: 0;
  font-size: var(--font-size-headline);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
}
.recovery-search {
  display: flex;
  gap: 0.75rem;
}
.recovery-search > :first-child {
  flex: 1;
  min-width: 0;
}
.recovery-hits {
  list-style: none;
  padding: 0;
  margin: 0;
  max-height: 38vh;
  overflow: auto;
  border: 1px solid var(--ui-border-muted);
  border-radius: 8px;
  background: var(--ui-bg);
}
.recovery-hits li {
  display: flex;
  gap: 0.75rem;
  padding: 0.75rem 0.875rem;
}
.recovery-hits li + li {
  border-top: 1px solid var(--ui-border-muted);
}
.recovery-hits li > div {
  min-width: 0;
}
.recovery-hits p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  margin-top: 0.375rem;
}
.recovery-hit-badge {
  margin-left: 0.5rem;
}
.recovery-result {
  display: grid;
  gap: 0.625rem;
  padding: 0.75rem 0.875rem;
  border-radius: 10px;
  background: var(--app-accent-tint);
}
@media (max-width: 850px) {
  .recovery-search {
    flex-wrap: wrap;
  }
}
</style>
