<script setup lang="ts">
import { UiButton } from '../ui'
import { t } from '../../i18n'
import type { ReadingRound } from '../../core/reading-round'

defineProps<{
  session?: { sourceId: string; mediaId: string }
  round?: ReadingRound
  roundEnded: boolean
  roundFilterLabel: string
  hasRoundFilter: boolean
  hasError: boolean
  busy: boolean
  moving: boolean
  arranging: boolean
  loading: boolean
  canMove: boolean
}>()

const emit = defineEmits<{
  finishSession: []
  nextSource: []
  stopRound: []
}>()
</script>

<template>
  <section v-if="session" class="reading-round" :aria-label="t('本轮阅读')">
    <p>{{ t('阅读位置会保存；可安排下次阅读，或直接继续。') }}</p>
    <UiButton
      variant="primary"
      type="button"
      :disabled="busy || moving || arranging || loading"
      @click="emit('finishSession')"
    >
      {{ t(hasError ? '跳过本篇' : '完成阅读，继续学习') }}
    </UiButton>
  </section>
  <section
    v-if="round && !roundEnded"
    class="reading-round"
    :aria-label="t('本轮阅读')"
    :aria-busy="moving || arranging"
  >
    <div>
      <strong>{{
        t('第 {number} 篇，共 {total} 篇', {
          number: round.cursor + 1,
          total: round.entries.length,
        })
      }}</strong>
      <p class="form-note">{{ t('本轮按开始时的顺序阅读。') }}</p>
      <p v-if="hasRoundFilter" class="form-note reading-round-filter">{{ roundFilterLabel }}</p>
    </div>
    <div class="source-actions">
      <UiButton variant="primary" type="button" :disabled="!canMove" @click="emit('nextSource')">
        {{ t(round.cursor + 1 === round.entries.length ? '完成本轮' : '下一篇') }}
      </UiButton>
      <UiButton
        variant="ghost"
        type="button"
        :disabled="busy || moving || arranging"
        @click="emit('stopRound')"
      >
        {{ t('结束本轮') }}
      </UiButton>
    </div>
  </section>
</template>

<style scoped>
.reading-round {
  position: sticky;
  top: 0.75rem;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.875rem 1.125rem;
  margin-bottom: 1rem;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--sage);
}
.reading-round strong {
  font-size: var(--font-size-body);
}
.reading-round .form-note {
  margin: 0.4rem 0 0;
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
