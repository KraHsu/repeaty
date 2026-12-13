<script setup lang="ts">
import { computed, nextTick, onUnmounted, reactive, shallowRef, watch } from 'vue'
import { AlertTriangle, Check, ChevronDown, Circle, Eye, Terminal } from '@lucide/vue'
import AppModal from '../components/AppModal.vue'
import CardContent from '../components/CardContent.vue'
import { UiButton, UiCollapsible, UiNotice, UiStatus } from '../components/ui'
import type { InlineMedia } from '../core/inline-media'
import type { Media } from '../core/model'
import { t } from '../i18n'
import { useOptionalLogs } from '../logs'
import SyncConflictCardPreview from './SyncConflictCardPreview.vue'
import {
  computeWordDiff,
  diffTags,
  fieldLabel,
  formatRelativeTime,
  formatScheduleSummary,
  formatTechnicalJson,
  friendlySyncMessage,
  groupConflicts,
  isDeleteEditConflict,
  isMarkdownFieldConflict,
  isScheduleConflict,
  isStructuralConflict,
  isTextFieldConflict,
  shortDeviceId,
  storeLabel,
  summarizeRecordFields,
  type ConflictGroup,
  type DiffSegment,
  type RecordFieldSummary,
  type ScheduleSummary,
  type TagDiffEntry,
} from './conflict-display'
import type { SyncAction, SyncConflictItem, SyncConflictRecordPreview, SyncUiState } from './ui'

interface Props {
  open: boolean
  state: SyncUiState
  busy: boolean
  unavailable: boolean
  deckNames?: ReadonlyMap<string, string>
  media?: readonly Media[]
  getMedia?: (id: string) => Promise<Blob | undefined>
  runAction: (action: SyncAction) => Promise<boolean>
}

interface Emits {
  close: []
}

interface SideViewModel {
  choice: 'local' | 'remote'
  title: string
  timestamp: string
  missing: boolean
  schedule: ScheduleSummary | null
  tags: TagDiffEntry[] | null
  diff: DiffSegment[] | null
  rawText: string | null
  inlineMedia: InlineMedia | undefined
  recordPreview: SyncConflictRecordPreview | null
  recordFields: RecordFieldSummary[] | null
  scalar: string | null
}

