<script setup lang="ts">
import { ChevronLeft, Quote } from '@lucide/vue'
import AppModal from '../AppModal.vue'
import { UiButton } from '../ui'
import { t } from '../../i18n'
import type { Source, SourceExcerpt, SourceQueueAction } from '../../core/source-data'
import type { SourceQueueState } from '../../core/source-queue'

defineProps<{
  source?: Source
  isMobile: boolean
  mobileReaderActive: boolean
  mobileActionsOpen: boolean
  editingContent: boolean
  editableText: boolean
  roundEnded: boolean
  hasSession: boolean
  hasWorkbench: boolean
  hasDecks: boolean
  hasOriginal: boolean
  readerReady: boolean
  readingPercent: number
  excerpt?: SourceExcerpt
  savedExcerptsCount: number
  queueState?: SourceQueueState
  busy: boolean
  savingReading: boolean
  moving: boolean
  arranging: boolean
  loading: boolean
  hasError: boolean
  exporting: boolean
  savingDetails: boolean
  canMove: boolean
}>()

const emit = defineEmits<{
  closeMobileReader: []
  closeMobileActions: []
  remember: []
  handleMobileExcerpt: []
  openReadSchedule: []
  arrange: [action: SourceQueueAction]
  openExcerpt: []
  createFromExcerpt: []
  openOrigin: []
  createFromWholeExcerpt: []
  openMobileContext: []
  beginEdit: []
  openDetails: []
  openDefer: []
  openIntervalReset: []
  restartReader: []
  openVersions: []
  download: []
  openDelete: []
}>()

function runAction(action: () => void) {
  emit('closeMobileActions')
  action()
}
</script>

<template>
  <div
    v-if="mobileReaderActive && source && !editingContent && !roundEnded"
    class="source-mobile-reader-safe"
    aria-hidden="true"
  />
  <div
    v-if="mobileReaderActive && source && !editingContent && !roundEnded"
    class="source-mobile-reader-dock"
    role="toolbar"
    :aria-label="t('学习材料')"
  >
    <UiButton
      variant="ghost"
      type="button"
      class="source-mobile-dock-icon"
      :disabled="busy || moving || arranging"
      :aria-label="t('返回')"
      @click="emit('closeMobileReader')"
    >
      <ChevronLeft :size="21" aria-hidden="true" />
    </UiButton>
    <UiButton
      variant="ghost"
      type="button"
      class="source-mobile-dock-progress"
      :disabled="busy || !readerReady"
      :aria-label="t('保存阅读位置')"
      @click="emit('remember')"
    >
      <span class="source-mobile-progress-track" aria-hidden="true">
        <span class="source-mobile-progress-fill" :style="{ width: `${readingPercent}%` }" />
      </span>
      <span class="source-mobile-progress-pct">{{ readingPercent }}%</span>
    </UiButton>
    <UiButton
      variant="ghost"
      type="button"
      class="source-mobile-dock-excerpt"
      :class="{ 'has-selection': !!excerpt }"
      :disabled="busy"
      :aria-label="excerpt ? t('保存为摘录') : t('摘录')"
      @click="emit('handleMobileExcerpt')"
    >
      <Quote :size="18" aria-hidden="true" />
      <span>{{ t('摘录') }}</span>
      <span v-if="savedExcerptsCount" class="source-mobile-dock-count">{{
        savedExcerptsCount
      }}</span>
    </UiButton>
    <UiButton
      v-if="queueState !== 'archived'"
      variant="primary"
      type="button"
      class="source-mobile-dock-cta"
      :disabled="!canMove"
      @click="emit('openReadSchedule')"
    >
      {{ t('读过，安排下次') }}
    </UiButton>
    <UiButton
      v-else
      variant="primary"
      type="button"
      class="source-mobile-dock-cta"
      :disabled="busy || arranging || moving"
      @click="emit('arrange', { type: 'restore' })"
    >
      {{ t('加入待阅读') }}
    </UiButton>
  </div>
  <AppModal
    v-if="isMobile && mobileActionsOpen && source"
    :title="t('更多操作')"
    @close="emit('closeMobileActions')"
  >
    <div class="source-mobile-actions-sheet">
      <div class="source-mobile-actions-group">
        <UiButton
          v-if="excerpt"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy"
          @click="runAction(() => emit('openExcerpt'))"
        >
          {{ t('保存为摘录') }}
        </UiButton>
        <UiButton
          v-if="excerpt"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || !hasDecks"
          @click="runAction(() => emit('createFromExcerpt'))"
        >
          {{ t('用摘录制卡') }}
        </UiButton>
        <UiButton
          v-if="source.kind === 'excerpt' && hasOriginal"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy"
          @click="runAction(() => emit('openOrigin'))"
        >
          {{ t('查看出处') }}
        </UiButton>
        <UiButton
          v-if="source.kind === 'excerpt'"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || !hasDecks"
          @click="runAction(() => emit('createFromWholeExcerpt'))"
        >
          {{ t('用此摘录制卡') }}
        </UiButton>
        <UiButton
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          @click="emit('openMobileContext')"
        >
          {{ t('上下文') }}
        </UiButton>
        <UiButton
          v-if="hasWorkbench && !hasSession && !editingContent && editableText"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || moving || loading || hasError"
          @click="runAction(() => emit('beginEdit'))"
        >
          {{ t('编辑正文') }}
        </UiButton>
        <UiButton
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || moving || arranging || exporting || savingDetails || editingContent"
          @click="runAction(() => emit('openDetails'))"
        >
          {{ t('编辑材料信息') }}
        </UiButton>
      </div>
      <div class="source-mobile-actions-group">
        <UiButton
          v-if="queueState !== 'archived'"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="!canMove"
          @click="runAction(() => emit('openReadSchedule'))"
        >
          {{ t('读过，安排下次') }}
        </UiButton>
        <UiButton
          v-if="queueState !== 'ready'"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || arranging || moving"
          @click="runAction(() => emit('arrange', { type: 'restore' }))"
        >
          {{ t('加入待阅读') }}
        </UiButton>
        <UiButton
          v-if="queueState !== 'archived'"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || arranging || moving"
          @click="runAction(() => emit('openDefer'))"
        >
          {{ t('稍后阅读') }}
        </UiButton>
        <UiButton
          v-if="queueState !== 'archived'"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || arranging || moving"
          @click="runAction(() => emit('arrange', { type: 'archive' }))"
        >
          {{ t('归档材料') }}
        </UiButton>
        <UiButton
          v-if="source.readingIntervalDays || source.adaptiveReading"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || arranging || moving"
          @click="runAction(() => emit('openIntervalReset'))"
        >
          {{ t('重置间隔') }}
        </UiButton>
      </div>
      <div class="source-mobile-actions-group">
        <UiButton
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || !readerReady"
          @click="runAction(() => emit('remember'))"
        >
          {{ t('保存阅读位置') }}
        </UiButton>
        <UiButton
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || !readerReady"
          @click="runAction(() => emit('restartReader'))"
        >
          {{ t('从头阅读') }}
        </UiButton>
        <UiButton
          v-if="source.versions?.length"
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="busy || moving"
          @click="runAction(() => emit('openVersions'))"
        >
          {{ t('历史版本') }}
        </UiButton>
        <UiButton
          variant="ghost"
          type="button"
          class="source-mobile-action-row"
          :disabled="loading || hasError || exporting"
          @click="runAction(() => emit('download'))"
        >
          {{ t('导出原文') }}
        </UiButton>
      </div>
      <div class="source-mobile-actions-group">
        <UiButton
          variant="ghost"
          type="button"
          class="source-mobile-action-row source-danger-action"
          :disabled="(busy && !savingReading) || exporting || moving"
          @click="runAction(() => emit('openDelete'))"
        >
          {{ t('删除材料') }}
        </UiButton>
      </div>
    </div>
  </AppModal>
