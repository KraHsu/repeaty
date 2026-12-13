<script setup lang="ts">
import '../../styles/content-pages.css'
import { createReusableTemplate } from '@vueuse/core'
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, ShieldCheck } from '@lucide/vue'
import AppPage from '../../components/AppPage.vue'
import {
  SettingGroup,
  SettingSection,
  UiButton,
  UiCollapsible,
  UiNotice,
  UiProgress,
  UiStatus,
} from '../../components/ui'
import { t, locale } from '../../i18n'
import { desktopEdition } from '../../edition'
import { useApplication } from '../context'
import { WorkspaceBackupTools } from '@repeaty-platform'

const {
  workspace,
  library,
  busy,
  backups,
  backupError,
  offline,
  run,
  upload,
  transfer,
  filePicker,
  cancelTransfer,
  exportData,
  openSnapshot,
  importData,
} = useApplication()

const hasFullBackup = Boolean(WorkspaceBackupTools)
const [DefineSnapshots, ReuseSnapshots] = createReusableTemplate()
const [DefineTransfer, ReuseTransfer] = createReusableTemplate()

function bindUpload(instance: unknown) {
  upload.value = instance as typeof upload.value
}
</script>

<template>
  <DefineSnapshots>
    <SettingSection
      :title="t('库内自动快照')"
      :description="
        t(
          desktopEdition
            ? '与当前库保存在同一文件夹中，保留最近 10 份学习数据及附件。'
            : '使用期间自动保存最近 10 份学习数据及附件，清除网站数据会一并删除。',
        )
      "
      class="backup-snapshots-section"
    >
      <template #actions>
        <UiStatus tone="warning">{{ t('会替换当前库') }}</UiStatus>
        <UiButton
          variant="secondary"
          :disabled="busy || !library.notes.length"
          @click="run(() => workspace.backupNow(true), '快照已保存；未变化的数据不会重复备份')"
        >
          {{ t('立即创建快照') }}
        </UiButton>
      </template>
      <UiNotice tone="warning">
        {{
          t(
            desktopEdition
              ? '恢复库内快照会替换当前学习库的数据；操作前会先自动创建一份当前数据的安全快照。快照与当前库在同一文件夹，不能替代独立完整备份。'
              : '恢复库内快照会替换当前学习库的数据；操作前会先自动创建一份当前数据的安全快照。保留最近 10 份及其图片和音频；清除网站数据会一并删除快照。',
          )
        }}
      </UiNotice>
      <UiNotice v-if="backupError" tone="error">{{ t(backupError) }}</UiNotice>
      <ul v-if="backups.length" class="snapshot-list backup-snapshot-list">
        <li v-for="backup in backups" :key="backup.id">
          <div>
            <strong>{{ t(backup.reason) }}</strong>
            <span>{{
              t('{p0} · {p1} 条笔记 · {p2} 张卡片', {
                p0: new Date(backup.createdAt).toLocaleString(locale),
                p1: backup.notes,
                p2: backup.cards,
              })
            }}</span>
          </div>
          <UiButton variant="danger" :disabled="busy" @click="openSnapshot(backup.id)">
            {{ t('恢复此快照（替换当前学习库）') }}
          </UiButton>
        </li>
      </ul>
      <p v-else class="form-note">
        {{ t('暂无快照。添加卡片后可手动创建，也会自动保存。') }}
      </p>
    </SettingSection>
  </DefineSnapshots>

  <DefineTransfer>
    <SettingGroup
      :title="t('迁移与分享')"
      :description="t('导出数据包用于更换设备或分享给他人，或从备份文件导入并替换当前学习库。')"
      class="backup-transfer-group"
    >
      <div class="backup-transfer-grid">
        <SettingSection
          :title="t('数据导出（用于迁移或分享）')"
          :description="
            t(
              desktopEdition
                ? '导出卡组、卡片、复习记录、学习材料、图片和音频（.repeaty 数据包），适合迁移设备或分享。'
                : '导出全部学习数据、学习材料、图片和音频（.repeaty 数据包），适合备份、迁移或分享。',
            )
          "
          class="backup-transfer-card"
        >
          <div class="backup-meta">
            {{
              t('{p0} 个卡组 · {p1} 张卡片 · {p2} 次复习', {
                p0: library.decks.length,
                p1: library.cards.length,
                p2: library.reviews.length,
              })
            }}
          </div>
          <div class="backup-actions">
            <UiButton
              :variant="hasFullBackup ? 'secondary' : 'primary'"
              :disabled="busy || !!transfer"
              @click="exportData()"
            >
              <ArrowDownToLine :size="16" />{{ t('导出数据包') }}
            </UiButton>
            <UiButton
              v-if="filePicker"
              variant="secondary"
              :disabled="busy || !!transfer"
              @click="exportData('file')"
            >
              {{ t('直接保存到文件') }}
            </UiButton>
          </div>
          <p v-if="filePicker" class="form-note">
            {{ t('大备份可直接写入文件，减少内存占用。') }}
          </p>
          <UiCollapsible
            class="backup-other-formats"
            :default-open="false"
            :unmount-on-hide="false"
          >
            <template #default="{ open }">
              <UiButton variant="ghost" class="backup-collapsible-trigger">
                <span>{{ t('其他格式') }}</span>
                <ChevronDown
                  :size="16"
                  class="backup-collapsible-chevron"
                  :class="{ 'is-open': open }"
                  aria-hidden="true"
                />
              </UiButton>
            </template>
            <template #content>
              <div class="backup-legacy-row">
                <div>
                  <p class="backup-legacy-title">{{ t('兼容格式（旧版 JSON）') }}</p>
                  <p class="form-note">
                    {{ t('仅导出纯文本学习数据（.json，不含图片和音频），用于兼容旧版导入。') }}
                  </p>
                </div>
                <UiButton
                  variant="secondary"
                  :disabled="busy || !!transfer"
                  @click="exportData('json')"
                >
                  {{ t('导出兼容格式') }}
                </UiButton>
              </div>
            </template>
          </UiCollapsible>
        </SettingSection>

        <SettingSection
          :title="t('导入学习库')"
          :description="
            t(
              '支持数据包（.repeaty）和兼容格式（.json）。检查并确认后，将用导入文件替换当前学习库。',
            )
          "
          class="backup-transfer-card"
        >
          <UiNotice tone="warning">
            {{ t('导入会替换当前学习库中的卡组、卡片和复习进度。建议先备份当前数据。') }}
          </UiNotice>
          <div class="backup-meta">{{ t('.repeaty 最大 2 GB · 旧版 JSON 最大 100 MB') }}</div>
          <div class="backup-actions">
            <input
              :ref="bindUpload"
              class="sr-only"
              type="file"
              accept=".repeaty,.zip,.json,application/zip,application/json"
              :disabled="busy || !!transfer"
              :aria-label="t('导入备份文件')"
              @change="importData"
            />
            <UiButton variant="danger" :disabled="busy || !!transfer" @click="upload?.click()">
              <ArrowUpFromLine :size="16" />{{ t('替换当前学习库') }}
            </UiButton>
          </div>
        </SettingSection>
      </div>
    </SettingGroup>
  </DefineTransfer>

  <AppPage
    class="data-page"
    :title="t('备份与恢复')"
    :description="t('保护本地学习库、从备份或快照恢复，以及迁移分享数据。')"
  >
    <div class="backup-page-stack">
      <section class="storage-banner data-overview">
        <ShieldCheck :size="29" aria-hidden="true" />
        <div>
          <h2>
            {{ t(desktopEdition ? '保存在本地学习库中' : '保存在当前浏览器') }}
          </h2>
          <p>
            {{
              t(
                desktopEdition
                  ? '本地学习库保存在此设备。更换设备或卸载前，请先做好完整备份。'
                  : '数据仅保存在当前浏览器，不会自动同步。清除网站数据会删除卡片和复习记录，请定期导出备份。',
              )
            }}
          </p>
        </div>
        <dl class="data-overview-counts">
          <div>
            <dt>{{ t('卡组') }}</dt>
            <dd>{{ library.decks.length }}</dd>
          </div>
          <div>
            <dt>{{ t('卡片') }}</dt>
            <dd>{{ library.cards.length }}</dd>
          </div>
          <div>
            <dt>{{ t('学习材料') }}</dt>
            <dd>{{ library.sources.length }}</dd>
          </div>
        </dl>
      </section>

      <UiNotice v-if="offline.updateReady.value" tone="info" :title="t('有新版本可用')">
        {{ t('刷新页面即可应用已下载的新版本。') }}
        <template #actions>
          <UiButton variant="secondary" :disabled="busy" @click="offline.applyUpdate">
            {{ t('刷新以更新版本') }}
          </UiButton>
        </template>
      </UiNotice>

      <div v-if="transfer" class="transfer-status" role="status">
        <span>{{ t(transfer.label) }} {{ Math.floor(transfer.percent) }}%</span>
        <UiProgress :model-value="transfer.percent" :max="100" :aria-label="t(transfer.label)" />
        <UiButton variant="secondary" @click="cancelTransfer">
          {{ t('取消传输') }}
        </UiButton>
      </div>

      <component :is="WorkspaceBackupTools" v-if="WorkspaceBackupTools">
        <template #snapshots>
          <ReuseSnapshots />
        </template>
        <template #transfer>
          <ReuseTransfer />
        </template>
      </component>

      <template v-else>
        <ReuseTransfer />
        <SettingGroup
          :title="t('恢复（备份与快照）')"
          :description="t('从浏览器内自动保存的快照恢复学习库。')"
        >
          <ReuseSnapshots />
        </SettingGroup>
      </template>
    </div>
  </AppPage>
