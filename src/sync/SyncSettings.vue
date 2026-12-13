<script setup lang="ts">
import { computed, inject, onUnmounted, shallowRef, watch } from 'vue'
import { locale, t } from '../i18n'
import { SettingField, SettingGroup, UiButton, UiCollapsible, UiNotice } from '../components/ui'
import { ChevronDown, Terminal } from '@lucide/vue'
import AppModal from '../components/AppModal.vue'
import { isValidRelayUrl, syncUiKey, type SyncAction } from './ui'
import { useOptionalLogs } from '../logs'
import { useOptionalNotifications } from '../notifications'
import { desktopEdition } from '../edition'

const controller = inject(syncUiKey, undefined)
const logs = useOptionalLogs()
const notifications = useOptionalNotifications()
const lastDiagnosticsLogId = shallowRef<number | null>(null)
const state = computed(() => controller?.state.value)
const pendingAction = shallowRef<SyncAction['type'] | null>(null)
const setupOpen = shallowRef(!state.value?.groupId || !state.value?.relayUrl)
const cancelling = shallowRef(false)
const localError = shallowRef('')
const leaving = shallowRef(false)
const copied = shallowRef(false)
const revealed = shallowRef(false)
const relayUrl = shallowRef(state.value?.relayUrl ?? '')
const relayUrlError = shallowRef('')
const accessToken = shallowRef('')
const clearAccessToken = shallowRef(false)
const invite = shallowRef('')
const resolving = shallowRef<string | null>(null)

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
const scope = computed(
  () => `${state.value?.available}/${state.value?.deviceId ?? ''}/${state.value?.groupId ?? ''}`,
)
const conflict = computed(() =>
  state.value?.conflicts.find((entry) => entry.id === resolving.value),
)
const conflictReadOnly = computed(
  () =>
    conflict.value !== undefined &&
    (conflict.value.resolvable === false || conflict.value.kind === 'structure'),
)
const hasNonResolvableConflict = computed(
  () =>
    state.value?.conflicts.some(
      (entry) => entry.resolvable === false || entry.kind === 'structure',
    ) ?? false,
)

function scheduleSummary(value: unknown) {
  if (!conflict.value?.fields.includes('schedule') || !value || typeof value !== 'object')
    return null
  const schedule = value as { due?: unknown; reps?: unknown; lapses?: unknown }
  if (
    typeof schedule.due !== 'string' ||
    !Number.isFinite(Date.parse(schedule.due)) ||
    typeof schedule.reps !== 'number' ||
    typeof schedule.lapses !== 'number'
  )
    return null
  return {
    due: new Date(schedule.due).toLocaleString(locale.value),
    reps: schedule.reps,
    lapses: schedule.lapses,
  }
}

const versions = computed(() =>
  [
    {
      choice: 'local' as const,
      title: '本机版本',
      button: '使用本机版本',
      value: conflict.value?.local,
    },
    {
      choice: 'remote' as const,
      title: '远端版本',
      button: '使用远端版本',
      value: conflict.value?.remote,
    },
  ].map((entry) => ({ ...entry, schedule: scheduleSummary(entry.value) })),
)

const statusLabel = computed(() => {
  if (!state.value?.available)
    return desktopEdition || !controller
      ? '请先打开桌面工作目录。'
      : '浏览器只读工作目录试用模式不支持设备同步，请切换回浏览器学习库后使用。'
  if (state.value.phase === 'error') return '同步需要处理'
  if (busy.value) return '正在处理同步'
  if (!state.value.enabled) return '尚未启用同步'
  if (state.value.paused) return '同步已暂停'
  if (!state.value.relayUrl) return '尚未配置中继地址'
  return '等待同步'
})

let alive = true,
  generation = 0

watch(scope, () => {
  generation++
  pendingAction.value = null
  cancelling.value = false
  localError.value = ''
  relayUrlError.value = ''
  accessToken.value = ''
  clearAccessToken.value = false
  invite.value = ''
  revealed.value = false
  copied.value = false
  leaving.value = false
  resolving.value = null
  relayUrl.value = state.value?.relayUrl ?? ''
  setupOpen.value = !state.value?.groupId || !state.value?.relayUrl
})

watch(
  () => state.value?.relayUrl,
  (next, previous) => {
    if (!relayUrl.value || relayUrl.value === previous) relayUrl.value = next ?? ''
  },
)

