<script setup lang="ts">
import { UiButton } from '../../components/ui'
import { t } from '../../i18n'
import { Undo2, Redo2 } from '@lucide/vue'
import { DraftWorkbench } from '@repeaty-platform'
import { useApplication } from '../context'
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
</script>
<template>
  <header class="topbar">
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
