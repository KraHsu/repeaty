<script setup lang="ts">
import '../styles/content-pages.css'
import UInput from '@nuxt/ui/components/Input.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import UPagination from '@nuxt/ui/components/Pagination.vue'
import { UiButton } from './ui'
import AppPage from './AppPage.vue'
import AttemptBody from './AttemptBody.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ChevronLeft, ChevronRight, X } from '@lucide/vue'
import { t, locale } from '../i18n'
import { desktopEdition } from '../edition'
import type { Library } from '../core/model'
import type { Attempt, AttemptRecord } from '../core/practice-data'
import { usePlugins } from '../plugins'
import PracticeHistory from './PracticeHistory.vue'

const { questionPlugin } = usePlugins()

const props = defineProps<{
  library: Library
  getAttempt?: (id: string, signal?: AbortSignal) => Promise<Attempt>
}>()
const emit = defineEmits<{ reveal: [practiceId: string] }>()
const cardId = defineModel<string>('cardId', { default: '' })
const query = ref('')
const deckId = ref('')
const cardFilter = computed<string | null>({
  get: () => cardId.value || null,
  set: (value) => {
    cardId.value = value ?? ''
  },
})
const deckFilter = computed<string | null>({
  get: () => deckId.value || null,
  set: (value) => {
    deckId.value = value ?? ''
  },
})
const outcome = ref('all')
const page = ref(1)
const pageSize = 20
const wideScreen = useMediaQuery('(min-width: 76rem)')
const narrowViewport = useMediaQuery('(max-width: 720px)')
const wideViewport = useMediaQuery('(min-width: 721px)')
const isMobile = computed(
  () => !desktopEdition && narrowViewport.value && !wideViewport.value && !wideScreen.value,
)
const selectedPracticeId = shallowRef('')
const selectedAttemptIndex = shallowRef(0)
const revealedPracticeIds = ref(new Set<string>())