watch(
  () => state.value?.invite,
  () => {
    revealed.value = false
    copied.value = false
  },
)

watch(
  () => state.value?.message,
  (message) => {
    if (message && notifications) {
      notifications.notify(message, 'info', 'sync', {
        title: '同步提示',
        skipLog: true,
      })
    }
  },
)

watch(
  () => localError.value || state.value?.error,
  (errorMessage) => {
    if (errorMessage && notifications) {
      notifications.notify(errorMessage, 'error', 'sync', {
        title: '学习库同步异常',
        presentation: 'toast',
      })
    }
  },
)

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

function openDiagnosticsLog() {
  if (lastDiagnosticsLogId.value !== null)
    logs?.openLogPanel({ entryId: lastDiagnosticsLogId.value })
  else logs?.openLogPanel({ channel: 'sync' })
}

onUnmounted(() => {
  alive = false
  generation++
  invite.value = ''
  accessToken.value = ''
  revealed.value = false
  copied.value = false
  if (controller?.state.value.invite) {
    void controller.run({ type: 'clearInvite' }).catch(() => {})
  }
})

async function run(action: SyncAction): Promise<boolean> {
  if (!controller || !state.value?.available || (busy.value && action.type !== 'cancel'))
    return false
  if (action.type === 'cancel' && cancelling.value) return false
  if (
    action.type === 'apply' &&
    (state.value.blockedReason || !state.value.preview || state.value.conflicts.length)
  )
    return false
  const current = generation
  if (action.type === 'cancel') cancelling.value = true
  else pendingAction.value = action.type
  localError.value = ''
  try {
    const previousMessage = controller.state.value.message
    await controller.run(action)
    if (alive && current === generation && notifications) {
      const nextMessage = controller.state.value.message
      // Re-notify when repeating the same check produces the same status text.
      if (nextMessage && nextMessage === previousMessage) {
        notifications.notify(nextMessage, 'info', 'sync', {
          title: '同步提示',
          skipLog: true,
        })
      }
    }
    return alive && current === generation && controller.state.value.phase !== 'error'
  } catch {
    // Transport exceptions may contain tokens or invitation keys. Only render safe copy.
    if (alive && current === generation) localError.value = '同步操作未完成，请重试。'
    return false
  } finally {
    if (alive && current === generation) {
      if (action.type === 'cancel') cancelling.value = false
      else if (pendingAction.value === action.type) pendingAction.value = null
    }
  }
}

function updateRelayUrl(value: unknown) {
  relayUrl.value = String(value)
  relayUrlError.value = ''
}

function updateAccessToken(value: unknown) {
  accessToken.value = String(value)
  if (accessToken.value) clearAccessToken.value = false
}

function updateClearAccessToken(value: unknown) {
  clearAccessToken.value = Boolean(value)
  if (clearAccessToken.value) accessToken.value = ''
}

async function configureRelay() {
  const value = relayUrl.value.trim()
  relayUrlError.value = isValidRelayUrl(value)
    ? ''
    : '请输入有效的 HTTPS 中继地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。'
  if (relayUrlError.value) return
  const token = accessToken.value.trim()
  const action: SyncAction = {
    type: 'configure',
    relayUrl: value,
    ...(clearAccessToken.value ? { clearAccessToken: true } : token ? { accessToken: token } : {}),
  }
  if (await run(action)) {
    accessToken.value = ''
    clearAccessToken.value = false
  }
}

async function checkRelay() {
  const value = relayUrl.value.trim()
  if (value) {
    relayUrlError.value = isValidRelayUrl(value)
      ? ''
      : '请输入有效的 HTTPS 中继地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。'
    if (relayUrlError.value) return
  } else if (!state.value?.relayUrl) {
    relayUrlError.value = '请先填写并保存公网中继地址。'
    return
  }
  const token = clearAccessToken.value ? '' : accessToken.value.trim()
  const useStored =
    Boolean(state.value?.groupId) &&
    (!value || value === state.value?.relayUrl) &&
    !token &&
    !clearAccessToken.value
  if (useStored) {
    await run({ type: 'check' })
    return
  }
  await run({
    type: 'check',
    relayUrl: value || state.value?.relayUrl || '',
    ...(clearAccessToken.value
      ? { clearAccessToken: true }
      : token
        ? { accessToken: token }
        : {}),
  })
}

