<script setup lang="ts">
import { computed } from 'vue'
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue'
import AppModal from '../AppModal.vue'
import { UiButton, UiInput, UiSelect } from '../ui'
import { duration, locale, t } from '../../i18n'
import { READING_INTERVAL_DAYS, type ReadingFeedback, type Source } from '../../core/source-data'
import { nextReadingDay } from '../../core/source-queue'
import type { StudySettings } from '../../core/study-settings'
import { formatReadingDate } from './constants'

const props = defineProps<{
  source?: Source
  now: Date
  scheduling: StudySettings
  schedulingRead: boolean
  resettingInterval: boolean
  deferring: boolean
  scheduleMode: 'fixed' | 'adaptive'
  readingFeedback: ReadingFeedback
  selectedPlan?: { intervalDays: number; date: string }
  deferDate: string
  deferOptions: readonly { label: string; date: string }[]
  busy: boolean
  arranging: boolean
  canMove: boolean
  actionError?: string
}>()

const emit = defineEmits<{
  'update:schedulingRead': [value: boolean]
  'update:resettingInterval': [value: boolean]
  'update:deferring': [value: boolean]
  'update:scheduleMode': [value: 'fixed' | 'adaptive']
  'update:readingFeedback': [value: ReadingFeedback]
  'update:deferDate': [value: string]
  saveReadSchedule: []
  resetInterval: []
  saveDefer: [date: string]
}>()

const minDeferDate = computed(() => nextReadingDay(props.now, 1, props.scheduling))
const scheduleModeItems = computed(() => [
  { label: t('固定递增'), value: 'fixed' },
  { label: t('自适应'), value: 'adaptive' },
])
const feedbackItems = computed(() => [
  { value: 'again', label: t('需要再读') },
  { value: 'good', label: t('基本理解') },
  { value: 'easy', label: t('已经熟悉') },
])
</script>

