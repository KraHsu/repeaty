<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, shallowRef, watch } from 'vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import {
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  Laptop,
  Layers,
  LockKeyhole,
  Monitor,
  Plus,
  Server,
  Terminal,
  X,
} from '@lucide/vue'
import AppModal from '../components/AppModal.vue'
import {
  SettingField,
  SettingGroup,
  UiButton,
  UiCollapsible,
  UiNotice,
  UiProgress,
  UiStatus,
} from '../components/ui'
import { isPristineStarterLibrary } from '../core/starter/detect'
import { useOptionalApplication } from '../app/context'
import { useOptionalShellBridge } from '../app/shell-bridge'
import { desktopEdition } from '../edition'
import { t } from '../i18n'
import { useOptionalLogs } from '../logs'
import SyncConflictReview from './SyncConflictReview.vue'
import SyncInviteDialog from './SyncInviteDialog.vue'
import SyncSetupWizard from './SyncSetupWizard.vue'
import {
  formatPreviewSummary,
  formatRelativeTime,
  formatStageLabel,
  friendlySyncMessage,
  isStructuralConflict,
  parseRelayHost,
  shortDeviceId,
} from './conflict-display'
import { isValidRelayUrl, syncUiKey, type SyncAction, type SyncDeviceInfo } from './ui'

const controller = inject(syncUiKey, undefined)
const app = useOptionalApplication()
const shellBridge = useOptionalShellBridge()
const logs = useOptionalLogs()

const deckNames = computed(
  () => new Map((app?.library.value.decks ?? []).map((deck) => [deck.id, deck.name])),
)
const libraryMedia = computed(() => app?.library.value.media ?? [])
const pristineStarter = computed(() =>
  Boolean(app?.library.value && isPristineStarterLibrary(app.library.value)),
)

const state = computed(() => controller?.state.value)
const pendingAction = shallowRef<SyncAction['type'] | null>(null)
const cancelling = shallowRef(false)
const localError = shallowRef('')
const lastDiagnosticsLogId = shallowRef<number | null>(null)

const wizardStep3 = shallowRef(false)
const wizardStarting = shallowRef(false)
const wizardJoining = shallowRef(false)
const inviteModalOpen = shallowRef(false)
const conflictModalOpen = shallowRef(false)
const serverModalOpen = shallowRef(false)
const leaving = shallowRef(false)
const advancedOpen = shallowRef(false)
const copiedField = shallowRef<'device' | 'group' | null>(null)

// Server change modal state
const serverUrl = shallowRef('')
const serverUrlError = shallowRef('')
const serverToken = shallowRef('')
const serverClearToken = shallowRef(false)
const serverModalError = shallowRef('')
const serverSaving = shallowRef(false)

const busy = computed(
  () => !!pendingAction.value || cancelling.value || state.value?.phase === 'busy',
)
const unavailable = computed(() => !state.value?.available || busy.value)
const canSync = computed(
  () =>
    !!state.value?.groupId &&
    !!state.value.enabled &&
    !state.value.paused &&
    !!state.value.relayUrl,
)
const isConfigured = computed(() =>
  Boolean(
    state.value?.available &&
    state.value.groupId &&
    state.value.enabled &&
    !wizardStep3.value &&
    !wizardStarting.value,
  ),
)
const scope = computed(
  () => `${state.value?.available}/${state.value?.deviceId ?? ''}/${state.value?.groupId ?? ''}`,
)

const hasStructuralConflict = computed(
  () => state.value?.conflicts.some((entry) => isStructuralConflict(entry)) ?? false,
)
const unresolvedConflictCount = computed(() => {
  const current = state.value
  if (!current) return 0
  if (typeof current.unresolvedConflictCount === 'number') return current.unresolvedConflictCount
  return current.conflicts.filter((entry) => isStructuralConflict(entry) || !entry.choice).length
})
const conflictActionCount = computed(
  () => unresolvedConflictCount.value || state.value?.conflicts.length || 0,
)
const pendingUpdateCount = computed(
  () =>
    state.value?.previewSummary?.total ||
    state.value?.preview?.changes ||
    state.value?.pending ||
    0,
)
const previewBreakdown = computed(() => formatPreviewSummary(state.value?.previewSummary))

const stageLabel = computed(() => formatStageLabel(state.value?.stage, state.value?.progress))
const progressPercent = computed<number | null>(() => {
  const progress = state.value?.progress
  if (!progress || progress.total <= 0) return null
  return Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100)))
})

const displayError = computed(() => {
  const raw = localError.value || state.value?.error || ''
  return raw ? friendlySyncMessage(raw) : ''
})

const lastSyncedLabel = computed(() => {
  const rel = formatRelativeTime(state.value?.lastSyncedAt)
  return rel || t('尚未同步')
})

const outgoingLabel = computed(() => {
  const count = state.value?.outgoingCount ?? 0
  return count > 0 ? t('{count} 项本地改动待上传', { count }) : t('本机改动已上传')
})