async function join() {
  const value = invite.value.trim()
  if (!value) return
  if (await run({ type: 'join', invite: value })) invite.value = ''
}

async function copyInvite() {
  const value = state.value?.invite
  if (!value || unavailable.value) return
  const current = generation
  localError.value = ''
  try {
    await navigator.clipboard.writeText(value)
    if (alive && current === generation && state.value?.invite === value) {
      copied.value = true
      notifications?.notify('邀请已复制。', 'info', 'sync', { title: '已复制', skipLog: true })
    }
  } catch {
    if (alive && current === generation) localError.value = '无法复制邀请，请显示后手动复制。'
  }
}

async function leave() {
  if (await run({ type: 'leave' })) leaving.value = false
}

async function resolve(choice: 'local' | 'remote') {
  if (conflict.value && (await run({ type: 'resolve', id: conflict.value.id, choice })))
    resolving.value = null
}

async function resetChoices() {
  if (await run({ type: 'resetChoices' })) resolving.value = null
}

function display(value: unknown) {
  if (value === undefined) return t('此字段不存在')
  if (value === null) return t('此记录已删除')
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? '—'
  } catch {
    return t('无法显示此版本，请重新检查。')
  }
}

const stores: Record<string, string> = {
  library: '学习库结构',
  notes: '笔记',
  cards: '卡片',
  decks: '卡组',
  sources: '学习材料',
  reviews: '评分记录',
  practices: '练习记录',
  attempts: '答题记录',
  media: '附件',
  documents: '笔记正文',
  savedSearches: '保存的搜索',
  studySettings: '学习设置',
  studyEvents: '学习事件',
  studyActivity: '学习活动',
  fsrsModels: '记忆模型',
  materialFolders: '材料文件夹',
  materialCollections: '材料集合',
  materialReceipts: '材料记录',
  sourceConnections: '材料连接',
  sourceCandidates: '候选材料',
  automationReceipts: '自动化记录',
}

const fields: Record<string, string> = {
  front: '问题',
  back: '答案',
  title: '标题',
  name: '名称',
  description: '说明',
  schedule: '复习安排',
  tags: '标签',
  deckId: '所属卡组',
  noteId: '所属笔记',
  sourceId: '来源材料',
  frontMedia: '问题附件',
  backMedia: '答案附件',
  content: '正文',
  text: '正文',
  data: '插件内容',
  plugin: '插件内容',
  suspended: '暂停状态',
  variant: '卡片变体',
  position: '顺序',
  parentId: '所属文件夹',
  rating: '评分',
  code: '作答代码',
  format: '内容格式',
  type: '内容类型',
}

function storeLabel(store: string) {
  if (store === 'values:settings') return t('插件设置')
  if (store.startsWith('values:')) return t('插件数据')
  if (store.startsWith('retired:'))
    return `${t('已退役')} · ${t(stores[store.slice(8)] ?? '学习记录')}`
  return t(stores[store] ?? '学习记录')
}

function fieldLabel(field: string) {
  return t(fields[field] ?? '内容字段')
}
</script>