</template>

<style scoped>
.backup-page-stack {
  display: grid;
  gap: 1.25rem;
  min-width: 0;
}
.backup-page-stack :deep(.ui-setting-group) {
  margin-bottom: 0;
}
.backup-page-stack .storage-banner {
  margin-top: 0;
}
.backup-transfer-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
  align-items: start;
}
.backup-transfer-card {
  min-width: 0;
}
.backup-snapshot-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.backup-snapshot-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.875rem;
}
.backup-snapshot-list li + li {
  border-top: 1px solid var(--ui-border-muted);
}
.backup-snapshot-list li > div {
  display: grid;
  gap: 0.15rem;
  min-width: 0;
}
.backup-snapshot-list li > .ui-button {
  flex-shrink: 0;
}
.backup-other-formats {
  margin-top: 0.75rem;
  border-top: 1px solid var(--ui-border-muted);
  padding-top: 0.5rem;
}
.backup-collapsible-trigger {
  width: 100%;
  justify-content: space-between;
  padding-inline: 0.25rem;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
}
.backup-collapsible-chevron {
  transform: rotate(-90deg);
  transition: transform var(--motion-base, 200ms) ease-out;
}
.backup-collapsible-chevron.is-open {
  transform: rotate(0deg);
}
.backup-legacy-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.625rem 0.25rem 0.25rem;
}
.backup-legacy-row > div {
  min-width: 0;
}
.backup-legacy-title {
  margin: 0 0 0.2rem;
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
}
.backup-legacy-row .form-note {
  margin: 0;
}
@media (max-width: 960px) {
  .backup-transfer-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 720px) {
  .backup-legacy-row {
    flex-direction: column;
    align-items: stretch;
  }
}
@media (prefers-reduced-motion: reduce) {
  .backup-collapsible-chevron {
    transition: none;
  }
}
</style>
