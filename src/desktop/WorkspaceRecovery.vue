<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import {
  ArchiveRestore,
  Archive,
  ChevronDown,
  FolderOpen,
  Search,
  Settings2,
  RefreshCw,
  Wrench,
} from '@lucide/vue'
import AppModal from '../components/AppModal.vue'
import {
  SettingField,
  SettingGroup,
  SettingSection,
  UiButton,
  UiCheckbox,
  UiCollapsible,
  UiInput,
  UiNotice,
  UiStatus,
} from '../components/ui'
import { locale, t } from '../i18n'
import { useOptionalLogs } from '../logs'
import { useOptionalNotifications } from '../notifications'
import { currentWorkspace, nativeError, recentWorkspace, workspaceStatus } from './workspaces'
import { displayFilesystemPath } from './display-path'
import {
  createWorkspaceBackups,
  automaticBackupReport,
  type BackupEntry,
  type BackupHit,
  type BackupReport,
  type BackupPolicy,
} from './workspace-backups'
import WorkspaceAttachments from './WorkspaceAttachments.vue'

const props = withDefaults(defineProps<{ standalone?: boolean }>(), { standalone: false })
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
const policyDirty = computed(
  () => !!policy.value && JSON.stringify(policy.value) !== JSON.stringify(config.value?.policy),
)
const searched = ref(false)
const preview = shallowRef<BackupEntry>(),
  hits = shallowRef<BackupHit[]>([]),
  query = ref(''),
  selected = ref<string[]>([])
const restored = shallowRef<{ path: string; id?: string }>(),
  page = ref(1)
const diagnostics =
  shallowRef<Awaited<ReturnType<ReturnType<typeof createWorkspaceBackups>['maintenance']>>>()