<template>
  <div class="sync-settings" :aria-busy="busy" :aria-label="t('设备同步')">
    <UiNotice v-if="!notifications && (localError || state?.error)" tone="error">{{
      t(localError || state?.error || '')
    }}</UiNotice>
    <UiNotice v-if="!notifications && state?.message" tone="info" role="status">{{
      t(state.message)
    }}</UiNotice>

    <SettingGroup
      :title="t('公网中继同步')"
      :description="t('通过公网中继异步交换加密的学习库更新。收到内容后，先检查再合入。')"
    >
      <UiNotice tone="info">{{
        t(
          '当前尚未提供默认官方公网中继节点。请填写自建或可信的公网中继地址（HTTPS）；同步内容在上传前于本机端到端加密，中继节点无法读取明文。',
        )
      }}</UiNotice>
      <UiNotice v-if="!desktopEdition && controller" tone="info">{{
        t(
          '浏览器同步会将本机副本和组密钥保存在当前浏览器站点存储中；清理浏览器数据会移除本机凭据，建议保留桌面端主库并定期同步。',
        )
      }}</UiNotice>
      <div class="sync-status-row">
        <p class="sync-status" role="status">{{ t(statusLabel) }}</p>
        <div class="sync-actions">
          <UiButton
            v-if="!state?.enabled"
            variant="primary"
            :disabled="unavailable"
            @click="run({ type: 'start' })"
            >{{ t('创建同步组') }}</UiButton
          >
          <UiButton
            v-else-if="state.paused"
            variant="primary"
            :disabled="unavailable"
            @click="run({ type: 'resume' })"
            >{{ t('恢复同步') }}</UiButton
          >
          <UiButton
            v-else
            :variant="state?.pending ? 'secondary' : 'primary'"
            :disabled="unavailable || !canSync"
            @click="run({ type: 'exchange' })"
            >{{ t('立即同步') }}</UiButton
          >
          <UiButton
            v-if="state?.enabled && !state.paused"
            :disabled="unavailable"
            @click="run({ type: 'pause' })"
            >{{ t('暂停同步') }}</UiButton
          >
          <UiButton
            v-if="busy"
            :disabled="cancelling || pendingAction === 'apply'"
            @click="run({ type: 'cancel' })"
            >{{ t('取消当前操作') }}</UiButton
          >
          <UiButton
            v-else
            variant="ghost"
            :disabled="unavailable"
            @click="run({ type: 'refresh' })"
            >{{ t('刷新状态') }}</UiButton
          >
        </div>
      </div>
      <dl v-if="state?.deviceId" class="sync-facts">
        <div class="sync-fact-row">
          <dt class="sync-fact-label">{{ t('本机设备') }}</dt>
          <dd class="sync-fact-value">{{ state.deviceId }}</dd>
        </div>
        <div v-if="state.groupId" class="sync-fact-row">
          <dt class="sync-fact-label">{{ t('同步组') }}</dt>
          <dd class="sync-fact-value">{{ state.groupId }}</dd>
        </div>
        <div v-if="state.relayUrl" class="sync-fact-row">
          <dt class="sync-fact-label">{{ t('中继地址') }}</dt>
          <dd class="sync-fact-value">{{ state.relayUrl }}</dd>
        </div>
        <div v-if="state.groupId" class="sync-fact-row">
          <dt class="sync-fact-label">{{ t('访问令牌') }}</dt>
          <dd class="sync-fact-value">{{ state.hasAccessToken ? t('已配置') : t('未配置') }}</dd>
        </div>
      </dl>
      <UiButton
        v-if="state?.groupId"
        variant="ghost"
        :disabled="unavailable"
        @click="leaving = true"
        >{{ t('退出同步组') }}</UiButton
      >
    </SettingGroup>

    <SettingGroup :title="t('接收的更新')">
      <p>{{ t('待检查 {count} 项更新', { count: state?.pending ?? 0 }) }}</p>
      <UiNotice v-if="state?.blockedReason" tone="warning">{{ t(state.blockedReason) }}</UiNotice>
      <p class="sync-help">
        {{ t('复习、阅读或编辑进行中时不能合入。先结束当前操作，学习内容才会更新。') }}
      </p>
      <ul v-if="state?.conflicts.length" class="sync-list" :aria-label="t('待处理冲突')">
        <li v-for="entry in state.conflicts" :key="entry.id" class="sync-list-item">
          <div class="sync-entry">
            <strong>{{ entry.label || entry.recordId.slice(0, 12) || t('关联记录存在冲突') }}</strong
            ><span class="sync-help"
              >{{ storeLabel(entry.store) }} ·
              {{ entry.fields.map(fieldLabel).join('、') || t('整个记录') }}</span
            >
          </div>
          <UiButton :disabled="unavailable" @click="resolving = entry.id">{{
            entry.resolvable === false || entry.kind === 'structure'
              ? t('查看详情')
              : t('查看并处理')
          }}</UiButton>
        </li>
      </ul>
      <div v-if="hasNonResolvableConflict" class="sync-actions">
        <UiNotice tone="warning">{{
          t('关联记录存在冲突，当前无法合入；双方版本仍保留。')
        }}</UiNotice>
        <UiButton :disabled="unavailable" @click="resetChoices">{{ t('重置冲突选择') }}</UiButton>
      </div>
      <p v-if="state?.preview" class="sync-preview" role="status">
        {{ t('将合入 {changes} 项内容与 {events} 条变更记录。', state.preview) }}
      </p>
      <div class="sync-actions">
        <UiButton
          :disabled="unavailable || !state?.pending || !!state?.conflicts.length"
          @click="run({ type: 'preview' })"
          >{{ t('预览合入') }}</UiButton
        >
        <UiButton
          variant="primary"
          :disabled="
            unavailable || !state?.preview || !!state?.blockedReason || !!state?.conflicts.length
          "
          @click="run({ type: 'apply' })"
          >{{ t('确认合入学习库') }}</UiButton
        >
      </div>
    </SettingGroup>

    <SettingGroup
      :title="t('中继节点与同步组')"
      :description="t('配置公网中继地址，或通过加密同步邀请将另一台设备加入同一同步组。')"
    >
      <UiCollapsible v-model:open="setupOpen" class="sync-setup-disclosure">
        <template #default="{ open }">
          <UiButton variant="ghost" :aria-expanded="open">
            {{ t('配置中继或添加设备')
            }}<ChevronDown :size="16" :class="{ 'sync-chevron-open': open }" aria-hidden="true" />
          </UiButton>
        </template>
        <template #content
          ><div class="sync-setup-fields">
            <form class="sync-form" @submit.prevent="configureRelay">
              <SettingField
                id="sync-relay-url"
                :label="t('公网中继地址')"
                :model-value="relayUrl"
                :error="relayUrlError ? t(relayUrlError) : undefined"
                :disabled="unavailable"
                placeholder="https://relay.example.com"
                autocomplete="off"
                :spellcheck="false"
                :description="
                  t(
                    '请填写 HTTPS 公网中继地址，例如 https://relay.example.com。本机调试仅允许 http://localhost、127.0.0.1 或 [::1]。',
                  )
                "
                @update:model-value="updateRelayUrl"
              />
              <SettingField
                id="sync-access-token"
                type="password"
                :label="t('访问令牌（可选）')"
                :model-value="accessToken"
                :disabled="unavailable || clearAccessToken"
                :placeholder="state?.hasAccessToken ? t('已保存访问令牌，留空则保持不变') : ''"
                autocomplete="off"
                :spellcheck="false"
                :description="
                  t('如果中继节点启用了访问控制，请填写 Bearer 令牌。令牌仅保存在本机。')
                "
                @update:model-value="updateAccessToken"
              />
              <SettingField
                v-if="state?.hasAccessToken"
                id="sync-clear-token"
                type="checkbox"
                :label="t('清除已保存的访问令牌')"
                :model-value="clearAccessToken"
                :disabled="unavailable"
                @update:model-value="updateClearAccessToken"
              />
              <div class="sync-actions">
                <UiButton type="submit" :disabled="unavailable || !relayUrl.trim()">{{
                  t('保存中继配置')
                }}</UiButton>
                <UiButton
                  variant="ghost"
                  :disabled="unavailable || (!relayUrl.trim() && !state?.relayUrl)"
                  @click="checkRelay"
                  >{{ t('测试中继连接') }}</UiButton
                >
              </div>
            </form>

            <div class="sync-pairing">
              <div class="sync-actions">
                <UiButton :disabled="unavailable || !canSync" @click="run({ type: 'invite' })">{{
                  t('生成同步邀请')
                }}</UiButton>
              </div>
              <template v-if="state?.invite">
                <p class="sync-help">
                  {{ t('同步邀请包含端到端加密密钥与中继地址。请仅通过可信方式交给自己的设备。') }}
                </p>
                <div class="sync-actions">
                  <UiButton
                    variant="ghost"
                    :disabled="unavailable"
                    :aria-expanded="revealed"
                    @click="revealed = !revealed"
                    >{{ t(revealed ? '隐藏邀请' : '显示邀请') }}</UiButton
                  >
                  <UiButton :disabled="unavailable" @click="copyInvite">{{
                    t('复制邀请')
                  }}</UiButton>
                  <span v-if="copied" role="status">{{ t('邀请已复制。') }}</span>
                </div>
                <SettingField
                  v-if="revealed"
                  type="textarea"
                  :label="t('同步邀请')"
                  :model-value="state.invite"
                  readonly
                  monospace
                  :rows="3"
                  autocomplete="off"
                  :spellcheck="false"
                />
              </template>
            </div>

            <form class="sync-form" @submit.prevent="join">
              <SettingField
                id="sync-join-invite"
                type="password"
                :label="t('另一台设备的同步邀请')"
                :model-value="invite"
                :disabled="unavailable"
                autocomplete="off"
                :spellcheck="false"
                :description="t('粘贴同步邀请后加入同一同步组，无需对方同时在线。')"
                @update:model-value="invite = String($event)"
              />
              <UiButton type="submit" :disabled="unavailable || !invite.trim()">{{
                t('加入同步组')
              }}</UiButton>
            </form>
          </div></template
        >
      </UiCollapsible>
    </SettingGroup>

    <SettingGroup
      :title="t('同步诊断')"
      :description="
        t('查看协议版本、中继配置状态和错误分类。诊断不包含正文、中继地址、密钥或访问令牌。')
      "
    >
      <div class="sync-actions">
        <UiButton :disabled="unavailable" @click="run({ type: 'diagnostics' })">{{
          t('查看同步诊断')
        }}</UiButton>
        <UiButton v-if="logs && state?.diagnostics" variant="ghost" @click="openDiagnosticsLog">
          <Terminal :size="15" aria-hidden="true" />
          {{ t('在日志面板查看') }}
        </UiButton>
      </div>
      <div v-if="state?.diagnostics" class="sync-diagnostics-summary">
        <dl class="sync-facts">
          <div class="sync-fact-row">
            <dt class="sync-fact-label">{{ t('协议版本') }}</dt>
            <dd class="sync-fact-value">v{{ state.diagnostics.protocol }}</dd>
          </div>
          <div class="sync-fact-row">
            <dt class="sync-fact-label">{{ t('同步模式') }}</dt>
            <dd>{{ t('公网中继') }}</dd>
          </div>
          <div class="sync-fact-row">
            <dt class="sync-fact-label">{{ t('状态') }}</dt>
            <dd>
              {{
                t(
                  !state.diagnostics.enabled
                    ? '未启用'
                    : state.diagnostics.paused
                      ? '已暂停'
                      : '运行中',
                )
              }}
            </dd>
          </div>
          <div class="sync-fact-row">
            <dt class="sync-fact-label">{{ t('中继配置') }}</dt>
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
                  {{ t(issue) }}
                </li>
              </ul>
              <span v-else>{{ t('无异常') }}</span>
            </dd>
          </div>
        </dl>
      </div>
    </SettingGroup>

    <AppModal v-if="leaving" :title="t('退出同步组')" :busy="busy" @close="leaving = false">
      <p>
        {{
          t(
            '退出后停止同步并移除本机保存的同步组密钥与中继配置。学习内容和插件数据保留，旧同步日志归档后不再交换。',
          )
        }}
      </p>
      <div class="sync-actions sync-modal-actions">
        <UiButton :disabled="busy" @click="leaving = false">{{ t('取消') }}</UiButton
        ><UiButton variant="danger" :disabled="unavailable" @click="leave">{{
          t('确认退出同步组')
        }}</UiButton>
      </div>
    </AppModal>

    <AppModal
      v-if="conflict"
      :title="conflictReadOnly ? t('结构冲突详情') : t('处理同步冲突')"
      :busy="busy"
      wide
      @close="resolving = null"
    >
      <p>{{ conflict.label || conflict.recordId.slice(0, 12) || t('关联记录存在冲突') }}</p>
      <p class="sync-help">
        {{ storeLabel(conflict.store) }} ·
        {{ conflict.fields.map(fieldLabel).join('、') || t('整个记录') }}
      </p>
      <UiCollapsible v-if="conflict.recordId">
        <UiButton variant="ghost">{{ t('查看记录标识') }}</UiButton>
        <template #content
          ><p class="sync-id">{{ conflict.recordId }}</p></template
        >
      </UiCollapsible>
      <UiNotice v-if="conflictReadOnly" tone="warning">{{
        t('关联记录存在冲突，当前无法合入；双方版本仍保留。')
      }}</UiNotice>
      <p v-else class="sync-help">{{ t('选择要使用的版本，再预览并确认合入。') }}</p>
      <UiNotice v-if="!conflictReadOnly && versions.some((entry) => entry.schedule)" tone="info">{{
        t('两边的评分历史都会保留。这里只选择之后使用的复习安排。')
      }}</UiNotice>
      <div class="sync-versions">
        <section v-for="version in versions" :key="version.choice" class="sync-version-card">
          <h3 class="sync-version-title">{{ t(version.title) }}</h3>
          <template v-if="version.schedule">
            <dl class="sync-schedule">
              <div class="sync-schedule-row">
                <dt class="sync-schedule-label">{{ t('下次复习时间') }}</dt>
                <dd>{{ version.schedule.due }}</dd>
              </div>
              <div class="sync-schedule-row">
                <dt class="sync-schedule-label">{{ t('复习次数') }}</dt>
                <dd>{{ version.schedule.reps }}</dd>
              </div>
              <div class="sync-schedule-row">
                <dt class="sync-schedule-label">{{ t('遗忘次数') }}</dt>
                <dd>{{ version.schedule.lapses }}</dd>
              </div>
            </dl>
            <UiCollapsible
              ><UiButton variant="ghost">{{ t('查看完整复习安排') }}</UiButton>
              <template #content>
                <pre class="sync-version-code">{{ display(version.value) }}</pre>
              </template>
            </UiCollapsible>
          </template>
          <pre v-else class="sync-version-code">{{ display(version.value) }}</pre>
          <UiButton
            v-if="!conflictReadOnly"
            :disabled="unavailable"
            @click="resolve(version.choice)"
            >{{ t(version.button) }}</UiButton
          >
        </section>
      </div>
      <div v-if="conflictReadOnly" class="sync-actions sync-modal-actions">
        <UiButton :disabled="unavailable" @click="resetChoices">{{ t('重置冲突选择') }}</UiButton>
        <UiButton variant="ghost" :disabled="busy" @click="resolving = null">{{
          t('关闭')
        }}</UiButton>
      </div>
    </AppModal>
  </div>