<template>
  <AppModal
    v-if="schedulingRead && source && selectedPlan"
    :title="t('读完 · 安排下次')"
    :busy="busy || arranging"
    :error="actionError"
    @close="emit('update:schedulingRead', false)"
  >
    <form class="source-defer-form" @submit.prevent="emit('saveReadSchedule')">
      <label for="reading-schedule-mode">{{ t('间隔方式') }}</label>
      <UiSelect
        id="reading-schedule-mode"
        :items="scheduleModeItems"
        :model-value="scheduleMode"
        :disabled="busy || arranging"
        @update:model-value="emit('update:scheduleMode', $event as 'fixed' | 'adaptive')"
      />
      <fieldset
        v-if="scheduleMode === 'adaptive'"
        class="reading-feedback"
        :disabled="busy || arranging"
      >
        <legend>{{ t('这次理解如何？') }}</legend>
        <URadioGroup
          :model-value="readingFeedback"
          name="reading-feedback"
          :disabled="busy || arranging"
          :items="feedbackItems"
          @update:model-value="emit('update:readingFeedback', $event as ReadingFeedback)"
        />
      </fieldset>
      <p class="source-interval-summary">
        {{ t('本次间隔：{interval}', { interval: duration(selectedPlan.intervalDays, 'day') }) }}
      </p>
      <p class="source-interval-date">
        {{ t('下次阅读：{date}', { date: formatReadingDate(selectedPlan.date, locale) }) }}
      </p>
      <ol v-if="scheduleMode === 'fixed'" class="source-interval-steps" :aria-label="t('阅读间隔')">
        <li
          v-for="days in READING_INTERVAL_DAYS"
          :key="days"
          :aria-current="days === selectedPlan.intervalDays ? 'step' : undefined"
        >
          {{ duration(days, 'day') }}
        </li>
      </ol>
      <p v-if="scheduleMode === 'fixed'" class="form-note">
        {{ t('每次确认后依次使用 1、3、7、14、30 天，之后保持 30 天。') }}
      </p>
      <p v-else class="form-note">
        {{ t('根据这次理解和距上次阅读的天数调整，间隔为 1–365 天。卡片仍按各自的复习计划安排。') }}
      </p>
      <p class="form-note">{{ t('按本机日期安排，到这一天会自动加入待阅读列表。') }}</p>
      <div class="form-actions">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy || arranging"
          @click="emit('update:schedulingRead', false)"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy || arranging || !canMove">
          {{ t('保存阅读安排') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
  <AppModal
    v-if="resettingInterval && source"
    :title="t('重置间隔')"
    :busy="busy || arranging"
    :error="actionError"
    @close="emit('update:resettingInterval', false)"
  >
    <form class="source-defer-form" @submit.prevent="emit('resetInterval')">
      <p>{{ t('下次从 1 天开始，已安排的阅读日期保持不变。') }}</p>
      <div class="form-actions">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy || arranging"
          @click="emit('update:resettingInterval', false)"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy || arranging">
          {{ t('重置间隔') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
  <AppModal
    v-if="deferring && source"
    :title="t('稍后阅读')"
    :busy="busy || arranging"
    :error="actionError"
    @close="emit('update:deferring', false)"
  >
    <form class="source-defer-form" @submit.prevent="emit('saveDefer', deferDate)">
      <fieldset class="source-defer-options" :disabled="busy || arranging">
        <legend>{{ t('快捷安排') }}</legend>
        <div>
          <UiButton
            v-for="option in deferOptions"
            :key="option.label"
            variant="secondary"
            type="button"
            class="source-defer-option"
            :aria-pressed="deferDate === option.date"
            @click="emit('update:deferDate', option.date)"
          >
            <span>{{ t(option.label) }}</span>
            <time :datetime="option.date">{{ formatReadingDate(option.date, locale) }}</time>
          </UiButton>
        </div>
      </fieldset>
      <label for="source-reading-date">{{ t('下次阅读日期') }}</label>
      <UiInput
        id="source-reading-date"
        :model-value="deferDate"
        type="date"
        required
        :min="minDeferDate"
        max="9999-12-31"
        :disabled="busy || arranging"
        @update:model-value="emit('update:deferDate', String($event ?? ''))"
      />
      <p class="form-note">{{ t('按本机日期安排，到这一天会自动加入待阅读列表。') }}</p>
      <div class="form-actions">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy || arranging"
          @click="emit('update:deferring', false)"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy || arranging">
          {{ t('保存阅读安排') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
</template>

<style scoped>
.reading-feedback {
  display: grid;
  gap: 0.75rem;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 1rem;
  margin: 1rem 0;
}
.reading-feedback label {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-height: var(--ui-control-height);
  font-size: var(--font-size-body);
}
#reading-schedule-mode {
  margin: 0.5rem 0 1rem;
}
.source-interval-summary {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
}
.source-interval-date {
  font-size: var(--font-size-meta);
}
.source-interval-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0;
  margin: 0;
  list-style: none;
}
.source-interval-steps li {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 0.45rem 0.6rem;
  font-size: var(--font-size-meta);
}
.source-interval-steps li[aria-current='step'] {
  border-color: var(--green);
  background: var(--sage);
}
.source-defer-form {
  display: grid;
  gap: 1rem;
}
.source-defer-options {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.source-defer-options legend {
  padding: 0;
  margin-bottom: 0.75rem;
}
.source-defer-options > div {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
}
.source-defer-option.ui-button {
  display: grid;
  gap: 0.4rem;
  padding: 0.85rem 0.5rem;
  font-size: var(--font-size-body);
}
.source-defer-option time {
  color: var(--muted);
  font-size: var(--font-size-meta);
}
@media (max-width: 480px) {
  .source-defer-options > div {
    grid-template-columns: minmax(0, 1fr);
  }
  .source-defer-option.ui-button {
    display: flex;
    justify-content: space-between;
    padding: 0.85rem 0.75rem;
  }
}
</style>