interface FieldViewModel {
  item: SyncConflictItem
  fieldTitle: string
  isSchedule: boolean
  isDeleteEdit: boolean
  deleteEditNote: string
  hasDiff: boolean
  canRenderPreview: boolean
  format: 'plain' | 'markdown'
  mode: 'diff' | 'preview'
  sides: [SideViewModel, SideViewModel]
  technicalJson: string
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const logs = useOptionalLogs()
const selectedKey = shallowRef<string | null>(null)
const batchApplying = shallowRef(false)
const loggedStructuralIds = new Set<string>()
const fieldModes = reactive<Record<string, 'diff' | 'preview'>>({})
const groupPreviewOpen = reactive<Record<string, boolean>>({})

const groups = computed(() => groupConflicts(props.state.conflicts))
const resolvableItems = computed(() =>
  props.state.conflicts.filter((entry) => !isStructuralConflict(entry)),
)
const resolvedCount = computed(
  () => resolvableItems.value.filter((entry) => Boolean(entry.choice)).length,
)
const totalResolvableCount = computed(() => resolvableItems.value.length)
const unresolvedResolvableCount = computed(() => totalResolvableCount.value - resolvedCount.value)
const hasAnyChoice = computed(() => resolvedCount.value > 0)
const hasStructuralConflict = computed(() =>
  props.state.conflicts.some((entry) => isStructuralConflict(entry)),
)
const applyCount = computed(
  () =>
    props.state.previewSummary?.total ||
    props.state.preview?.changes ||
    props.state.pending ||
    totalResolvableCount.value,
)
const canApply = computed(
  () =>
    !props.unavailable &&
    !batchApplying.value &&
    !props.state.blockedReason &&
    !hasStructuralConflict.value &&
    unresolvedResolvableCount.value === 0 &&
    (props.state.pending > 0 || Boolean(props.state.preview) || resolvedCount.value > 0),
)

const activeGroup = computed<ConflictGroup | undefined>(() => {
  if (!groups.value.length) return undefined
  if (selectedKey.value) {
    const matched = groups.value.find((group) => group.key === selectedKey.value)
    if (matched) return matched
  }
  return groups.value.find((group) => !group.allResolved) ?? groups.value[0]
})

const modalTitle = computed(() => {
  if (totalResolvableCount.value > 0) {
    return t('处理同步冲突 · 已选 {resolved}/{total}', {
      resolved: resolvedCount.value,
      total: totalResolvableCount.value,
    })
  }
  if (hasStructuralConflict.value) return t('结构冲突说明')
  return t('处理同步冲突')
})

const activeAffectedRecords = computed(() => {
  if (!activeGroup.value?.isStructure) return []
  const seen = new Set<string>()
  const records: Array<{ key: string; store: string; recordId: string; reason: string }> = []
  for (const item of activeGroup.value.items) {
    for (const rec of item.affectedRecords ?? []) {
      const key = `${rec.store}\0${rec.recordId}\0${rec.reason}`
      if (seen.has(key)) continue
      seen.add(key)
      records.push({ key, ...rec })
    }
  }
  return records
})

const activeStructureJson = computed(() =>
  activeGroup.value?.isStructure ? formatTechnicalJson(activeGroup.value.items) : '',
)

const activeGroupPreview = computed<{
  shared: SyncConflictRecordPreview | null
  local: SyncConflictRecordPreview | null
  remote: SyncConflictRecordPreview | null
  compareSides: boolean
  defaultOpen: boolean
  label: string
} | null>(() => {
  const group = activeGroup.value
  if (!group || group.isStructure) return null
  const shared = group.items.find((item) => item.contextPreview)?.contextPreview ?? null
  const local = group.items.find((item) => item.localPreview)?.localPreview ?? null
  const remote = group.items.find((item) => item.remotePreview)?.remotePreview ?? null
  if (!shared && !local && !remote) return null

  const hasDeleteEdit = group.items.some((item) => isDeleteEditConflict(item))
  const hasTextConflict = group.items.some((item) => isTextFieldConflict(item))
  const compareSides = Boolean(
    local && remote && (hasTextConflict || JSON.stringify(local) !== JSON.stringify(remote)),
  )
  // Avoid redundant top preview when every item in the group is already a delete-edit whole-record preview.
  if (
    hasDeleteEdit &&
    group.items.every(
      (item) => isDeleteEditConflict(item) && (item.localPreview || item.remotePreview),
    )
  ) {
    return null
  }
  const kind = (shared ?? local ?? remote)!.kind
  const label = kind === 'source' ? t('材料预览') : t('卡片预览')
  return {
    shared: shared ?? local ?? remote,
    local,
    remote,
    compareSides,
    defaultOpen: !hasTextConflict && !hasDeleteEdit,
    label,
  }
})

const isActiveGroupPreviewOpen = computed({
  get() {
    const group = activeGroup.value
    const preview = activeGroupPreview.value
    if (!group || !preview) return false
    return Object.hasOwn(groupPreviewOpen, group.key)
      ? Boolean(groupPreviewOpen[group.key])
      : preview.defaultOpen
  },
  set(value: boolean) {
    const group = activeGroup.value
    if (!group) return
    groupPreviewOpen[group.key] = value
  },
})

function setFieldMode(itemId: string, mode: 'diff' | 'preview') {
  fieldModes[itemId] = mode
}

function buildSideView(
  item: SyncConflictItem,
  choice: 'local' | 'remote',
  value: unknown,
  updatedAt: string | undefined,
  sidePreview: SyncConflictRecordPreview | undefined,
): SideViewModel {
  const shortId = shortDeviceId(item.remoteDeviceId)
  const title =
    choice === 'local'
      ? t('这台设备')
      : shortId
        ? t('另一台设备 · {id}', { id: shortId })
        : t('另一台设备')
  const rel = formatRelativeTime(updatedAt)
  const timestamp = rel ? t('{time}修改', { time: rel }) : ''
  const missing = value === null || value === undefined
  const schedule = isScheduleConflict(item) ? formatScheduleSummary(value) : null
  const tags = item.fields.includes('tags') ? diffTags(item.base, value) : null
  const diff =
    isTextFieldConflict(item) && typeof item.base === 'string' && typeof value === 'string'
      ? computeWordDiff(item.base, value)
      : null
  const rawText = isMarkdownFieldConflict(item) && typeof value === 'string' ? value : null
  const previewSource = sidePreview ?? item.contextPreview
  const inlineMedia =
    previewSource && previewSource.kind !== 'source' ? previewSource.inlineMedia : undefined
  const recordPreview =
    !schedule && !tags && !diff && rawText === null && !missing && sidePreview ? sidePreview : null
  const recordFields =
    !schedule && !tags && !diff && rawText === null && !recordPreview
      ? summarizeRecordFields(value, props.deckNames)
      : null

  let scalar: string | null = null
  if (!schedule && !tags && !diff && rawText === null && !recordPreview && !recordFields) {
    if (value === undefined) scalar = t('此字段不存在')
    else if (value === null) scalar = t('此记录已删除')
    else if (item.fields.includes('deckId') && typeof value === 'string') {
      scalar = props.deckNames?.get(value) ?? shortDeviceId(value)
    } else if (item.fields.includes('suspended') && typeof value === 'boolean') {
      scalar = t(value ? '已暂停' : '未暂停')
    } else if (typeof value === 'string') {
      scalar = value || t('空值')
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      scalar = String(value)
    }
  }

  return {
    choice,
    title,
    timestamp,
    missing,
    schedule,
    tags,
    diff,
    rawText,
    inlineMedia,
    recordPreview,
    recordFields,
    scalar,
  }
}

const activeFieldViews = computed<FieldViewModel[]>(() => {
  if (!activeGroup.value || activeGroup.value.isStructure) return []
  return activeGroup.value.items.map((item) => {
    const isDeleteEdit = isDeleteEditConflict(item)
    const localMissing = item.local === null || item.local === undefined
    const deleteEditNote = isDeleteEdit
      ? localMissing
        ? t(
            '这台设备删除了这条记录。选择保留将恢复记录与历史；选择删除则会保持退役，评分历史仍保留在退役记录中。',
          )
        : t(
            '另一台设备删除了这条记录。选择保留将继续保留记录与历史；选择删除则会退役该记录，评分历史仍保留在退役记录中。',
          )
      : ''
    const localSide = buildSideView(
      item,
      'local',
      item.local,
      item.localUpdatedAt,
      item.localPreview,
    )
    const remoteSide = buildSideView(
      item,
      'remote',
      item.remote,
      item.remoteUpdatedAt,
      item.remotePreview,
    )
    const hasDiff = Boolean(localSide.diff || remoteSide.diff)
    const canRenderPreview = Boolean(
      isMarkdownFieldConflict(item) && (localSide.rawText !== null || remoteSide.rawText !== null),
    )
    const defaultMode: 'diff' | 'preview' = hasDiff ? 'diff' : 'preview'
    const mode = fieldModes[item.id] ?? defaultMode
    return {
      item,
      fieldTitle: item.fields.map(fieldLabel).join('、') || t('整个记录'),
      isSchedule: isScheduleConflict(item),
      isDeleteEdit,
      deleteEditNote,
      hasDiff,
      canRenderPreview,
      format: item.format ?? 'markdown',
      mode,
      sides: [localSide, remoteSide],
      technicalJson: formatTechnicalJson({
        base: item.base,
        local: item.local,
        remote: item.remote,
      }),
    }
  })
})

let alive = true
let generation = 0

function logStructuralConflicts(items: readonly SyncConflictItem[]) {
  if (!logs) return
  for (const item of items) {
    if (!isStructuralConflict(item) || loggedStructuralIds.has(item.id)) continue
    loggedStructuralIds.add(item.id)
    logs.appendLog({
      level: 'warning',
      channel: 'sync',
      summary: t('这批更新暂时无法合入'),
      raw: formatTechnicalJson({
        id: item.id,
        store: item.store,
        recordId: item.recordId,
        affectedRecords: item.affectedRecords ?? [],
        local: item.local,
        remote: item.remote,
      }),
    })
  }
}

watch(
  () => [props.open, props.state.conflicts] as const,
  ([isOpen, conflicts]) => {
    if (isOpen) {
      logStructuralConflicts(conflicts)
      if (!selectedKey.value && groups.value.length) {
        const firstUnresolved = groups.value.find((group) => !group.allResolved) ?? groups.value[0]
        selectedKey.value = firstUnresolved?.key ?? null
      }
    }
  },
  { immediate: true },
)

watch(
  () => `${props.state.available}/${props.state.deviceId}/${props.state.groupId ?? ''}`,
  () => {
    generation++
    selectedKey.value = null
    batchApplying.value = false
    loggedStructuralIds.clear()
    for (const key of Object.keys(fieldModes)) delete fieldModes[key]
    for (const key of Object.keys(groupPreviewOpen)) delete groupPreviewOpen[key]
  },
)

onUnmounted(() => {
  alive = false
  generation++
})

function groupStatusText(group: ConflictGroup): string {
  if (group.isStructure) return t('暂无法合入')
  if (group.uniformChoice === 'local') return t('已选：这台设备')
  if (group.uniformChoice === 'remote') return t('已选：另一台设备')
  if (group.allResolved) return t('已选：混合')
  return t('{count} 处不同', { count: group.totalCount })
}

async function chooseSide(item: SyncConflictItem, choice: 'local' | 'remote') {
  if (props.unavailable || batchApplying.value || isStructuralConflict(item)) return
  await props.runAction({ type: 'resolve', id: item.id, choice })
}

async function chooseAllInGroup(group: ConflictGroup, choice: 'local' | 'remote') {
  if (props.unavailable || batchApplying.value || group.isStructure) return
  const current = generation
  const ids = group.items.filter((entry) => !isStructuralConflict(entry)).map((entry) => entry.id)
  if (!ids.length) return
  batchApplying.value = true
  try {
    for (const id of ids) {
      if (!alive || current !== generation) return
      const stillPresent = props.state.conflicts.find(
        (entry) => entry.id === id && !isStructuralConflict(entry),
      )
      if (!stillPresent || stillPresent.choice === choice) continue
      const ok = await props.runAction({ type: 'resolve', id, choice })
      if (!ok) break
    }
  } finally {
    if (alive && current === generation) batchApplying.value = false
  }
}

async function resetAllChoices() {
  if (props.unavailable || batchApplying.value) return
  await props.runAction({ type: 'resetChoices' })
}

async function exportDiagnostics() {
  if (props.unavailable || batchApplying.value) return
  logStructuralConflicts(props.state.conflicts)
  await props.runAction({ type: 'diagnostics' })
  logs?.openLogPanel({ channel: 'sync' })
}

async function applyUpdates() {
  if (!canApply.value) return
  const current = generation
  const ok = await props.runAction({ type: 'apply' })
  await nextTick()
  if (
    ok &&
    alive &&
    current === generation &&
    props.state.conflicts.length === 0 &&
    !props.state.preview
  ) {
    emit('close')
  }
}
</script>

<template>
  <AppModal
    v-if="open"
    :title="modalTitle"
    :busy="busy || batchApplying"
    wide
    @close="emit('close')"
  >
    <UiNotice v-if="state.message && !state.error" tone="info" class="sync-modal-notice">
      {{ friendlySyncMessage(state.message) }}
    </UiNotice>