const auto = computed(() =>
  automaticBackupReport.value?.token === token.value ? automaticBackupReport.value : undefined,
)
const errors = computed(() =>
  [...reports.value, ...(auto.value?.reports ?? [])].filter((report) => report.error),
)
const visible = computed(() => entries.value.slice(0, page.value * 12))
const date = (value: string) => new Date(value).toLocaleString(locale.value)
const bytes = (value: number) =>
  new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(value / 1024 / 1024) +
  ' MB'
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
    if (alive) busy.value = false
  }
}
async function refresh() {
  const keepDraft = policyDirty.value
  const [configuration, list] = await Promise.all([client!.configuration(), client!.list()])
  if (!alive) return
  config.value = configuration
  if (!keepDraft) policy.value = { ...configuration.policy }
  entries.value = list.entries
  reports.value = list.errors
}
onMounted(async () => {
  try {
    if (props.standalone) {
      initialEpoch = workspaceStatus.value?.epoch
      client = createWorkspaceBackups('')
      return
    }
    const active = await currentWorkspace()
    if (!alive) return
    initialEpoch = workspaceStatus.value?.epoch
    token.value = active.token
    client = createWorkspaceBackups(active.token)
    await act(refresh)
  } catch (issue) {
    if (alive) error.value = t(issue instanceof Error ? issue : String(issue))
  }
})
onScopeDispose(() => {
  alive = false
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
  await act(async () => {
    job.value = crypto.randomUUID()
    try {
      const result = await client!.run(job.value)
      await refresh()
      if (alive) {
        reports.value = result
        if (automaticBackupReport.value?.token === token.value)
          automaticBackupReport.value = undefined
        if (result.some((report) => report.backup)) message.value = t('完整备份已写入并通过校验。')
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
const savePolicy = () =>
  act(async () => {
    const value = await client!.policy(policy.value!)
    if (alive) {
      config.value = value
      message.value = t('备份规则已保存。')
    }
  })
const maintain = (vacuum = false) =>
  act(async () => {
    const value = await client!.maintenance(vacuum)
    if (alive) {
      diagnostics.value = value
      logs?.appendLog({
        level: value.integrity === 'ok' ? 'info' : 'warning',
        channel: 'workspace',
        summary: '学习库检查与空间释放',
        raw: value,
      })
    }
  })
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
    <div v-if="busy" class="recovery-progress" role="status">
      <span>{{ t('正在读取或校验备份…') }}</span>
      <UiButton v-if="job" variant="secondary" @click="client?.cancel(job)">
        {{ t('取消') }}
      </UiButton>
    </div>
  </SettingGroup>

  <div v-else class="recovery-stack" :aria-busy="busy">
    <SettingGroup
      :title="t('保护（备份）')"
      :description="
        t(
          '将整个学习库文件夹保存为完整备份（.repeaty-workspace），包含卡片、材料、已停用内容（保留记录，可恢复）、草稿、附件与插件；设备凭据和代码信任仅留在本机。',
        )
      "
      class="recovery-protect-group"
    >
      <template #actions>
        <UiStatus
          v-if="config"
          :tone="!config.targets.length ? 'warning' : config.policy.enabled ? 'success' : 'neutral'"
        >
          {{
            t(
              !config.targets.length
                ? '未设置备份目录'
                : config.policy.enabled
                  ? '自动备份已开启'
                  : '自动备份未开启',
            )
          }}
        </UiStatus>
        <UiButton variant="primary" :disabled="busy || !config?.targets.length" @click="backup">
          <Archive :size="16" />{{ t('立即备份') }}
        </UiButton>
      </template>

      <UiNotice v-if="!notifications && error" tone="error">{{ error }}</UiNotice>
      <UiNotice v-if="!notifications && message && !preview" tone="success">{{ message }}</UiNotice>
      <div v-if="busy" class="recovery-progress" role="status">
        <span>{{ t('正在读取或校验备份…') }}</span>
        <UiButton v-if="job" variant="secondary" @click="client?.cancel(job)">
          {{ t('取消') }}
        </UiButton>
      </div>
      <UiNotice v-if="auto?.error" tone="error">{{ t(auto.error) }}</UiNotice>
      <UiNotice v-for="(report, index) in errors" :key="index" tone="error">
        {{ displayFilesystemPath(report.target) }} · {{ t(nativeError(report.error)) }}
      </UiNotice>

      <SettingSection
        v-if="config"
        :title="t('完整备份（推荐）')"
        :description="t('选择独立目录保存完整备份。使用另一块磁盘可减少设备故障造成的损失。')"
      >
        <template #actions>
          <UiButton
            v-if="!config.targets.length"
            variant="secondary"
            :disabled="busy"
            @click="chooseTarget(0)"
          >
            <FolderOpen :size="16" />{{ t('选择备份目录') }}
          </UiButton>
          <UiButton
            v-else-if="config.targets.length === 1"
            variant="secondary"
            :disabled="busy"
            @click="chooseTarget(1)"
          >
            {{ t('添加额外副本位置') }}
          </UiButton>
        </template>

        <ul v-if="config.targets.length" class="recovery-targets">
          <li v-for="(target, index) in config.targets" :key="target">
            <div>
              <strong>{{ t(index === 0 ? '备份目录' : '额外副本') }}</strong>
              <span class="recovery-path">{{ displayFilesystemPath(target) }}</span>
            </div>
            <UiButton variant="ghost" :disabled="busy" @click="chooseTarget(index)">
              {{ t('更换') }}
            </UiButton>
            <UiButton variant="ghost" :disabled="busy" @click="chooseTarget(index, true)">
              {{ t('移除位置') }}
            </UiButton>
          </li>
        </ul>

        <template v-if="policy">
          <SettingField
            v-model="policy.enabled"
            type="switch"
            :label="t('应用运行时自动备份')"
            :disabled="busy || !config.targets.length"
          />

          <UiCollapsible class="recovery-policy" :default-open="false" :unmount-on-hide="false">
            <template #default="{ open }">
              <UiButton variant="ghost" class="recovery-collapsible-trigger">
                <Settings2 :size="16" aria-hidden="true" />
                <span>{{ t('备份频率与保留规则') }}</span>
                <ChevronDown
                  :size="16"
                  class="recovery-chevron"
                  :class="{ 'is-open': open }"
                  aria-hidden="true"
                />
              </UiButton>
            </template>
            <template #content>
              <div class="recovery-policy-content">
                <div class="recovery-policy-fields">
                  <SettingField
                    v-model="policy.intervalMinutes"
                    type="number"
                    :min="15"
                    :max="10080"
                    :label="t('间隔（分钟）')"
                    layout="stack"
                    :disabled="busy"
                  />
                  <SettingField
                    v-for="[key, label] in [
                      ['hourly', '小时'],
                      ['daily', '天'],
                      ['weekly', '周'],
                      ['monthly', '月'],
                    ] as const"
                    :key="key"
                    v-model="policy[key]"
                    type="number"
                    :min="0"
                    :max="1000"
                    :label="t('保留最近 {unit}数', { unit: t(label) })"
                    layout="stack"
                    :disabled="busy"
                  />
                </div>
                <p class="form-note">
                  {{
                    t(
                      '每个时间段保留最新一份，按 UTC 分组，始终保留最新备份。新备份校验成功后才清理旧备份；移除位置不会删除文件。',
                    )
                  }}
                </p>
              </div>
            </template>
          </UiCollapsible>

          <div class="recovery-policy-save">
            <p v-if="policyDirty" class="form-note">
              {{ t('规则有未保存的更改；立即备份仍使用已保存的规则。') }}
            </p>
            <UiButton variant="secondary" :disabled="busy || !policyDirty" @click="savePolicy">
              {{ t('保存规则') }}
            </UiButton>
          </div>
        </template>
      </SettingSection>
    </SettingGroup>

    <SettingGroup
      :title="t('恢复（备份与快照）')"
      :description="
        t('完整备份会恢复为独立的新学习库，不会覆盖当前数据；库内自动快照会直接替换当前学习库。')
      "
      class="recovery-restore-group"
    >
      <SettingSection
        :title="t('完整备份（推荐）')"
        :description="t('恢复为新学习库，不会覆盖当前数据；也可以搜索并提取单条内容副本。')"
      >
        <template #actions>
          <UiStatus tone="success">{{ t('不覆盖当前库') }}</UiStatus>
          <UiButton variant="ghost" :disabled="busy" @click="act(refresh)">
            <RefreshCw :size="15" />{{ t('刷新') }}
          </UiButton>
          <UiButton variant="secondary" :disabled="busy || !alive" @click="inspect()">
            <ArchiveRestore :size="16" />{{ t('打开完整备份') }}
          </UiButton>
        </template>

        <ul v-if="entries.length" class="snapshot-list recovery-list">
          <li v-for="entry in visible" :key="entry.key">
            <div>
              <strong>{{ date(entry.summary.createdAt) }}</strong>
              <span>
                {{ entry.summary.fileCount }} {{ t('个文件') }} ·
                {{ bytes(entry.summary.totalBytes) }}
              </span>
              <span class="recovery-path">{{
                displayFilesystemPath(entry.summary.archivePath)
              }}</span>
            </div>
            <UiButton variant="secondary" :disabled="busy" @click="inspect(entry.key)">
              {{ t('恢复为新学习库（不覆盖当前库）') }}
            </UiButton>
          </li>
        </ul>
        <p v-else class="form-note">
          {{ t('此位置还没有完整备份。也可以打开其他设备保存的 .repeaty-workspace 文件。') }}
        </p>
        <UiButton v-if="visible.length < entries.length" variant="ghost" @click="page++">
          {{ t('显示更多') }}
        </UiButton>
      </SettingSection>

      <slot name="snapshots" />
    </SettingGroup>

    <slot name="transfer" />

    <UiCollapsible class="recovery-advanced" :default-open="false" :unmount-on-hide="false">
      <template #default="{ open }">
        <UiButton variant="ghost" class="recovery-advanced-trigger">
          <Wrench :size="17" aria-hidden="true" />
          <span class="recovery-advanced-label">{{ t('高级维护') }}</span>
          <span class="recovery-advanced-hint">
            {{ t('检查学习库是否完好、释放磁盘空间与管理附件。') }}
          </span>
          <ChevronDown
            :size="16"
            class="recovery-chevron"
            :class="{ 'is-open': open }"
            aria-hidden="true"
          />
        </UiButton>
      </template>
      <template #content>
        <div class="recovery-advanced-body">
          <SettingSection
            :title="t('学习库检查与空间释放')"
            :description="
              t(
                '检查学习库是否完好，并释放已删除内容占用的磁盘空间，不会删除学习内容。操作期间写入会短暂等待。',
              )
            "
          >
            <template #actions>
              <UiButton variant="secondary" :disabled="busy" @click="maintain()">
                {{ t('检查学习库是否完好') }}
              </UiButton>
              <UiButton
                variant="secondary"
                :disabled="busy || diagnostics?.integrity !== 'ok'"
                @click="maintain(true)"
              >
                {{ t('释放磁盘空间') }}
              </UiButton>
            </template>
            <div v-if="diagnostics" class="recovery-diagnostics" role="status">
              <UiStatus :tone="diagnostics.integrity === 'ok' ? 'success' : 'warning'">
                {{ t(diagnostics.integrity === 'ok' ? '完好' : '需要检查') }}
              </UiStatus>
              <span>
                {{ t('当前占用') }} {{ bytes(diagnostics.databaseBytes) }} · {{ t('可释放空间') }}
                {{ bytes(diagnostics.reclaimableBytes) }}
              </span>
            </div>
          </SettingSection>
          <WorkspaceAttachments embedded />
        </div>
      </template>
    </UiCollapsible>
  </div>

  <AppModal
    v-if="preview"
    :title="t('预览完整备份')"
    wide
    :busy="busy"
    :error="error"
    @close="preview = undefined"
  >
    <div class="recovery-preview">
      <p>
        <strong>{{ date(preview.summary.createdAt) }}</strong> · {{ t('校验通过') }} ·
        {{ bytes(preview.summary.totalBytes) }}
      </p>
      <p class="form-note recovery-path">
        {{ displayFilesystemPath(preview.summary.archivePath) }}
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
    <template #footer>
      <div class="recovery-footer">
        <UiButton variant="secondary" :disabled="busy || !selected.length" @click="restore(true)">
          {{ t('恢复所选文件副本') }}
        </UiButton>
        <UiButton variant="primary" :disabled="busy" @click="restore(false)">
          {{ t('恢复为新学习库（不覆盖当前库）') }}
        </UiButton>
        <UiButton v-if="job" variant="ghost" @click="client?.cancel(job)">
          {{ t('取消') }}
        </UiButton>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.recovery-stack {
  display: grid;
  gap: 1.25rem;
  min-width: 0;
}
.recovery-stack :deep(.ui-setting-group) {
  margin-bottom: 0;
}
.recovery-standalone {
  margin-bottom: 0;
}
.recovery-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.625rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  font-size: var(--font-size-meta);
}
.recovery-targets {
  list-style: none;
  margin: 0;
  padding: 0;
}
.recovery-targets li {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  padding: 0.625rem 0;
}
.recovery-targets li + li {
  border-top: 1px solid var(--ui-border-muted);
}
.recovery-targets li > div {
  flex: 1;
  min-width: 0;
}
.recovery-path {
  display: block;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
}
.recovery-policy {
  border-top: 1px solid var(--ui-border-muted);
  padding-top: 0.5rem;
}
.recovery-collapsible-trigger {
  width: 100%;
  justify-content: flex-start;
  gap: 0.5rem;
  padding-inline: 0.25rem;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
}
.recovery-chevron {
  margin-left: auto;
  transform: rotate(-90deg);
  transition: transform var(--motion-base, 200ms) ease-out;
}
.recovery-chevron.is-open {
  transform: rotate(0deg);
}
.recovery-policy-content {
  padding-top: 0.75rem;
}
.recovery-policy-fields {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.875rem;
  margin-bottom: 0.75rem;
}
.recovery-policy-save {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--ui-border-muted);
}
.recovery-policy-save .form-note {
  margin: 0;
}
.recovery-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.recovery-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.875rem;
}
.recovery-list li + li {
  border-top: 1px solid var(--ui-border-muted);
}
.recovery-list li > div {
  display: grid;
  gap: 0.15rem;
  min-width: 0;
}
.recovery-list li > .ui-button,
.recovery-targets li > .ui-button {
  flex-shrink: 0;
  white-space: nowrap;
}
.recovery-advanced {
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-lg);
  background: var(--ui-bg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.recovery-advanced-trigger {
  display: flex;
  align-items: center;
  width: 100%;
  justify-content: flex-start;
  gap: 0.625rem;
  padding: 0.875rem 1.25rem;
  border-radius: 0;
  color: var(--ui-text);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
}
.recovery-advanced-trigger > svg:first-child {
  color: var(--ui-text-muted);
  flex-shrink: 0;
}
.recovery-advanced-label {
  flex-shrink: 0;
}
.recovery-advanced-hint {
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recovery-advanced-body {
  display: grid;
  gap: 1rem;
  padding: 1rem 1.25rem 1.25rem;
  border-top: 1px solid var(--ui-border-muted);
}
.recovery-diagnostics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.625rem;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.recovery-preview {
  display: grid;
  gap: 1.25rem;
}
.recovery-preview p {
  margin: 0;
}
.recovery-counts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
  gap: 0.625rem;
  margin: 0;
}
.recovery-counts > div {
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.recovery-counts dt {
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
}
.recovery-counts dd {
  margin: 0.25rem 0 0;
  font-family: var(--font-heading);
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
  border-radius: var(--radius-md);
  background: var(--ui-bg);
}
.recovery-hits li {
  display: flex;
  gap: 0.75rem;
  padding: 0.875rem 1rem;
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
.recovery-footer {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 0.625rem;
}
.recovery-result {
  border: 1px solid var(--ui-border-muted);
  border-left: 1px solid var(--green);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  padding: 0.875rem 1rem;
  display: grid;
  gap: 0.625rem;
}
@media (max-width: 850px) {
  .recovery-policy-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .recovery-targets li {
    flex-wrap: wrap;
  }
  .recovery-targets li > div {
    flex-basis: 100%;
  }
  .recovery-list li {
    flex-direction: column;
    align-items: stretch;
  }
  .recovery-advanced-hint {
    display: none;
  }
  .recovery-search {
    flex-wrap: wrap;
  }
}
@media (prefers-reduced-motion: reduce) {
  .recovery-chevron {
    transition: none;
  }
}
</style>