const statusBadge = computed<{
  tone: 'neutral' | 'success' | 'warning' | 'danger' | 'busy'
  label: string
}>(() => {
  const current = state.value
  if (!current) return { tone: 'neutral', label: t('尚未启用同步') }
  if (busy.value) return { tone: 'busy', label: stageLabel.value }
  if (current.phase === 'error' || displayError.value) {
    return { tone: 'danger', label: t('同步出错') }
  }
  if (current.paused) return { tone: 'neutral', label: t('同步已暂停') }
  if (!current.relayUrl) return { tone: 'warning', label: t('未配置同步服务器') }
  if (unresolvedConflictCount.value > 0 || hasStructuralConflict.value) {
    return {
      tone: 'warning',
      label: t('需要处理 {count} 处冲突', { count: conflictActionCount.value }),
    }
  }
  if (current.pending > 0) {
    return {
      tone: 'neutral',
      label: t('有 {count} 项更新待合入', { count: pendingUpdateCount.value }),
    }
  }
  return { tone: 'success', label: t('已是最新') }
})

const showPendingSection = computed(() =>
  Boolean(state.value && (state.value.pending > 0 || state.value.conflicts.length > 0)),
)

const deviceList = computed<SyncDeviceInfo[]>(() => {
  const current = state.value
  if (!current) return []
  if (current.devices?.length) return current.devices
  return current.deviceId ? [{ id: current.deviceId, current: true }] : []
})

const serverSummary = computed(() => {
  const current = state.value
  if (!current?.relayUrl) return t('尚未配置同步服务器')
  const host = parseRelayHost(current.relayUrl)
  const tokenText = current.hasAccessToken ? t('已配置访问令牌') : t('未配置访问令牌')
  return `${host} · ${tokenText}`
})

const moreMenuItems = computed<DropdownMenuItem[]>(() => {
  const current = state.value
  if (!current) return []
  return [
    {
      label: current.paused ? t('恢复同步') : t('暂停同步'),
      icon: current.paused ? 'i-lucide-play' : 'i-lucide-pause',
      disabled: unavailable.value,
      onSelect: () => {
        void run({ type: current.paused ? 'resume' : 'pause' })
      },
    },
    {
      label: t('运行诊断'),
      icon: 'i-lucide-activity',
      disabled: unavailable.value,
      onSelect: () => {
        advancedOpen.value = true
        void run({ type: 'diagnostics' })
      },
    },
  ]
})

const unavailableNotice = computed(() =>
  desktopEdition || !controller
    ? t('请先打开桌面工作目录。')
    : t(
        '浏览器只读试用模式不支持设备同步，不会向原目录写入任何数据。如需同步，请切换回浏览器学习库。',
      ),
)

let alive = true
let generation = 0

watch(scope, (_next, previous) => {
  const prevParts = previous?.split('/') ?? []
  const nextParts = scope.value.split('/')
  const transitioningFromWizardSetup =
    (wizardStep3.value || wizardStarting.value || wizardJoining.value) &&
    prevParts[0] === nextParts[0] &&
    prevParts[1] === nextParts[1] &&
    !prevParts[2] &&
    Boolean(nextParts[2])

  if (transitioningFromWizardSetup) return

  generation++
  pendingAction.value = null
  cancelling.value = false
  localError.value = ''
  wizardStep3.value = false
  wizardStarting.value = false
  wizardJoining.value = false
  inviteModalOpen.value = false
  conflictModalOpen.value = false
  serverModalOpen.value = false
  leaving.value = false
  copiedField.value = null
  serverToken.value = ''
  serverClearToken.value = false
  serverUrlError.value = ''
  serverModalError.value = ''
  serverSaving.value = false
})

watch(
  () => state.value?.diagnostics,
  (report) => {
    if (!report) {
      lastDiagnosticsLogId.value = null
      return
    }
    lastDiagnosticsLogId.value =
      logs?.appendLog({
        level: report.issues.length ? 'warning' : 'info',
        channel: 'sync',
        summary: report.issues.length
          ? t('同步诊断完成：协议 v{protocol}，记录了 {count} 项近期问题。', {
              protocol: report.protocol,
              count: report.issues.length,
            })
          : t('同步诊断完成：协议 v{protocol}，当前未发现错误。', {
              protocol: report.protocol,
            }),
        raw: report.rawJson,
      }) ?? null
  },
)

function onOpenConflictsEvent() {
  shellBridge?.consumePendingSyncConflicts?.()
  if (state.value?.available && state.value.conflicts.length > 0) {
    conflictModalOpen.value = true
  }
}

onMounted(() => {
  window.addEventListener('repeaty:open-sync-conflicts', onOpenConflictsEvent)
  if (shellBridge?.consumePendingSyncConflicts?.()) {
    onOpenConflictsEvent()
  }
})