    <div v-if="groups.length" class="sync-conflict-layout">
      <nav class="sync-conflict-sidebar" :aria-label="t('冲突记录列表')">
        <ul class="sync-conflict-nav">
          <li v-for="group in groups" :key="group.key">
            <button
              type="button"
              class="sync-conflict-nav-item"
              :class="{
                'sync-conflict-nav-item--active': activeGroup?.key === group.key,
                'sync-conflict-nav-item--resolved': group.allResolved,
                'sync-conflict-nav-item--structure': group.isStructure,
              }"
              :aria-current="activeGroup?.key === group.key ? 'true' : undefined"
              @click="selectedKey = group.key"
            >
              <span class="sync-conflict-nav-icon" aria-hidden="true">
                <AlertTriangle v-if="group.isStructure" :size="15" />
                <Check v-else-if="group.allResolved" :size="15" />
                <Circle v-else :size="12" />
              </span>
              <span class="sync-conflict-nav-copy">
                <span class="sync-conflict-nav-title">{{ group.title }}</span>
                <span class="sync-conflict-nav-meta">
                  {{ storeLabel(group.store) }} · {{ groupStatusText(group) }}
                </span>
              </span>
            </button>
          </li>
        </ul>
      </nav>

      <section v-if="activeGroup" class="sync-conflict-detail">
        <template v-if="activeGroup.isStructure">
          <UiNotice tone="warning" :title="t('这批更新暂时无法合入')">
            {{
              t(
                '另一台设备的部分修改与这台设备上的学习库结构无法同时成立（例如一边调整了卡片类型或变体，另一边删除了关联的笔记或卡组）。为保护学习记录，双方版本均原样保留，未合入任何内容。',
              )
            }}
          </UiNotice>

          <div v-if="activeAffectedRecords.length" class="sync-structure-section">
            <h3 class="sync-conflict-subheading">
              {{ t('受影响的记录（{count}）', { count: activeAffectedRecords.length }) }}
            </h3>
            <ul class="sync-affected-list">
              <li v-for="rec in activeAffectedRecords" :key="rec.key" class="sync-affected-item">
                <span class="sync-affected-store">{{ storeLabel(rec.store) }}</span>
                <code v-if="rec.recordId" class="sync-affected-id">{{
                  shortDeviceId(rec.recordId)
                }}</code>
                <span class="sync-affected-reason">{{ t(rec.reason) }}</span>
              </li>
            </ul>
          </div>

          <div class="sync-structure-section">
            <h3 class="sync-conflict-subheading">{{ t('可以尝试以下操作') }}</h3>
            <ol class="sync-next-steps">
              <li>{{ t('先在另一台设备上同步一次，再回到这里点击「立即同步」。') }}</li>
              <li>{{ t('点击下方「重置所有选择」重新选择冲突版本。') }}</li>
              <li>{{ t('点击「导出诊断到日志」以便排查问题。') }}</li>
            </ol>
            <div class="sync-structure-actions">
              <UiButton
                variant="secondary"
                :disabled="unavailable || batchApplying"
                @click="exportDiagnostics"
              >
                <Terminal :size="15" aria-hidden="true" />
                {{ t('导出诊断到日志') }}
              </UiButton>
            </div>
          </div>

          <UiCollapsible class="sync-tech-details">
            <template #default="{ open: detailsOpen }">
              <UiButton variant="ghost" :aria-expanded="detailsOpen">
                {{ t('技术详情') }}
                <ChevronDown
                  :size="15"
                  :class="{ 'sync-chevron-open': detailsOpen }"
                  aria-hidden="true"
                />
              </UiButton>
            </template>
            <template #content>
              <pre class="sync-tech-code">{{ activeStructureJson }}</pre>
            </template>
          </UiCollapsible>
        </template>

        <template v-else>
          <header class="sync-detail-header">
            <div class="sync-detail-title-block">
              <h3 class="sync-detail-title">{{ activeGroup.title }}</h3>
              <p class="sync-detail-meta">
                {{ storeLabel(activeGroup.store) }} ·
                {{ t('{count} 处不同', { count: activeGroup.totalCount }) }}
              </p>
            </div>
            <div v-if="activeGroup.items.length > 1" class="sync-record-quick">
              <UiButton
                variant="secondary"
                :disabled="unavailable || batchApplying"
                @click="chooseAllInGroup(activeGroup, 'local')"
              >
                {{ t('整条用这台') }}
              </UiButton>
              <UiButton
                variant="secondary"
                :disabled="unavailable || batchApplying"
                @click="chooseAllInGroup(activeGroup, 'remote')"
              >
                {{ t('整条用另一台') }}
              </UiButton>
            </div>
          </header>

          <p class="sync-detail-guide">
            {{ t('为每处不同选择保留哪一边，全部选完后即可合入。') }}
          </p>

          <UiCollapsible
            v-if="activeGroupPreview"
            v-model:open="isActiveGroupPreviewOpen"
            :unmount-on-hide="false"
            class="sync-context-preview"
          >
            <template #default="{ open: previewOpen }">
              <UiButton
                variant="ghost"
                type="button"
                class="sync-context-preview-trigger"
                :aria-expanded="previewOpen"
              >
                <Eye :size="15" aria-hidden="true" />
                <span>{{ activeGroupPreview.label }}</span>
                <ChevronDown
                  :size="15"
                  class="sync-context-preview-chevron"
                  :class="{ 'sync-chevron-open': previewOpen }"
                  aria-hidden="true"
                />
              </UiButton>
            </template>
            <template #content>
              <div
                v-if="
                  activeGroupPreview.compareSides &&
                  activeGroupPreview.local &&
                  activeGroupPreview.remote
                "
                class="sync-preview-compare"
              >
                <div class="sync-preview-compare-col">
                  <span class="sync-preview-compare-heading">{{ t('这台设备') }}</span>
                  <SyncConflictCardPreview
                    :preview="activeGroupPreview.local"
                    :media="media"
                    :get-media="getMedia"
                    compact
                  />
                </div>
                <div class="sync-preview-compare-col">
                  <span class="sync-preview-compare-heading">{{ t('另一台设备') }}</span>
                  <SyncConflictCardPreview
                    :preview="activeGroupPreview.remote"
                    :media="media"
                    :get-media="getMedia"
                    compact
                  />
                </div>
              </div>
              <SyncConflictCardPreview
                v-else-if="activeGroupPreview.shared"
                :preview="activeGroupPreview.shared"
                :media="media"
                :get-media="getMedia"
              />
            </template>
          </UiCollapsible>

          <div class="sync-field-list">
            <article
              v-for="field in activeFieldViews"
              :key="field.item.id"
              class="sync-field-block"
            >
              <div class="sync-field-header">
                <h4 class="sync-field-title">{{ field.fieldTitle }}</h4>
                <div class="sync-field-header-tools">
                  <div
                    v-if="field.hasDiff && field.canRenderPreview"
                    class="sync-view-toggle"
                    role="group"
                    :aria-label="t('预览方式')"
                  >
                    <button
                      type="button"
                      class="sync-view-toggle-btn"
                      :class="{ 'is-active': field.mode === 'diff' }"
                      :aria-pressed="field.mode === 'diff'"
                      @click="setFieldMode(field.item.id, 'diff')"
                    >
                      {{ t('差异对比') }}
                    </button>
                    <button
                      type="button"
                      class="sync-view-toggle-btn"
                      :class="{ 'is-active': field.mode === 'preview' }"
                      :aria-pressed="field.mode === 'preview'"
                      @click="setFieldMode(field.item.id, 'preview')"
                    >
                      {{ t('渲染预览') }}
                    </button>
                  </div>
                  <UiStatus v-if="field.item.choice" tone="success">
                    {{
                      field.item.choice === 'local' ? t('已选：这台设备') : t('已选：另一台设备')
                    }}
                  </UiStatus>
                </div>
              </div>

              <UiNotice v-if="field.isSchedule" tone="info">
                {{ t('两边的评分历史都会保留，这里只决定之后的安排。') }}
              </UiNotice>

              <UiNotice v-else-if="field.isDeleteEdit" tone="info">
                {{ field.deleteEditNote }}
              </UiNotice>

              <p v-if="field.hasDiff && field.mode === 'diff'" class="sync-diff-legend">
                {{ t('相对原始版本：绿色为新增，红色为删除。') }}
              </p>

              <div class="sync-radio-grid" role="radiogroup" :aria-label="field.fieldTitle">
                <button
                  v-for="side in field.sides"
                  :key="side.choice"
                  type="button"
                  role="radio"
                  class="sync-radio-card"
                  :class="{ 'sync-radio-card--selected': field.item.choice === side.choice }"
                  :aria-checked="field.item.choice === side.choice"
                  :disabled="unavailable || batchApplying"
                  @click="chooseSide(field.item, side.choice)"
                >
                  <span class="sync-radio-head">
                    <span class="sync-radio-indicator" aria-hidden="true">
                      <Check v-if="field.item.choice === side.choice" :size="12" />
                    </span>
                    <span class="sync-radio-title">{{ side.title }}</span>
                    <span v-if="side.timestamp" class="sync-radio-time">{{ side.timestamp }}</span>
                    <span v-if="field.item.choice === side.choice" class="sync-radio-selected-tag">
                      {{ t('已选择') }}
                    </span>
                  </span>

                  <div class="sync-radio-body">
                    <p v-if="field.isDeleteEdit && side.missing" class="sync-delete-copy">
                      {{
                        side.choice === 'local'
                          ? t('这台设备删除了这条记录，评分历史保留在退役记录中。')
                          : t('另一台设备删除了这条记录，评分历史保留在退役记录中。')
                      }}
                    </p>

                    <dl v-else-if="side.schedule" class="sync-schedule-summary">
                      <div class="sync-schedule-row">
                        <dt class="sync-schedule-label">{{ t('下次复习时间') }}</dt>
                        <dd class="sync-schedule-val">
                          <span>{{ side.schedule.dueRelative }}</span>
                          <span class="sync-schedule-exact">{{ side.schedule.dueExact }}</span>
                        </dd>
                      </div>
                      <div v-if="side.schedule.interval" class="sync-schedule-row">
                        <dt class="sync-schedule-label">{{ t('复习间隔') }}</dt>
                        <dd>{{ side.schedule.interval }}</dd>
                      </div>
                      <div class="sync-schedule-row">
                        <dt class="sync-schedule-label">{{ t('复习次数') }}</dt>
                        <dd>{{ side.schedule.reps }}</dd>
                      </div>
                      <div class="sync-schedule-row">
                        <dt class="sync-schedule-label">{{ t('遗忘次数') }}</dt>
                        <dd>{{ side.schedule.lapses }}</dd>
                      </div>
                      <div v-if="side.schedule.lastRating" class="sync-schedule-row">
                        <dt class="sync-schedule-label">{{ t('上次评分') }}</dt>
                        <dd class="sync-rating-pill" :data-tone="side.schedule.lastRating.tone">
                          {{ side.schedule.lastRating.label }}
                        </dd>
                      </div>
                    </dl>

                    <div v-else-if="side.tags" class="sync-tag-list">
                      <span
                        v-for="tag in side.tags"
                        :key="`${tag.status}-${tag.tag}`"
                        class="sync-tag-chip"
                        :class="{
                          'sync-diff-add': tag.status === 'add',
                          'sync-diff-del': tag.status === 'del',
                        }"
                      >
                        {{
                          tag.status === 'add'
                            ? `+${tag.tag}`
                            : tag.status === 'del'
                              ? `-${tag.tag}`
                              : tag.tag
                        }}
                      </span>
                      <span v-if="!side.tags.length" class="sync-empty-val">{{ t('空值') }}</span>
                    </div>

                    <div v-else-if="side.diff && field.mode === 'diff'" class="sync-conflict-text">
                      <template v-for="(seg, idx) in side.diff" :key="idx">
                        <ins v-if="seg.type === 'add'" class="sync-diff-add">{{ seg.text }}</ins>
                        <del v-else-if="seg.type === 'del'" class="sync-diff-del">{{
                          seg.text
                        }}</del>
                        <span v-else>{{ seg.text }}</span>
                      </template>
                    </div>

                    <div v-else-if="side.rawText !== null" class="sync-conflict-markdown">
                      <CardContent
                        v-if="side.rawText.trim()"
                        :text="side.rawText"
                        :format="field.format"
                        :inline-media="side.inlineMedia"
                        :get-media="getMedia"
                      />
                      <span v-else class="sync-empty-val">{{ t('空值') }}</span>
                    </div>

                    <SyncConflictCardPreview
                      v-else-if="side.recordPreview"
                      :preview="side.recordPreview"
                      :media="media"
                      :get-media="getMedia"
                      compact
                    />

                    <dl v-else-if="side.recordFields" class="sync-record-summary">
                      <div
                        v-for="row in side.recordFields"
                        :key="row.label"
                        class="sync-record-row"
                        :class="{ 'sync-record-row--block': row.markdown }"
                      >
                        <dt class="sync-record-label">{{ row.label }}</dt>
                        <dd class="sync-record-val">
                          <div v-if="row.markdown" class="sync-conflict-markdown">
                            <CardContent
                              :text="row.value"
                              format="markdown"
                              :get-media="getMedia"
                            />
                          </div>
                          <template v-else>{{ row.value }}</template>
                        </dd>
                      </div>
                    </dl>

                    <div v-else-if="side.scalar !== null" class="sync-conflict-text">
                      {{ side.scalar }}
                    </div>

                    <p v-else class="sync-empty-val">{{ t('查看详情') }}</p>
                  </div>
                </button>
              </div>

              <UiCollapsible class="sync-tech-details">
                <template #default="{ open: detailsOpen }">
                  <UiButton variant="ghost" :aria-expanded="detailsOpen">
                    {{ t('技术详情') }}
                    <ChevronDown
                      :size="15"
                      :class="{ 'sync-chevron-open': detailsOpen }"
                      aria-hidden="true"
                    />
                  </UiButton>
                </template>
                <template #content>
                  <div class="sync-tech-body">
                    <p v-if="field.item.recordId" class="sync-tech-id">{{ field.item.recordId }}</p>
                    <pre class="sync-tech-code">{{ field.technicalJson }}</pre>
                  </div>
                </template>
              </UiCollapsible>
            </article>
          </div>
        </template>
      </section>
    </div>

    <UiNotice v-if="state.blockedReason" tone="warning" class="sync-modal-blocked">
      {{ t(state.blockedReason) }}
    </UiNotice>

    <template #footer>
      <div class="sync-conflict-footer">
        <div class="sync-conflict-footer-left">
          <UiButton
            v-if="hasAnyChoice || hasStructuralConflict"
            variant="ghost"
            :disabled="unavailable || batchApplying"
            @click="resetAllChoices"
          >
            {{ t('重置所有选择') }}
          </UiButton>
        </div>
        <div class="sync-conflict-footer-right">
          <UiButton variant="ghost" :disabled="busy || batchApplying" @click="emit('close')">
            {{ t('关闭') }}
          </UiButton>
          <UiButton variant="primary" :disabled="!canApply" @click="applyUpdates">
            {{
              state.blockedReason
                ? t('复习/编辑结束后可合入')
                : t('合入 {count} 项更新', { count: applyCount })
            }}
          </UiButton>
        </div>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.sync-modal-notice {
  margin-bottom: 1rem;
  white-space: pre-line;
}
.sync-conflict-layout {
  display: grid;
  grid-template-columns: 15rem minmax(0, 1fr);
  gap: 1.25rem;
  min-width: 0;
}
.sync-conflict-sidebar {
  border-right: 1px solid var(--ui-border-muted);
  padding-right: 1rem;
  min-width: 0;
}
.sync-conflict-nav {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.375rem;
}
.sync-conflict-nav-item {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  width: 100%;
  padding: 0.625rem 0.75rem;
  text-align: left;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ui-text);
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--ease-standard),
    border-color var(--motion-fast) var(--ease-standard);
}
.sync-conflict-nav-item:hover {
  background: var(--app-fill-subtle);
}
.sync-conflict-nav-item--active {
  background: var(--app-selected);
  border-color: var(--ui-border-accented);
}
.sync-conflict-nav-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.125rem;
  height: 1.25rem;
  flex-shrink: 0;
  color: var(--ui-warning);
}
.sync-conflict-nav-item--resolved .sync-conflict-nav-icon {
  color: var(--ui-success);
}
.sync-conflict-nav-copy {
  display: grid;
  gap: 0.15rem;
  min-width: 0;
}
.sync-conflict-nav-title {
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sync-conflict-nav-meta {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.sync-conflict-detail {
  display: grid;
  align-content: start;
  gap: 1rem;
  min-width: 0;
}
.sync-detail-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.sync-detail-title-block {
  display: grid;
  gap: 0.2rem;
  min-width: 0;
}
.sync-detail-title {
  margin: 0;
  font-size: var(--font-size-headline);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}
.sync-detail-meta,
.sync-detail-guide,
.sync-diff-legend {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
.sync-record-quick {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.sync-field-list {
  display: grid;
  gap: 1.25rem;
}
.sync-field-block {
  display: grid;
  gap: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--ui-border-muted);
}
.sync-field-block:first-child {
  padding-top: 0;
  border-top: 0;
}
.sync-field-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.sync-field-header-tools {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.sync-view-toggle {
  display: inline-flex;
  gap: 0.125rem;
  padding: 0.125rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-sm);
  background: var(--app-panel-mid);
}
.sync-view-toggle-btn {
  padding: 0.2rem 0.6rem;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--ease-standard),
    color var(--motion-fast) var(--ease-standard);
}
.sync-view-toggle-btn:hover {
  color: var(--ui-text);
}
.sync-view-toggle-btn.is-active {
  background: var(--ui-bg);
  color: var(--ui-text);
  box-shadow: var(--shadow-card);
}
.sync-context-preview {
  display: grid;
  gap: 0.625rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.sync-context-preview-trigger {
  width: 100%;
  justify-content: flex-start;
  gap: 0.45rem;
  padding: 0.15rem 0.25rem;
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
}
.sync-context-preview-chevron {
  margin-left: auto;
  transition: transform var(--motion-fast) var(--ease-standard);
}
.sync-preview-compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.sync-preview-compare-col {
  display: grid;
  align-content: start;
  gap: 0.35rem;
  min-width: 0;
}
.sync-preview-compare-heading {
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text-muted);
}
.sync-field-title,
.sync-conflict-subheading {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
}
.sync-radio-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.sync-radio-card {
  display: grid;
  align-content: start;
  gap: 0.625rem;
  padding: 0.875rem;
  text-align: left;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
  color: var(--ui-text);
  cursor: pointer;
  min-width: 0;
  transition:
    background-color var(--motion-fast) var(--ease-standard),
    border-color var(--motion-fast) var(--ease-standard);
}
.sync-radio-card:hover:not(:disabled) {
  background: var(--app-fill-subtle);
  border-color: var(--ui-border-accented);
}
.sync-radio-card--selected {
  border-color: var(--ui-primary);
  background: var(--app-accent-tint);
}
.sync-radio-card:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
}
.sync-radio-card:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.sync-radio-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}
.sync-radio-indicator {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.05rem;
  height: 1.05rem;
  border-radius: var(--radius-xs);
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
  color: var(--ui-text-inverted);
  flex-shrink: 0;
}
.sync-radio-card--selected .sync-radio-indicator {
  border-color: var(--ui-primary);
  background: var(--ui-primary);
}
.sync-radio-title {
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-semibold);
}
.sync-radio-time {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.sync-radio-selected-tag {
  margin-left: auto;
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  color: var(--ui-primary);
}
.sync-radio-body {
  min-width: 0;
  max-height: 24rem;
  overflow: auto;
  overscroll-behavior: contain;
  font-size: var(--font-size-control);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.sync-conflict-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sync-conflict-markdown {
  overflow-wrap: anywhere;
}
.sync-conflict-markdown :deep(p:first-child) {
  margin-top: 0;
}
.sync-conflict-markdown :deep(p:last-child) {
  margin-bottom: 0;
}
.sync-diff-add {
  background: var(--diff-add-bg);
  color: var(--diff-add-fg);
  text-decoration: none;
  border-radius: 3px;
  padding: 0 2px;
}
.sync-diff-del {
  background: var(--diff-del-bg);
  color: var(--diff-del-fg);
  text-decoration: line-through;
  border-radius: 3px;
  padding: 0 2px;
}
.sync-delete-copy,
.sync-empty-val {
  margin: 0;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
}
.sync-schedule-summary,
.sync-record-summary {
  display: grid;
  gap: 0.45rem;
  margin: 0;
}
.sync-schedule-row,
.sync-record-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.25rem 0.75rem;
}
.sync-schedule-label,
.sync-record-label {
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
}
.sync-schedule-val {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  justify-content: flex-end;
  margin: 0;
}
.sync-schedule-exact {
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
}
.sync-record-row--block {
  flex-direction: column;
  align-items: stretch;
  gap: 0.25rem;
}
.sync-record-val {
  margin: 0;
  overflow-wrap: anywhere;
}
.sync-rating-pill {
  margin: 0;
  font-weight: var(--font-weight-medium);
}
.sync-rating-pill[data-tone='again'] {
  color: var(--app-rating-again-fg);
}
.sync-rating-pill[data-tone='hard'] {
  color: var(--app-rating-hard-fg);
}
.sync-rating-pill[data-tone='good'] {
  color: var(--app-rating-good-fg);
}
.sync-rating-pill[data-tone='easy'] {
  color: var(--app-rating-easy-fg);
}
.sync-tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.sync-tag-chip {
  display: inline-flex;
  align-items: center;
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-caption);
  background: var(--app-fill-subtle);
}
.sync-structure-section {
  display: grid;
  gap: 0.5rem;
}
.sync-affected-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.4rem;
}
.sync-affected-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-sm);
  background: var(--app-fill-subtle);
  font-size: var(--font-size-meta);
}
.sync-affected-store {
  font-weight: var(--font-weight-semibold);
}
.sync-affected-id {
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.sync-affected-reason {
  color: var(--ui-text-muted);
}
.sync-next-steps {
  margin: 0;
  padding-left: 1.25rem;
  display: grid;
  gap: 0.35rem;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  line-height: 1.6;
}
.sync-structure-actions {
  padding-top: 0.25rem;
}
.sync-tech-details {
  margin-top: 0.25rem;
}
.sync-tech-body {
  display: grid;
  gap: 0.5rem;
  padding-top: 0.5rem;
}
.sync-tech-id {
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.sync-tech-code {
  margin: 0;
  max-height: 18rem;
  overflow: auto;
  padding: 0.75rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-sm);
  background: var(--app-fill-subtle);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sync-chevron-open {
  transform: rotate(180deg);
}
.sync-modal-blocked {
  margin-top: 1rem;
}
.sync-conflict-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.sync-conflict-footer-left,
.sync-conflict-footer-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
@media (max-width: 760px) {
  .sync-conflict-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .sync-conflict-sidebar {
    border-right: 0;
    border-bottom: 1px solid var(--ui-border-muted);
    padding-right: 0;
    padding-bottom: 0.75rem;
  }
  .sync-radio-grid,
  .sync-preview-compare {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
