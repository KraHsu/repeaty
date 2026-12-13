<script setup lang="ts">
import { FileText, Plus } from '@lucide/vue'
import { UiButton } from '../ui'
import { t } from '../../i18n'
import type { SourceQueueView } from '../../core/source-queue'

defineProps<{
  mode: 'round-ended' | 'queue-empty'
  hasSources: boolean
  hasFilters: boolean
  view: SourceQueueView
  roundFilterLabel?: string
  hasRoundFilter?: boolean
  canRestartRound?: boolean
  canImport?: boolean
  busy: boolean
  moving: boolean
}>()

const emit = defineEmits<{
  restartRound: []
  stopRound: []
  review: []
  import: []
}>()
</script>

<template>
  <section
    v-if="mode === 'round-ended'"
    class="empty-state source-queue-empty reading-round-complete"
    :aria-label="t('本轮阅读')"
  >
    <FileText :size="32" />
    <h2>{{ t('本轮结束') }}</h2>
    <p>{{ t('已到本轮末尾，阅读位置已保存。') }}</p>
    <p v-if="hasRoundFilter" class="form-note reading-round-filter">{{ roundFilterLabel }}</p>
    <div class="source-actions">
      <UiButton
        variant="primary"
        type="button"
        :disabled="busy || moving || !canRestartRound"
        @click="emit('restartRound')"
      >
        {{ t('再读一轮') }}
      </UiButton>
      <UiButton
        variant="secondary"
        type="button"
        :disabled="busy || moving"
        @click="emit('stopRound')"
      >
        {{ t('返回材料') }}
      </UiButton>
      <UiButton
        variant="secondary"
        type="button"
        :disabled="busy || moving"
        @click="emit('review')"
      >
        {{ t('去复习卡片') }}
      </UiButton>
    </div>
  </section>
  <section v-else class="empty-state source-queue-empty">
    <FileText :size="36" aria-hidden="true" />
    <h2>
      {{
        t(
          !hasSources
            ? '还没有学习材料'
            : hasFilters
              ? '没有匹配的材料'
              : view === 'ready'
                ? '暂无待阅读材料'
                : '选择一篇材料开始阅读',
        )
      }}
    </h2>
    <p>
      {{
        t(
          !hasSources
            ? '导入文本或 Markdown，也可以直接粘贴。原文会保存在当前学习库中。'
            : hasFilters
              ? '更换关键词或调整筛选条件。'
              : view === 'ready'
                ? '切换到稍后阅读或已归档查看材料。'
                : '当前列表为空。',
        )
      }}
    </p>
    <UiButton
      v-if="!hasSources && canImport"
      variant="primary"
      type="button"
      :disabled="busy || moving"
      @click="emit('import')"
    >
      <Plus :size="16" aria-hidden="true" />{{ t('导入材料') }}
    </UiButton>
  </section>
</template>

<style scoped>
.source-queue-empty {
  padding: 2rem 1rem;
}
.reading-round-complete .source-actions {
  justify-content: center;
}
.reading-round-filter {
  overflow-wrap: anywhere;
}
.source-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
</style>