onUnmounted(() => {
  alive = false
  generation++
  window.removeEventListener('repeaty:open-sync-conflicts', onOpenConflictsEvent)
  serverToken.value = ''
  if (controller?.state.value.invite) {
    void controller.run({ type: 'clearInvite' }).catch(() => {})
  }
})

async function run(action: SyncAction): Promise<boolean> {
  if (!controller || !state.value?.available) return false
  if (action.type === 'setAutoApply' || action.type === 'clearInvite') {
    try {
      await controller.run(action)
      return true
    } catch {
      return false
    }
  }
  if (busy.value && action.type !== 'cancel') return false
  if (action.type === 'cancel' && cancelling.value) return false
  if (
    action.type === 'apply' &&
    (state.value.blockedReason || unresolvedConflictCount.value > 0 || hasStructuralConflict.value)
  ) {
    return false
  }

  const current = generation
  const startingInWizard = action.type === 'start' && !isConfigured.value
  if (startingInWizard) wizardStarting.value = true
  if (action.type === 'cancel') cancelling.value = true
  else pendingAction.value = action.type
  localError.value = ''
  try {
    await controller.run(action)
    const ok = alive && current === generation && controller.state.value.phase !== 'error'
    if (ok && startingInWizard) wizardStep3.value = true
    return ok
  } catch {
    // Transport exceptions may contain tokens or invitation keys. Only render safe copy.
    if (alive && current === generation) localError.value = '同步操作未完成，请重试。'
    return false
  } finally {
    if (alive && current === generation) {
      if (startingInWizard) wizardStarting.value = false
      if (action.type === 'cancel') cancelling.value = false
      else if (pendingAction.value === action.type) pendingAction.value = null
    }
  }
}

async function joinAndSync(
  invite: string,
  options?: { clearPristineStarter?: boolean },
): Promise<boolean> {
  const current = generation
  wizardJoining.value = true
  try {
    const joined = await run({
      type: 'join',
      invite,
      ...(options?.clearPristineStarter ? { clearPristineStarter: true } : {}),
    })
    if (!joined || !alive || current !== generation) return false
    await run({ type: 'exchange' })
    return true
  } finally {
    if (alive && current === generation) wizardJoining.value = false
  }
}

function toggleAutoApply(enabled: boolean) {
  void run({ type: 'setAutoApply', enabled })
}

function openServerModal() {
  serverUrl.value = state.value?.relayUrl ?? ''
  serverUrlError.value = ''
  serverToken.value = ''
  serverClearToken.value = false
  serverModalError.value = ''
  serverModalOpen.value = true
}

function updateServerUrl(value: unknown) {
  serverUrl.value = String(value)
  serverUrlError.value = ''
  serverModalError.value = ''
}

function updateServerToken(value: unknown) {
  serverToken.value = String(value)
  serverModalError.value = ''
  if (serverToken.value) serverClearToken.value = false
}

function updateServerClearToken(value: unknown) {
  serverClearToken.value = Boolean(value)
  serverModalError.value = ''
  if (serverClearToken.value) serverToken.value = ''
}

async function saveServerModal() {
  const value = serverUrl.value.trim()
  if (!isValidRelayUrl(value)) {
    serverUrlError.value =
      '请输入有效的 HTTPS 服务器地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。'
    return
  }
  const current = generation
  serverUrlError.value = ''
  serverModalError.value = ''
  serverSaving.value = true
  const token = serverToken.value.trim()
  const tokenOpts = serverClearToken.value
    ? { clearAccessToken: true }
    : token
      ? { accessToken: token }
      : {}

  try {
    const checkOk = await run({
      type: 'check',
      relayUrl: value,
      ...tokenOpts,
    })
    if (!alive || current !== generation) return
    if (!checkOk) {
      serverModalError.value =
        displayError.value || t('无法连接同步服务器，请检查服务器地址和网络连接。')
      return
    }
    const saveOk = await run({
      type: 'configure',
      relayUrl: value,
      ...tokenOpts,
    })
    if (!alive || current !== generation) return
    if (!saveOk) {
      serverModalError.value = displayError.value || t('同步操作未完成，请重试。')
      return
    }
    serverToken.value = ''
    serverClearToken.value = false
    serverModalOpen.value = false
  } finally {
    if (alive && current === generation) serverSaving.value = false
  }
}

async function copyId(field: 'device' | 'group', value: string | null | undefined) {
  if (!value) return
  const current = generation
  try {
    await navigator.clipboard.writeText(value)
    if (alive && current === generation) copiedField.value = field
  } catch {
    /* Clipboard access may be unavailable in restricted contexts. */
  }
}

function openSyncLogs() {
  if (lastDiagnosticsLogId.value !== null) {
    logs?.openLogPanel({ entryId: lastDiagnosticsLogId.value })
  } else {
    logs?.openLogPanel({ channel: 'sync' })
  }
}

async function leave() {
  if (await run({ type: 'leave' })) leaving.value = false
}

