<script setup lang="ts">
import { UiButton } from '../../components/ui'
import { t } from '../../i18n'
import { Undo2, Redo2, Terminal } from '@lucide/vue'
import { DraftWorkbench } from '@repeaty-platform'
import { useOptionalLogs } from '../../logs'
import { useApplication } from '../context'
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
} = useApplication()
const logs = useOptionalLogs()
</script>
<template>
  <header v-if="!props.mobileShell" class="topbar">
    <div class="topbar-context">
      <strong v-if="mixed || review" class="topbar-session-title">{{
        mixed ? t('混合学习') : t('复习')
      }}</strong>
    </div>
    <div class="topbar-tools">
      <UiButton
        variant="ghost"
        icon
        type="button"
        class="topbar-action"
        :disabled="shortcutLocked || !canUndoAction"
        :aria-label="t('撤销')"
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
        :aria-label="t('重做')"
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