</template>

<style scoped>
.source-danger-action {
  color: var(--ui-error);
}
.source-mobile-progress-track {
  flex: 1;
  min-width: 2.5rem;
  height: 3px;
  border-radius: 2px;
  background: var(--app-fill-hover);
  overflow: hidden;
  display: block;
}
.source-mobile-progress-fill {
  display: block;
  height: 100%;
  background: var(--ui-primary);
}
.source-mobile-progress-pct {
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.source-mobile-reader-safe {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  height: calc(var(--safe-bottom, 0px) + 18px);
  background: var(--app-rail);
  z-index: 39;
  pointer-events: none;
}
.source-mobile-reader-dock {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(var(--safe-bottom, 0px) + 10px);
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.4375rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-lg);
  background: var(--app-rail-vibrancy);
  -webkit-backdrop-filter: blur(24px);
  backdrop-filter: blur(24px);
  box-shadow: var(--shadow-popover);
}
.source-mobile-dock-icon {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  justify-content: center;
  flex-shrink: 0;
  color: var(--ui-text);
}
.source-mobile-dock-progress {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding-inline: 0.375rem;
  gap: 0.5rem;
}
.source-mobile-dock-excerpt {
  min-height: 44px;
  padding-inline: 0.625rem;
  gap: 0.3rem;
  flex-shrink: 0;
  color: var(--ui-text);
  font-size: var(--font-size-meta);
}
.source-mobile-dock-excerpt.has-selection {
  background: var(--app-accent-tint);
  color: var(--ui-primary);
}
.source-mobile-dock-count {
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
}
.source-mobile-dock-cta {
  min-height: 44px;
  padding-inline: 0.75rem;
  flex-shrink: 0;
  white-space: nowrap;
  font-size: var(--font-size-control);
}
</style>