</template>

<style scoped>
.sync-settings {
  display: grid;
  gap: 1.25rem;
  min-width: 0;
}
.sync-actions,
.sync-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.625rem;
}
.sync-status-row {
  justify-content: space-between;
  gap: 1rem;
}
.sync-status {
  color: var(--ui-text);
  font-weight: 600;
}
.sync-help,
.sync-fact-label {
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  line-height: 1.65;
}
.sync-message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sync-facts {
  display: grid;
  gap: 0.75rem;
}
.sync-diagnostics-summary {
  padding-top: 0.5rem;
}
.sync-issues-list {
  margin: 0;
  padding-left: 1.15rem;
  display: grid;
  gap: 0.25rem;
}
.sync-fact-row {
  display: grid;
  grid-template-columns: 6rem minmax(0, 1fr);
  gap: 1rem;
}
.sync-fact-value,
.sync-id {
  font-family: var(--font-mono);
  font-size: var(--font-size-meta);
  overflow-wrap: anywhere;
}
.sync-form,
.sync-pairing {
  display: grid;
  gap: 1rem;
}
.sync-setup-fields {
  display: grid;
  gap: 1rem;
  padding-top: 0.75rem;
}
.sync-chevron-open {
  transform: rotate(180deg);
}
.sync-form > :deep(button) {
  justify-self: start;
}
.sync-form :deep(.ui-setting-field),
.sync-pairing :deep(.ui-setting-field) {
  padding-inline: 0;
}
.sync-form :deep(.ui-setting-field:not(:last-child)::after),
.sync-pairing :deep(.ui-setting-field:not(:last-child)::after) {
  inset-inline-start: 0;
}
.sync-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.sync-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
  padding-block: 0.625rem;
  border-bottom: 1px solid var(--app-soft-line);
}
.sync-entry {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
  flex: 1 1 12rem;
  overflow-wrap: anywhere;
}
.sync-preview {
  color: var(--ui-text);
  font-weight: 500;
}
.sync-modal-actions {
  justify-content: flex-end;
  margin-top: 1.5rem;
}
.sync-versions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.5rem;
  margin-top: 1.5rem;
}
.sync-version-card {
  display: grid;
  align-content: start;
  gap: 1rem;
  min-width: 0;
}
.sync-version-title {
  font-size: var(--font-size-body);
  font-weight: 600;
}
.sync-schedule {
  display: grid;
  gap: 0.75rem;
}
.sync-schedule-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  justify-content: space-between;
}
.sync-schedule-label {
  color: var(--ui-text-muted);
}
.sync-version-code {
  max-height: 24rem;
  overflow: auto;
  padding: 1rem;
  border-radius: var(--radius-sm);
  background: var(--app-fill-subtle);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
  font-size: var(--font-size-meta);
  line-height: 1.65;
}
@media (max-width: 640px) {
  .sync-versions {
    grid-template-columns: minmax(0, 1fr);
  }
  .sync-fact-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.25rem;
  }
}
</style>