async function reviewOrApplyBeforeLeave() {
  if (!state.value || state.value.blockedReason) return
  if (state.value.conflicts.length > 0) {
    leaving.value = false
    conflictModalOpen.value = true
    return
  }
  if (await run({ type: 'apply' })) leaving.value = false
}

function handleWizardStarted() {
  wizardStep3.value = true
}

function handleInviteClose() {
  inviteModalOpen.value = false
  if (wizardStep3.value && state.value?.groupId && state.value.enabled) {
    wizardStep3.value = false
  }
}
</script>

<template>
  <div class="sync-settings" :aria-busy="busy" :aria-label="t('设备同步')">
    <!-- Unavailable / Web Read-Only Trial: single neutral notice only -->
    <UiNotice v-if="!state?.available" tone="info">{{ unavailableNotice }}</UiNotice>

    <!-- Unconfigured: two-path setup wizard -->
    <template v-else-if="!isConfigured">
      <SyncSetupWizard
        :state="state"
        :busy="busy"
        :unavailable="unavailable"
        :show-step3="wizardStep3"
        :pristine-starter="pristineStarter"
        :run-action="run"
        :join-and-sync="joinAndSync"
        @started="handleWizardStarted"
        @open-invite="inviteModalOpen = true"
        @finish-wizard="wizardStep3 = false"
      />
      <!-- Shown under the two onboarding choices only (CSS hides it once a wizard path opens). -->
      <SettingGroup :title="t('同步如何工作')" class="sync-explainer">
        <ul class="sync-explainer-list">
          <li class="sync-explainer-item">
            <span class="sync-explainer-icon" aria-hidden="true"><LockKeyhole :size="16" /></span>
            <span class="sync-explainer-copy">
              <strong>{{ t('端到端加密') }}</strong>
              <span>{{
                t('内容在离开这台设备前完成加密，中继服务器无法读取你的卡片、记录和材料。')
              }}</span>
            </span>
          </li>
          <li class="sync-explainer-item">
            <span class="sync-explainer-icon" aria-hidden="true"><Server :size="16" /></span>
            <span class="sync-explainer-copy">
              <strong>{{ t('需要自建 HTTPS 中继服务器') }}</strong>
              <span>{{
                t('目前没有官方托管的同步服务。开始前请准备一个自建或可信的 HTTPS 中继服务器地址。')
              }}</span>
            </span>
          </li>
          <li class="sync-explainer-item">
            <span class="sync-explainer-icon" aria-hidden="true"><Layers :size="16" /></span>
            <span class="sync-explainer-copy">
              <strong>{{ t('同步范围') }}</strong>
              <span>{{
                t(
                  '同步卡片、复习记录、学习材料与附件；设备凭据和插件信任保留在各自设备上，不会同步。',
                )
              }}</span>
            </span>
          </li>
        </ul>
      </SettingGroup>
      <SyncInviteDialog
        :open="inviteModalOpen"
        :state="state"
        :busy="busy"
        :unavailable="unavailable"
        :run-action="run"
        @close="handleInviteClose"
      />
    </template>

    <!-- Configured: 5-section IA -->
    <template v-else>
      <!-- 1. Device Sync (Status) -->
      <SettingGroup :title="t('设备同步')">
        <template #actions>
          <UDropdownMenu :items="moreMenuItems" :content="{ align: 'end' }">
            <UiButton variant="ghost" icon :aria-label="t('更多同步操作')" :disabled="unavailable">
              <Ellipsis :size="18" aria-hidden="true" />
            </UiButton>
          </UDropdownMenu>
        </template>

        <div class="sync-status-header">
          <div class="sync-status-summary">
            <div class="sync-status-line">
              <UiStatus :tone="statusBadge.tone" role="status">{{ statusBadge.label }}</UiStatus>
              <span class="sync-meta-sep" aria-hidden="true">·</span>
              <span class="sync-meta-text">{{ lastSyncedLabel }}</span>
            </div>
            <p class="sync-meta-line">{{ outgoingLabel }}</p>
            <p
              v-if="
                previewBreakdown &&
                unresolvedConflictCount === 0 &&
                !hasStructuralConflict &&
                state.pending > 0
              "
              class="sync-meta-line"
            >
              {{ t('待合入：{detail}', { detail: previewBreakdown }) }}
            </p>
          </div>

          <div class="sync-primary-actions">
            <template v-if="busy">
              <UiButton variant="primary" busy>{{ stageLabel }}</UiButton>
              <UiButton
                variant="ghost"
                :disabled="cancelling || pendingAction === 'apply'"
                @click="run({ type: 'cancel' })"
              >
                {{ t('取消') }}
              </UiButton>
            </template>
            <UiButton
              v-else-if="!state.relayUrl"
              variant="primary"
              :disabled="unavailable"
              @click="openServerModal"
            >
              {{ t('配置同步服务器') }}
            </UiButton>
            <UiButton
              v-else-if="state.paused"
              variant="primary"
              :disabled="unavailable"
              @click="run({ type: 'resume' })"
            >
              {{ t('恢复同步') }}
            </UiButton>
            <UiButton
              v-else-if="state.phase === 'error' || Boolean(displayError)"
              variant="primary"
              :disabled="unavailable || !canSync"
              @click="run({ type: 'exchange' })"
            >
              {{ t('重试') }}
            </UiButton>
            <UiButton
              v-else-if="unresolvedConflictCount > 0 || hasStructuralConflict"
              variant="primary"
              :disabled="unavailable"
              @click="conflictModalOpen = true"
            >
              {{ t('处理 {count} 处冲突', { count: conflictActionCount }) }}
            </UiButton>
            <UiButton
              v-else-if="state.pending > 0 && state.blockedReason"
              variant="primary"
              disabled
            >
              {{ t('复习/编辑结束后可合入') }}
            </UiButton>
            <UiButton
              v-else-if="state.pending > 0"
              variant="primary"
              :disabled="unavailable"
              @click="run({ type: 'apply' })"
            >
              {{ t('合入 {count} 项更新', { count: pendingUpdateCount }) }}
            </UiButton>
            <UiButton
              v-else
              variant="primary"
              :disabled="unavailable || !canSync"
              @click="run({ type: 'exchange' })"
            >
              {{ t('立即同步') }}
            </UiButton>
          </div>
        </div>

        <div v-if="busy" class="sync-progress-block">
          <UiProgress :model-value="progressPercent" :max="100" />
          <p class="sync-meta-line">{{ stageLabel }}</p>
        </div>

        <UiNotice v-if="displayError" tone="error">
          {{ displayError }}
          <template v-if="logs" #actions>
            <UiButton variant="ghost" @click="openSyncLogs">{{ t('查看日志') }}</UiButton>
          </template>
        </UiNotice>

        <UiNotice v-if="state.blockedReason" tone="warning">
          {{ t(state.blockedReason) }}
          <template v-if="state.autoApplyPending">
            {{ t('已排队：当前活动结束后将自动合入。') }}
          </template>
        </UiNotice>

        <div class="sync-auto-apply-row">
          <SettingField
            id="sync-auto-apply"
            type="switch"
            :label="t('无冲突时自动合入')"
            :description="
              t('交换后若无冲突且未在复习或编辑，自动合入更新；存在冲突时始终需要手动选择。')
            "
            :model-value="state.autoApply ?? true"
            :disabled="unavailable"
            @update:model-value="toggleAutoApply($event === true)"
          />
          <p class="sync-auto-apply-caption">
            {{ t('同步仍需手动点击「立即同步」，下载完成后若无冲突将自动合入。') }}
          </p>
        </div>
      </SettingGroup>

      <!-- 2. Pending (only when pending > 0 or conflicts exist) -->
      <SettingGroup v-if="showPendingSection" :title="t('待处理')">
        <div class="sync-pending-list">
          <div
            v-if="state.pending > 0 && unresolvedConflictCount === 0 && !hasStructuralConflict"
            class="sync-pending-row"
          >
            <div class="sync-pending-copy">
              <strong class="sync-pending-title">
                {{ t('{count} 项更新可合入', { count: pendingUpdateCount }) }}
              </strong>
              <span v-if="previewBreakdown" class="sync-meta-text">{{ previewBreakdown }}</span>
            </div>
            <UiButton
              variant="primary"
              :disabled="unavailable || Boolean(state.blockedReason)"
              @click="run({ type: 'apply' })"
            >
              {{ t('合入') }}
            </UiButton>
          </div>

          <div v-if="state.conflicts.length > 0" class="sync-pending-row">
            <div class="sync-pending-copy">
              <strong class="sync-pending-title">
                {{
                  hasStructuralConflict
                    ? t('存在结构冲突，暂无法合入')
                    : unresolvedConflictCount > 0
                      ? t('{count} 处冲突需要选择', { count: unresolvedConflictCount })
                      : t('冲突已全部选择，可合入')
                }}
              </strong>
            </div>
            <UiButton
              :variant="
                unresolvedConflictCount > 0 || hasStructuralConflict ? 'primary' : 'secondary'
              "
              :disabled="unavailable"
              @click="conflictModalOpen = true"
            >
              {{ t('处理') }}
            </UiButton>
          </div>
        </div>
      </SettingGroup>

      <!-- 3. Devices in this sync -->
      <SettingGroup :title="t('此同步中的设备')">
        <template #actions>
          <UiButton
            variant="secondary"
            :disabled="unavailable || !canSync"
            @click="inviteModalOpen = true"
          >
            <Plus :size="15" aria-hidden="true" />
            {{ t('添加另一台设备') }}
          </UiButton>
        </template>

        <ul class="sync-device-list">
          <li v-for="device in deviceList" :key="device.id" class="sync-device-row">
            <span class="sync-device-icon" aria-hidden="true">
              <Laptop v-if="device.current" :size="16" />
              <Monitor v-else :size="16" />
            </span>
            <span class="sync-device-name">
              {{
                device.current
                  ? t('这台设备（本机）')
                  : t('另一台设备 · {id}', { id: shortDeviceId(device.id) })
              }}
            </span>
          </li>
        </ul>
      </SettingGroup>

      <!-- 4. Sync Server -->
      <SettingGroup :title="t('同步服务器')">
        <template #actions>
          <UiButton variant="secondary" :disabled="unavailable" @click="openServerModal">
            {{ t('更改') }}
          </UiButton>
        </template>
        <p class="sync-server-summary">{{ serverSummary }}</p>
      </SettingGroup>

      <!-- 5. Advanced (collapsed by default) -->
      <UiCollapsible v-model:open="advancedOpen" class="sync-advanced">
        <template #default="{ open }">
          <UiButton id="sync-advanced-toggle" variant="ghost" :aria-expanded="open">
            {{ t('高级') }}
            <ChevronDown :size="15" :class="{ 'sync-chevron-open': open }" aria-hidden="true" />
          </UiButton>
        </template>

        <template #content>
          <div class="sync-advanced-panel">
            <dl class="sync-facts">
              <div v-if="state.deviceId" class="sync-fact-row">
                <dt class="sync-fact-label">{{ t('设备标识') }}</dt>
                <dd class="sync-fact-value-row">
                  <code class="sync-mono-id">{{ state.deviceId }}</code>
                  <UiButton
                    variant="ghost"
                    icon
                    :aria-label="t('复制')"
                    @click="copyId('device', state.deviceId)"
                  >
                    <Check v-if="copiedField === 'device'" :size="14" aria-hidden="true" />
                    <Copy v-else :size="14" aria-hidden="true" />
                  </UiButton>
                </dd>
              </div>
              <div v-if="state.groupId" class="sync-fact-row">
                <dt class="sync-fact-label">{{ t('同步组标识') }}</dt>
                <dd class="sync-fact-value-row">
                  <code class="sync-mono-id">{{ state.groupId }}</code>
                  <UiButton
                    variant="ghost"
                    icon
                    :aria-label="t('复制')"
                    @click="copyId('group', state.groupId)"
                  >
                    <Check v-if="copiedField === 'group'" :size="14" aria-hidden="true" />
                    <Copy v-else :size="14" aria-hidden="true" />
                  </UiButton>
                </dd>
              </div>
            </dl>

            <div class="sync-diagnostics-block">
              <p class="sync-meta-line">
                {{
                  t(
                    '诊断仅包含协议版本、配置状态与错误分类，不包含正文、服务器地址、密钥或访问令牌。',
                  )
                }}
              </p>
              <div class="sync-inline-actions">
                <UiButton
                  variant="secondary"
                  :disabled="unavailable"
                  @click="run({ type: 'diagnostics' })"
                >
                  {{ t('运行诊断') }}
                </UiButton>
                <UiButton v-if="logs && state.diagnostics" variant="ghost" @click="openSyncLogs">
                  <Terminal :size="15" aria-hidden="true" />
                  {{ t('在日志面板查看') }}
                </UiButton>
              </div>

              <dl v-if="state.diagnostics" class="sync-facts sync-diagnostics-facts">
                <div class="sync-fact-row">
                  <dt class="sync-fact-label">{{ t('协议版本') }}</dt>
                  <dd class="sync-fact-number">v{{ state.diagnostics.protocol }}</dd>
                </div>
                <div class="sync-fact-row">
                  <dt class="sync-fact-label">{{ t('同步模式') }}</dt>
                  <dd>{{ t('同步服务器') }}</dd>
                </div>
                <div class="sync-fact-row">
                  <dt class="sync-fact-label">{{ t('状态') }}</dt>
                  <dd>
                    {{
                      t(
                        !state.diagnostics.enabled
                          ? '未启用'
                          : state.diagnostics.paused
                            ? '同步已暂停'
                            : '运行中',
                      )
                    }}
                  </dd>
                </div>
                <div class="sync-fact-row">
                  <dt class="sync-fact-label">{{ t('服务器配置') }}</dt>
                  <dd>{{ t(state.diagnostics.relayConfigured ? '已配置' : '未配置') }}</dd>
                </div>
                <div class="sync-fact-row">
                  <dt class="sync-fact-label">{{ t('访问令牌') }}</dt>
                  <dd>{{ t(state.diagnostics.hasAccessToken ? '已配置' : '未配置') }}</dd>
                </div>
                <div class="sync-fact-row">
                  <dt class="sync-fact-label">{{ t('近期问题') }}</dt>
                  <dd>
                    <ul v-if="state.diagnostics.issues.length" class="sync-issues-list">
                      <li v-for="(issue, index) in state.diagnostics.issues" :key="index">
                        {{ friendlySyncMessage(issue) }}
                      </li>
                    </ul>
                    <span v-else>{{ t('无异常') }}</span>
                  </dd>
                </div>
              </dl>
            </div>

            <div class="sync-danger-zone">
              <div class="sync-danger-copy">
                <h3 class="sync-danger-title">{{ t('危险区域') }}</h3>
                <p class="sync-meta-line">
                  {{ t('退出后将停止在这台设备上同步学习库，不会删除本地已有学习内容。') }}
                </p>
              </div>
              <UiButton variant="danger" :disabled="unavailable" @click="leaving = true">
                {{ t('退出同步') }}
              </UiButton>
            </div>
          </div>
        </template>
      </UiCollapsible>

      <!-- Modals -->
      <SyncInviteDialog
        :open="inviteModalOpen"
        :state="state"
        :busy="busy"
        :unavailable="unavailable"
        :run-action="run"
        @close="handleInviteClose"
      />

      <SyncConflictReview
        :open="conflictModalOpen"
        :state="state"
        :busy="busy"
        :unavailable="unavailable"
        :deck-names="deckNames"
        :media="libraryMedia"
        :get-media="app?.workspace.getMedia"
        :run-action="run"
        @close="conflictModalOpen = false"
      />

      <AppModal
        v-if="serverModalOpen"
        :title="t('更改同步服务器')"
        :busy="busy || serverSaving"
        @close="serverModalOpen = false"
      >
        <form class="sync-server-form" @submit.prevent="saveServerModal">
          <SettingField
            id="sync-relay-url"
            :label="t('同步服务器地址')"
            :model-value="serverUrl"
            :error="serverUrlError ? t(serverUrlError) : serverModalError || undefined"
            :disabled="unavailable || serverSaving"
            placeholder="https://relay.example.com"
            autocomplete="off"
            :spellcheck="false"
            :description="
              t(
                '请填写自建或可信的 HTTPS 同步服务器地址，例如 https://relay.example.com。本机调试仅允许 http://localhost、127.0.0.1 或 [::1]。',
              )
            "
            @update:model-value="updateServerUrl"
          />
          <SettingField
            id="sync-access-token"
            type="password"
            :label="t('访问令牌（服务器要求时填写）')"
            :model-value="serverToken"
            :disabled="unavailable || serverSaving || serverClearToken"
            :placeholder="state.hasAccessToken ? t('已保存访问令牌，留空则保持不变') : ''"
            autocomplete="off"
            :spellcheck="false"
            :description="t('如果同步服务器启用了访问控制，请填写访问令牌。令牌仅保存在这台设备。')"
            @update:model-value="updateServerToken"
          />
          <SettingField
            v-if="state.hasAccessToken"
            id="sync-clear-token"
            type="checkbox"
            :label="t('清除已保存的访问令牌')"
            :model-value="serverClearToken"
            :disabled="unavailable || serverSaving"
            @update:model-value="updateServerClearToken"
          />
          <div class="sync-modal-actions">
            <UiButton
              variant="ghost"
              :disabled="busy || serverSaving"
              @click="serverModalOpen = false"
            >
              {{ t('取消') }}
            </UiButton>
            <UiButton
              type="submit"
              variant="primary"
              :busy="serverSaving"
              :disabled="unavailable || serverSaving || !serverUrl.trim()"
            >
              {{ t('检查并保存') }}
            </UiButton>
          </div>
        </form>
      </AppModal>

      <AppModal v-if="leaving" :title="t('退出同步')" :busy="busy" @close="leaving = false">
        <div class="sync-leave-body">
          <ul class="sync-leave-checklist">
            <li class="sync-leave-item sync-leave-item--keep">
              <Check :size="15" aria-hidden="true" />
              <span>{{ t('保留：本地卡片、笔记、学习材料、评分历史与插件数据') }}</span>
            </li>
            <li class="sync-leave-item sync-leave-item--stop">
              <X :size="15" aria-hidden="true" />
              <span>{{
                t('停止：不再与其他设备交换更新，并移除本机保存的同步密钥与服务器配置')
              }}</span>
            </li>
          </ul>

          <UiNotice v-if="(state?.pending ?? 0) > 0" tone="warning">
            {{
              t('还有 {count} 项来自其他设备的更新尚未合入，退出后将不再合入。', {
                count: pendingUpdateCount,
              })
            }}
          </UiNotice>
        </div>

        <template #footer>
          <div class="sync-modal-actions">
            <UiButton variant="ghost" :disabled="busy" @click="leaving = false">
              {{ t('取消') }}
            </UiButton>
            <UiButton
              v-if="(state?.pending ?? 0) > 0 && !state?.blockedReason"
              variant="secondary"
              :disabled="unavailable"
              @click="reviewOrApplyBeforeLeave"
            >
              {{ (state?.conflicts.length ?? 0) > 0 ? t('先处理冲突') : t('先查看并合入') }}
            </UiButton>
            <UiButton variant="danger" :disabled="unavailable" @click="leave">
              {{ t('确认退出同步') }}
            </UiButton>
          </div>
        </template>
      </AppModal>
    </template>
  </div>