const notes = computed(() => new Map(props.library.notes.map((note) => [note.id, note])))
const cards = computed(() => new Map(props.library.cards.map((card) => [card.id, card])))
const decks = computed(() => new Map(props.library.decks.map((deck) => [deck.id, deck])))
const attempts = computed(() => {
  const grouped = new Map<string, AttemptRecord[]>()
  for (const attempt of props.library.attempts) {
    const group = grouped.get(attempt.practiceId) ?? []
    group.push(attempt)
    grouped.set(attempt.practiceId, group)
  }
  return grouped
})
const activePracticeCards = computed(
  () =>
    new Set(
      props.library.practices.filter((entry) => !entry.completedAt).map((entry) => entry.cardId),
    ),
)
const questions = computed(() => {
  const unique = new Map<string, string>()
  for (const practice of props.library.practices) {
    const card = cards.value.get(practice.cardId)
    unique.set(
      practice.cardId,
      notes.value.get(card?.noteId ?? '')?.front ?? practice.question.front,
    )
  }
  return [...unique].sort((a, b) => a[1].localeCompare(b[1]))
})
const summaryStats = computed(() => {
  let accepted = 0
  let decided = 0
  let unconfirmed = 0
  for (const practice of props.library.practices) {
    const records = attempts.value.get(practice.id) ?? []
    if (records.some((entry) => ['unknown', 'submitting', 'pending'].includes(entry.status))) {
      unconfirmed++
    }
    const lastOutcome = records.at(-1)?.result?.outcome
    if (lastOutcome === 'accepted') {
      accepted++
      decided++
    } else if (lastOutcome === 'rejected') {
      decided++
    }
  }
  return {
    total: props.library.practices.length,
    passRate: decided ? `${Math.round((accepted / decided) * 100)}%` : '—',
    unconfirmed,
  }
})
const filtered = computed(() => {
  const search = query.value.trim().toLocaleLowerCase()
  return props.library.practices
    .filter((practice) => {
      const card = cards.value.get(practice.cardId)
      if (cardId.value && practice.cardId !== cardId.value) return false
      const current = notes.value.get(card?.noteId ?? '')
      if (deckId.value && current?.deckId !== deckId.value) return false
      if (
        search &&
        !`${practice.question.front}\n${current?.front ?? ''}`.toLocaleLowerCase().includes(search)
      )
        return false
      const records = attempts.value.get(practice.id) ?? []
      if (outcome.value === 'unconfirmed')
        return records.some((entry) => ['unknown', 'submitting', 'pending'].includes(entry.status))
      return outcome.value === 'all' || records.at(-1)?.result?.outcome === outcome.value
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
})
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize).map((practice) => ({
    practice,
    attempts: attempts.value.get(practice.id) ?? [],
    renderer:
      questionPlugin({ type: 'plugin', plugin: practice.question.plugin }).history ??
      PracticeHistory,
  })),
)
const inspectedEntry = computed(() => {
  if (!selectedPracticeId.value || !visible.value.length) return null
  return visible.value.find((entry) => entry.practice.id === selectedPracticeId.value) ?? null
})
const mobileDetailActive = computed(() => isMobile.value && Boolean(inspectedEntry.value))
const inspectedAttempt = computed(() => {
  const entry = inspectedEntry.value
  if (!entry || !entry.attempts.length) return null
  return (
    entry.attempts[selectedAttemptIndex.value] ?? entry.attempts[entry.attempts.length - 1] ?? null
  )
})
const inspectedDeckName = computed(() => {
  const entry = inspectedEntry.value
  if (!entry) return ''
  const card = cards.value.get(entry.practice.cardId)
  const note = notes.value.get(card?.noteId ?? '')
  return decks.value.get(note?.deckId ?? '')?.name ?? ''
})
const inspectedRequiresReveal = computed(() => {
  const entry = inspectedEntry.value
  if (!entry) return false
  return (
    activePracticeCards.value.has(entry.practice.cardId) &&
    !revealedPracticeIds.value.has(entry.practice.id)
  )
})
const gradeNames = { 1: '重来', 2: '困难', 3: '良好', 4: '简单' } as const
const statusNames = {
  submitting: '正在提交',
  pending: '等待判题',
  completed: '判题结束',
  unknown: '提交状态未知',
  failed: '提交失败',
} as const
function handleRecordClick(id: string, event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null
  if (isMobile.value) {
    if (target?.closest('a')) return
    selectPractice(id)
    return
  }
  if (target?.closest('.attempt-history-trigger, .attempt-body, a, button, summary')) return
  selectPractice(id)
}
function selectPractice(id: string) {
  if (selectedPracticeId.value === id) return
  selectedPracticeId.value = id
  const entry = visible.value.find((item) => item.practice.id === id)
  selectedAttemptIndex.value = Math.max(0, (entry?.attempts.length ?? 1) - 1)
}
function closeInspector() {
  selectedPracticeId.value = ''
  selectedAttemptIndex.value = 0
}
function revealInspected(id: string) {
  const next = new Set(revealedPracticeIds.value)
  next.add(id)
  revealedPracticeIds.value = next
}
function formatTimestamp(value: string) {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(value),
  )
}
watch(visible, (entries) => {
  if (!selectedPracticeId.value) return
  const current = entries.find((entry) => entry.practice.id === selectedPracticeId.value)
  if (!current) {
    selectedPracticeId.value = ''
    selectedAttemptIndex.value = 0
  } else if (selectedAttemptIndex.value >= current.attempts.length) {
    selectedAttemptIndex.value = Math.max(0, current.attempts.length - 1)
  }
})
watch([cardId, query, deckId, outcome], () => {
  page.value = 1
})
watch(pages, (total) => {
  page.value = Math.min(page.value, total)
})
watch(questions, (entries) => {
  if (cardId.value && !entries.some(([id]) => id === cardId.value)) cardId.value = ''
})
</script>
<template>
  <AppPage
    class="practice-history-page"
    :class="{ 'history-mobile-detail-active': mobileDetailActive }"
    :title="mobileDetailActive ? undefined : t('练习历史')"
    :description="t('按题目查看历次代码、判题结果和复习评分。')"
  >
    <header v-if="mobileDetailActive && inspectedEntry" class="history-mobile-detail-header">
      <UiButton
        variant="ghost"
        type="button"
        class="history-mobile-back"
        :aria-label="t('返回')"
        @click="closeInspector"
      >
        <ChevronLeft :size="20" aria-hidden="true" />
        <span>{{ t('练习历史') }}</span>
      </UiButton>
      <span class="history-mobile-detail-title">{{ inspectedEntry.practice.question.front }}</span>
    </header>

    <dl
      v-if="library.practices.length && !mobileDetailActive"
      class="history-kpi-strip"
      :aria-label="t('练习历史')"
    >
      <div class="history-kpi-card">
        <dt>{{ t('总练习') }}</dt>
        <dd>{{ summaryStats.total }}</dd>
      </div>
      <div class="history-kpi-card">
        <dt>{{ t('通过率') }}</dt>
        <dd class="history-kpi-pass">{{ summaryStats.passRate }}</dd>
      </div>
      <div class="history-kpi-card">
        <dt>{{ t('尚未确认') }}</dt>
        <dd :class="{ 'history-kpi-warn': summaryStats.unconfirmed > 0 }">
          {{ summaryStats.unconfirmed }}
        </dd>
      </div>
    </dl>

    <section v-if="!mobileDetailActive" class="history-command-bar">
      <div class="history-filters">
        <div class="history-search">
          <UInput
            v-model="query"
            icon="i-lucide-search"
            :aria-label="t('搜索练习历史')"
            :placeholder="t('搜索题目')"
            maxlength="1000"
          />
        </div>
        <div>
          <USelect
            v-model="cardFilter"
            :aria-label="t('筛选题目')"
            :placeholder="t('全部题目')"
            :items="[
              { value: null, label: t('全部题目') },
              ...questions.map(([value, label]) => ({ value, label })),
            ]"
          />
        </div>
        <div>
          <USelect
            v-model="deckFilter"
            :aria-label="t('筛选卡组')"
            :placeholder="t('全部卡组')"
            :items="[
              { value: null, label: t('全部卡组') },
              ...library.decks.map((deck) => ({ value: deck.id, label: deck.name })),
            ]"
          />
        </div>
        <div>
          <USelect
            v-model="outcome"
            :aria-label="t('判题结果')"
            :placeholder="t('全部结果')"
            :items="[
              { value: 'all', label: t('全部结果') },
              { value: 'accepted', label: t('通过') },
              { value: 'rejected', label: t('未通过') },
              { value: 'unconfirmed', label: t('尚未确认') },
            ]"
          />
        </div>
      </div>
      <div class="history-meta-rail">
        <p class="history-count" role="status">
          {{ t('{count} 次练习', { count: filtered.length }) }}
        </p>
        <p
          v-if="library.practices.some((entry) => !entry.completedAt)"
          class="history-spoiler-note"
        >
          {{ t('有未完成的同题练习时，查看往次代码会计为查看答案。') }}
        </p>
      </div>
    </section>

    <div v-if="!filtered.length" class="history-empty">
      <p>
        {{
          t(
            library.practices.length
              ? '没有符合筛选条件的练习。'
              : '还没有练习记录。提交题目后可在这里查看。',
          )
        }}
      </p>
    </div>

    <div v-else class="history-workspace" :class="{ 'has-inspector': wideScreen }">
      <div v-show="!mobileDetailActive" class="history-list-column">
        <div class="history-records">
          <div
            v-for="entry in visible"
            :key="entry.practice.id"
            class="history-record-shell"
            :class="{
              'is-selected': wideScreen && inspectedEntry?.practice.id === entry.practice.id,
              'is-mobile-drillable': isMobile,
            }"
            @click="handleRecordClick(entry.practice.id, $event)"
          >
            <component
              :is="entry.renderer"
              :practices="[entry.practice]"
              :attempts="entry.attempts"
              :get-attempt="getAttempt"
              standalone
              @reveal="emit('reveal', $event)"
            />
            <span v-if="isMobile" class="history-mobile-row-chev" aria-hidden="true">
              <ChevronRight :size="17" />
            </span>
          </div>
        </div>
        <nav v-if="pages > 1" class="pagination" :aria-label="t('练习历史分页')">
          <UPagination
            v-model:page="page"
            :total="filtered.length"
            :items-per-page="pageSize"
            :show-controls="false"
          >
            <template #prev
              ><UiButton :aria-label="t('上一页')">{{ t('上一页') }}</UiButton></template
            >
            <template #next
              ><UiButton :aria-label="t('下一页')">{{ t('下一页') }}</UiButton></template
            >
          </UPagination>
          <span role="status">{{ t('第 {page} / {pages} 页', { page, pages }) }}</span>
        </nav>
      </div>

      <aside
        v-if="wideScreen || mobileDetailActive"
        class="history-inspector"
        :class="{ 'is-mobile-detail': mobileDetailActive }"
        :aria-label="t('练习检查器')"
      >
        <template v-if="inspectedEntry">
          <header class="history-inspector-header">
            <div class="history-inspector-top">
              <div class="history-inspector-eyebrow">
                <span v-if="inspectedDeckName">{{ inspectedDeckName }} · </span>
                <span class="history-inspector-mono">{{
                  formatTimestamp(inspectedEntry.practice.startedAt)
                }}</span>
              </div>
              <UiButton
                v-if="!mobileDetailActive"
                variant="ghost"
                icon
                :aria-label="t('关闭')"
                @click="closeInspector"
              >
                <X class="size-4" aria-hidden="true" />
              </UiButton>
            </div>
            <h2 class="history-inspector-title">{{ inspectedEntry.practice.question.front }}</h2>
            <div class="history-inspector-badges">
              <span class="history-inspector-badge">
                <template v-if="inspectedEntry.practice.ratingUndoneAt">{{
                  t('评分已撤销')
                }}</template>
                <template v-else-if="inspectedEntry.practice.rating">{{
                  t('复习评分：{grade}', { grade: t(gradeNames[inspectedEntry.practice.rating]) })
                }}</template>
                <template v-else-if="inspectedEntry.practice.completion === 'practice'">{{
                  t('仅练习')
                }}</template>
                <template v-else>{{ t('尚未评分') }}</template>
              </span>
              <span class="history-inspector-badge history-inspector-mono">
                {{ t('提交记录') }} {{ inspectedEntry.attempts.length }}
              </span>
            </div>
          </header>

          <div v-if="inspectedEntry.attempts.length" class="history-inspector-body">
            <div class="history-attempt-tabs" role="tablist" :aria-label="t('提交记录')">
              <button
                v-for="(attempt, index) in inspectedEntry.attempts"
                :key="attempt.id"
                type="button"
                role="tab"
                class="history-attempt-tab"
                :class="{ 'is-active': attempt.id === inspectedAttempt?.id }"
                :aria-selected="attempt.id === inspectedAttempt?.id"
                @click="selectedAttemptIndex = index"
              >
                {{ t('第 {count} 次提交', { count: index + 1 }) }}
              </button>
            </div>

            <div v-if="inspectedRequiresReveal" class="history-spoiler-gate">
              <p>{{ t('有未完成的同题练习时，查看往次代码会计为查看答案。') }}</p>
              <UiButton
                variant="secondary"
                type="button"
                @click="revealInspected(inspectedEntry.practice.id)"
              >
                {{ t('仍要查看代码') }}
              </UiButton>
            </div>

            <div v-else-if="inspectedAttempt" class="history-inspector-attempt">
              <div class="history-inspector-attempt-meta">
                <strong>{{
                  t(inspectedAttempt.result?.status ?? statusNames[inspectedAttempt.status])
                }}</strong>
                <span class="history-inspector-mono">{{ inspectedAttempt.language }}</span>
                <span class="history-inspector-mono">{{
                  formatTimestamp(inspectedAttempt.submittedAt)
                }}</span>
              </div>
              <AttemptBody
                :attempt="inspectedAttempt"
                :get-attempt="getAttempt"
                @loaded="emit('reveal', inspectedEntry.practice.id)"
              />
            </div>
          </div>

          <p v-else class="form-note">{{ t('暂无提交记录。') }}</p>
        </template>
        <div v-else class="history-inspector-empty">
          <strong>{{ t('练习检查器') }}</strong>
          <p>{{ t('选择左侧练习查看提交代码与判题详情。') }}</p>
        </div>
      </aside>
    </div>
  </AppPage>
