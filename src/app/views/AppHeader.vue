<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import { AlertTriangle, ChevronDown, ChevronRight, Redo2, Terminal, Undo2 } from '@lucide/vue'
import { UiButton, UiStatus } from '../../components/ui'
import { t } from '../../i18n'
import { desktopEdition } from '../../edition'
import { DraftWorkbench } from '@repeaty-platform'
import { useOptionalLogs } from '../../logs'
import { useApplication } from '../context'
import type { AttentionItem } from '../createApplication'
import { coreNavigationLabel } from '../navigation-items'

const props = withDefaults(defineProps<{ mobileShell?: boolean }>(), {
  mobileShell: false,
})
const {
  workspace,
  mcpSelection,
  review,
  mixed,
  shortcutLocked,
  canUndoAction,
  undoTitle,
  undoLastAction,
  canRedoAction,
  redoTitle,
  redoLastAction,
  attention,
  openSyncSettings,
  tab,
  activePluginPage,
} = useApplication()
const logs = useOptionalLogs()

/**
 * The desktop toolbar is the window's drag handle. Controls inside it still receive clicks;
 * Tauri only starts a drag from non-interactive descendants.
 */
const dragRegion = desktopEdition ? 'deep' : undefined
const pageTitle = computed(() => {
  const current = tab?.value
  if (current === 'plugin-page') {
    const title = activePluginPage?.value?.contribution.title
    return title ? t(title) : ''
  }
  const label = current ? coreNavigationLabel(current) : undefined
  return label ? t(label) : ''
})

const attentionOpen = shallowRef(false)
const attentionSummary = computed(() => attention?.value)
const showAttentionChip = computed(
  () => !mixed.value && !review.value && Boolean(attentionSummary.value?.visible),
)
const attentionChipText = computed(() => {
  const summary = attentionSummary.value
  if (!summary) return ''
  if (summary.count > 0) return t('{count} 项需要处理', { count: summary.count })
  return t('正在同步…')
})

watch(showAttentionChip, (visible) => {
  if (!visible) attentionOpen.value = false
})

function runAttentionItem(item: AttentionItem) {
  if (item.disabled) return
  attentionOpen.value = false
  void item.action()
}

function viewSyncProgress() {
  attentionOpen.value = false
  openSyncSettings?.()
}
</script>
<template>
  <header v-if="!props.mobileShell" class="topbar" :data-tauri-drag-region="dragRegion">
    <div class="topbar-context">
      <strong v-if="mixed || review" class="topbar-session-title">{{
        mixed ? t('混合学习') : t('复习')
      }}</strong>
      <span v-else-if="pageTitle" class="topbar-title">{{ pageTitle }}</span>
      <UPopover
        v-if="showAttentionChip && attentionSummary"
        v-model:open="attentionOpen"
        :modal="false"
        :content="{ side: 'bottom', align: 'start', sideOffset: 6 }"
        :ui="{ content: 'attention-popover' }"
      >
        <button
          type="button"
          class="topbar-attention-trigger"
          :data-attention-tone="attentionSummary.tone"
          :aria-label="attentionChipText"
          :aria-expanded="attentionOpen"
          aria-haspopup="dialog"
        >
          <UiStatus :tone="attentionSummary.tone" class="topbar-attention-chip">
            <AlertTriangle
              v-if="attentionSummary.tone === 'warning'"
              :size="13"
              aria-hidden="true"
            />
            <span>{{ attentionChipText }}</span>
            <ChevronDown v-if="attentionSummary.count > 0" :size="13" aria-hidden="true" />
          </UiStatus>
        </button>
        <template #content>
          <div class="attention-panel" role="region" :aria-label="t('需要处理')">
            <div class="attention-panel__header">{{ t('需要处理') }}</div>
            <ul v-if="attentionSummary.items.length" class="attention-panel__list">
              <li
                v-for="item in attentionSummary.items"
                :key="item.id"
                class="attention-row"
                :data-attention-kind="item.kind"
              >
                <div class="attention-row__copy">
                  <div class="attention-row__line">
                    <span class="attention-row__category">{{ item.category }}</span>
                    <span
                      class="attention-row__label"
                      :class="{ 'attention-row__label--warning': item.severity === 'warning' }"
                      >{{ item.label }}</span
                    >
                  </div>
                  <span v-if="item.disabled && item.disabledReason" class="attention-row__hint">{{
                    item.disabledReason
                  }}</span>
                </div>
                <UiButton
                  v-if="item.actionStyle === 'primary'"
                  variant="primary"
                  size="sm"
                  type="button"
                  class="attention-row__action"
                  :disabled="Boolean(item.disabled)"
                  :title="item.disabledReason"
                  @click="runAttentionItem(item)"
                >
                  {{ item.actionLabel }}
                </UiButton>
                <UiButton
                  v-else
                  variant="ghost"
                  size="sm"
                  type="button"
                  class="attention-row__action"
                  :disabled="Boolean(item.disabled)"
                  @click="runAttentionItem(item)"
                >
                  {{ item.actionLabel }}<ChevronRight :size="14" aria-hidden="true" />
                </UiButton>
              </li>
            </ul>
            <div v-else class="attention-row" data-attention-kind="sync-busy">
              <div class="attention-row__copy">
                <div class="attention-row__line">
                  <span class="attention-row__category">{{ t('同步') }}</span>
                  <span class="attention-row__label">{{ t('正在同步学习库…') }}</span>
                </div>
              </div>
              <UiButton
                variant="ghost"
                size="sm"
                type="button"
                class="attention-row__action"
                @click="viewSyncProgress"
              >
                {{ t('查看') }}<ChevronRight :size="14" aria-hidden="true" />
              </UiButton>
            </div>
          </div>
        </template>
      </UPopover>
    </div>
    <div class="topbar-tools">
      <UiButton
        variant="ghost"
        icon
        type="button"
        class="topbar-action"
        :disabled="shortcutLocked || !canUndoAction"
        :aria-label="undoTitle"
        :title="undoTitle"
        aria-keyshortcuts="Control+Z Meta+Z"
        @click="undoLastAction"
      >
        <Undo2 :size="18" aria-hidden="true" />
      </UiButton>
      <UiButton
        variant="ghost"
        icon
        type="button"
        class="topbar-action"
        :disabled="shortcutLocked || !canRedoAction"
        :aria-label="redoTitle"
        :title="redoTitle"
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
        @click="redoLastAction"
      >
        <Redo2 :size="18" aria-hidden="true" />
      </UiButton>
      <UiButton
        v-if="logs"
        variant="ghost"
        icon
        type="button"
        class="topbar-action topbar-log-action"
        :class="{ 'is-active': logs.open.value }"
        :aria-pressed="logs.open.value"
        :aria-label="
          logs.unreadErrors.value
            ? t('{count} 条未读错误日志', { count: logs.unreadErrors.value })
            : t('输出日志')
        "
        :title="t('打开 / 关闭输出日志')"
        aria-keyshortcuts="Control+J Meta+J"
        @click="logs.toggleLogPanel()"
      >
        <Terminal :size="17" aria-hidden="true" />
        <span v-if="logs.unreadErrors.value" class="topbar-log-badge" aria-hidden="true">{{
          logs.unreadErrors.value > 99 ? '99+' : logs.unreadErrors.value
        }}</span>
      </UiButton>
      <component
        v-if="DraftWorkbench"
        :is="DraftWorkbench"
        :workspace="workspace"
        :selection="mcpSelection"
        @close-selection="mcpSelection = undefined"
      />
    </div>
  </header>
</template>