</template>

<style scoped>
.sync-settings {
  display: grid;
  gap: 1.25rem;
  min-width: 0;
}
.sync-status-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}
.sync-status-summary {
  display: grid;
  gap: 0.3rem;
  min-width: 0;
}
.sync-status-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.sync-meta-sep {
  color: var(--ui-text-dimmed);
}
.sync-meta-text,
.sync-meta-line,
.sync-fact-label {
  margin: 0;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  line-height: 1.55;
}
.sync-primary-actions,
.sync-inline-actions,
.sync-modal-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.sync-modal-actions {
  justify-content: flex-end;
}
.sync-progress-block {
  display: grid;
  gap: 0.4rem;
}
.sync-auto-apply-row {
  padding-top: 0.5rem;
  border-top: 1px solid var(--ui-border-muted);
}
.sync-auto-apply-caption {
  margin: 0 0 0.25rem;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  line-height: var(--line-height-ui);
}
.sync-fact-number {
  font-variant-numeric: tabular-nums;
}
/* Only alongside the two onboarding cards; first-device / join steps carry their own copy. */
.sync-settings:not(:has(.sync-choice-grid)) .sync-explainer {
  display: none;
}
.sync-explainer-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.sync-explainer-item {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.75rem 0;
}
.sync-explainer-item + .sync-explainer-item::before {
  content: '';
  position: absolute;
  inset-block-start: 0;
  inset-inline: 2.5rem 0;
  height: 1px;
  background: var(--app-soft-line);
}
.sync-explainer-icon {
  display: grid;
  flex: 0 0 1.75rem;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: var(--radius-sm);
  background: var(--app-selected);
  color: var(--ui-primary);
}
.sync-explainer-copy {
  display: grid;
  gap: 0.125rem;
  min-width: 0;
}
.sync-explainer-copy strong {
  color: var(--ui-text);
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-ui);
}
.sync-explainer-copy span {
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  line-height: var(--line-height-ui);
}
.sync-auto-apply-row :deep(.ui-setting-field),
.sync-server-form :deep(.ui-setting-field) {
  padding-inline: 0;
}
.sync-auto-apply-row :deep(.ui-setting-field::after),
.sync-server-form :deep(.ui-setting-field:not(:last-child)::after) {
  inset-inline-start: 0;
}
.sync-pending-list,
.sync-device-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
}
.sync-pending-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-block: 0.5rem;
}
.sync-pending-row + .sync-pending-row {
  border-top: 1px solid var(--ui-border-muted);
}
.sync-pending-copy {
  display: grid;
  gap: 0.2rem;
  min-width: 0;
}
.sync-pending-title {
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-semibold);
}
.sync-device-row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding-block: 0.5rem;
  font-size: var(--font-size-control);
}
.sync-device-row + .sync-device-row {
  border-top: 1px solid var(--ui-border-muted);
}
.sync-device-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-text-muted);
}
.sync-device-name {
  overflow-wrap: anywhere;
}
.sync-server-summary {
  margin: 0;
  font-size: var(--font-size-control);
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.sync-advanced-panel {
  display: grid;
  gap: 1.25rem;
  margin-top: 0.5rem;
  padding: 1rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
}
.sync-facts {
  display: grid;
  gap: 0.625rem;
  margin: 0;
}
.sync-fact-row {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr);
  align-items: center;
  gap: 0.75rem;
}
.sync-fact-value-row {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0;
  min-width: 0;
}
.sync-mono-id {
  font-family: var(--font-mono);
  font-size: var(--font-size-meta);
  overflow-wrap: anywhere;
}
.sync-diagnostics-block {
  display: grid;
  gap: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--ui-border-muted);
}
.sync-diagnostics-facts {
  padding-top: 0.5rem;
}
.sync-issues-list {
  margin: 0;
  padding-left: 1.15rem;
  display: grid;
  gap: 0.25rem;
}
.sync-danger-zone {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.875rem 1rem;
  border: 1px solid var(--ui-error);
  border-radius: var(--radius-md);
}
.sync-danger-copy {
  display: grid;
  gap: 0.2rem;
  min-width: 0;
  flex: 1 1 14rem;
}
.sync-danger-title {
  margin: 0;
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-error);
}
.sync-chevron-open {
  transform: rotate(180deg);
}
.sync-server-form {
  display: grid;
  gap: 1rem;
}
.sync-leave-body {
  display: grid;
  gap: 1rem;
}
.sync-leave-checklist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.625rem;
}
.sync-leave-item {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  font-size: var(--font-size-control);
  line-height: 1.55;
}
.sync-leave-item--keep :deep(svg) {
  color: var(--ui-success);
  flex-shrink: 0;
  margin-top: 0.2rem;
}
.sync-leave-item--stop :deep(svg) {
  color: var(--ui-error);
  flex-shrink: 0;
  margin-top: 0.2rem;
}
@media (max-width: 640px) {
  .sync-fact-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.25rem;
  }
}
</style>