</template>
<style scoped>
.history-kpi-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(5.5rem, 1fr));
  gap: 0.625rem;
  margin: 0.5rem 0 0;
  max-width: 30rem;
}
.history-kpi-card {
  display: grid;
  gap: 0.15rem;
  min-width: 0;
  padding: 0.625rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
}
.history-kpi-card dt {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.history-kpi-card dd {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--font-size-headline);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
  color: var(--ui-text);
}
.history-kpi-card dd.history-kpi-pass {
  color: var(--ui-success);
}
.history-kpi-card dd.history-kpi-warn {
  color: var(--ui-warning);
}
.history-command-bar {
  display: grid;
  gap: 0.625rem;
  margin-top: 0.75rem;
  padding: 0.625rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.history-filters {
  display: grid;
  grid-template-columns: minmax(12rem, 2fr) repeat(3, minmax(0, 1fr));
  align-items: end;
  gap: 0.625rem;
}
.history-filters > * {
  min-width: 0;
}
.history-filters :deep([data-slot='root']) {
  width: 100%;
}
.history-meta-rail {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--ui-border-muted);
}
.history-count {
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}
.history-spoiler-note {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.history-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
  margin-top: 0.875rem;
}
.history-workspace.has-inspector {
  grid-template-columns: minmax(0, 1fr) minmax(22rem, 26rem);
}
.history-list-column {
  min-width: 0;
  display: grid;
  gap: 0.75rem;
}
.history-records {
  display: grid;
  gap: 0.625rem;
}
.history-record-shell {
  border-radius: var(--radius-md);
  transition: background-color var(--motion-base) ease-out;
}
.history-record-shell.is-selected :deep(.practice-history-list) {
  border-color: var(--app-focus-border);
  background: color-mix(in srgb, var(--ui-bg) 92%, var(--ui-text) 8%);
}
.history-inspector {
  position: sticky;
  top: 1rem;
  display: grid;
  gap: 0.875rem;
  min-width: 0;
  padding: 1rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
  box-shadow: var(--shadow-card);
}
.history-inspector-header {
  display: grid;
  gap: 0.35rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--ui-border-muted);
}
.history-inspector-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.history-inspector-eyebrow {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.history-inspector-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--font-size-headline);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.history-inspector-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin-top: 0.25rem;
}
.history-inspector-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  background: var(--app-panel-mid);
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
}
.history-inspector-mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.history-inspector-body {
  display: grid;
  gap: 0.75rem;
  min-width: 0;
}
.history-attempt-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.125rem;
  padding: 0.1875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-code-bg);
  justify-self: start;
}
.history-attempt-tab {
  height: 1.625rem;
  padding: 0 0.625rem;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  transition:
    background-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.history-attempt-tab:hover:not(.is-active) {
  background: var(--app-fill-hover);
  color: var(--ui-text);
}
.history-attempt-tab.is-active {
  background: var(--app-nav-active);
  color: var(--app-nav-ink);
}
.history-inspector-attempt {
  display: grid;
  gap: 0.625rem;
  min-width: 0;
}
.history-inspector-attempt-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.history-inspector-attempt-meta strong {
  color: var(--ui-text);
}
.history-spoiler-gate {
  display: grid;
  justify-items: start;
  gap: 0.625rem;
  padding: 0.875rem 1rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
.history-spoiler-gate p {
  margin: 0;
}
.history-empty {
  padding: 2rem 0;
  margin: 0;
  color: var(--ui-text-muted);
  line-height: var(--line-height-ui);
}
.history-inspector-empty {
  display: grid;
  gap: 0.375rem;
  padding: 1.5rem 0.25rem;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  line-height: var(--line-height-ui);
}
.history-inspector-empty strong {
  font-family: var(--font-heading);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
}
.history-inspector-empty p {
  margin: 0;
}
.history-mobile-detail-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 44px;
  padding-bottom: 0.625rem;
  margin-bottom: 0.75rem;
  border-bottom: 1px solid var(--ui-border-muted);
}
.history-mobile-back {
  min-height: 44px;
  padding-inline: 0.375rem 0.625rem;
  gap: 0.125rem;
  color: var(--ui-primary);
  font-weight: var(--font-weight-medium);
  flex-shrink: 0;
}
.history-mobile-detail-title {
  flex: 1;
  min-width: 0;
  font-family: var(--font-heading);
  font-size: var(--font-size-headline);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.history-record-shell.is-mobile-drillable {
  position: relative;
  cursor: pointer;
}
.history-record-shell.is-mobile-drillable :deep(.practice-history-list) {
  padding-right: 1.75rem;
}
.history-mobile-row-chev {
  position: absolute;
  top: 50%;
  right: 0.625rem;
  transform: translateY(-50%);
  color: var(--ui-text-muted);
  pointer-events: none;
  display: grid;
  place-items: center;
}
.history-inspector.is-mobile-detail {
  position: static;
  max-height: none;
  overflow: visible;
  border-radius: var(--radius-lg);
}
.history-inspector.is-mobile-detail .history-attempt-tab {
  min-height: 44px;
  height: auto;
  padding: 0 0.75rem;
}
@media (max-width: 1000px) {
  .history-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 520px) {
  .history-filters {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
