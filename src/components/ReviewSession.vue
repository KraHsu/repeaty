<script setup lang="ts">
import { studySettings } from '../core/study-settings'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UProgress from '@nuxt/ui/components/Progress.vue'
import { UiButton } from './ui'
import { t, msg } from '../i18n'
import { useNotifications } from '../notifications'

import { defineAsyncComponent, computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { ArrowLeft, Check, RotateCcw, Ellipsis, Pencil, Undo2, X } from '@lucide/vue'
import '../styles/review-deck.css'
import { shortcutBlocked } from '../shortcuts'
import { useOptionalInputCommands } from '../input/controller'
import { inputDefaults } from '../input/defaults'
import { arrangeMenu, defaultMenus, useMenuPreferences } from '../input/menus'
import type { Operation } from '../core/operations'
import {
  available,
  blockedByLimit,
  canResetCard,
  dueCards,
  intervalLabel,
  previewReview,
} from '../core/scheduler'
import {
  createCardViewReader,
  type CardView,
  type Grade,
  type Library,
  type StudySession,
} from '../core/model'
import { studyCards } from '../core/search'
import { usePlugins } from '../plugins'
import { usePluginManager } from '../plugins/manager'
const { questionPlugin, canReviewCard, enabledReviewPanels } = usePlugins()
const { holdPluginRuntime } = usePluginManager()
const releasePluginRuntime = holdPluginRuntime()
onUnmounted(releasePluginRuntime)
import type { QuestionState } from '../plugins/types'
import type { Assessment } from '../plugins/data'
import type { Practice, Attempt } from '../core/practice-data'
const { notify } = useNotifications()
const inputCommands = useOptionalInputCommands()
const menuPreferences = useMenuPreferences()

const SourceContext = defineAsyncComponent(() => import('./SourceContext.vue'))
const props = defineProps<{
  library: Library
  deckId?: string
  study?: StudySession
  mixedCardId?: string
  busy: boolean
  editing?: boolean
  lastOperationId?: string
  submit: (
    id: string,
    grade: Grade,
    assessment?: Assessment,
    practiceId?: string,
  ) => Promise<boolean>
  workspaceScope: string
  saveAttempt: (practice: Practice, attempt: Attempt, scope: string) => Promise<void>
  finishPractice: (id: string, cardId: string, assessment?: Assessment) => Promise<boolean>
  recordPlainPractice: (id: string, cardId: string, scope: string) => Promise<boolean>
  undoPlainPractice: (id: string, scope: string) => Promise<boolean>
  undo: () => Promise<boolean>
  change: (ids: string[], action: 'suspend' | 'bury') => Promise<boolean>
  getMedia: (id: string) => Promise<Blob | undefined>
  getSource: (id: string, signal?: AbortSignal, mediaId?: string) => Promise<string>
  getAttempt: (id: string, signal?: AbortSignal) => Promise<Attempt>
  /** Completion button label; follows the page the session returns to. */
  returnLabel?: string
}>()
const emit = defineEmits<{
  close: []
  step: [graded: boolean]
  activity: [busy: boolean]
  edit: [card: CardView]
  add: [card: CardView]
  delete: [card: CardView]
  reset: [card: CardView]
}>()
const grading = ref(false)
const clock = ref(new Date())
const revealed = ref(false)
const sourceOpen = ref(false)
const currentSource = computed(() =>
  props.library.sources.find((source) => source.id === current.value?.excerpt?.sourceId),
)
const currentOrigin = computed(() =>
  props.library.sources.find((source) => source.id === currentSource.value?.origin?.sourceId),
)
const completed = ref(0)
const revision = ref(0)
const menuOpen = ref(false)
const currentId = ref<string>()
const automatic = computed(() => questionState.assessment?.mode === 'automatic')
const suggestedName = computed(
  () => grades.find((grade) => grade.value === questionState.suggestedGrade)?.label ?? '',
)
const practice = computed(() => Boolean(props.study && !props.study.reschedule))
const practiceEventIds = new Map<string, string>()
const studied = ref<
  { id: string; grade: Grade; reviewId?: string; operationId?: string; practiceEventId?: string }[]
>([])
const undoneRatings = new Map<string, (typeof studied.value)[number]>()
const replayedOutsideSession = ref<{ reviewId: string; cardId: string }[]>([])
const readViews = createCardViewReader()
const views = computed(() => readViews(props.library))
const queue = computed(() =>
  props.study
    ? studyCards(
        props.library,
        props.study.ids,
        [
          ...studied.value.map((entry) => entry.id),
          ...replayedOutsideSession.value.map((entry) => entry.cardId),
        ],
        clock.value,
      ).filter(canReviewCard)
    : dueCards(props.library, clock.value, props.deckId, canReviewCard, views.value).filter(
        (card) => !props.mixedCardId || card.id === props.mixedCardId,
      ),
)
const startedWith = queue.value.length
const current = computed(() =>
  views.value.find(
    (card) =>
      card.id === currentId.value &&
      available(card, clock.value, studySettings(props.library)) &&
      canReviewCard(card),
  ),
)
const plugin = computed(() => current.value && questionPlugin(current.value))
const cardHistory = computed(() => {
  const practices = props.library.practices.filter((entry) => entry.cardId === current.value?.id)
  const ids = new Set(practices.map((entry) => entry.id))
  return {
    practices,
    attempts: props.library.attempts.filter((entry) => ids.has(entry.practiceId)),
  }
})
const questionState = reactive<QuestionState>({ allowedGrades: [], busy: false })
const actionsLocked = computed(
  () => props.busy || props.editing || questionState.busy || grading.value,
)
const canResetCurrent = computed(() =>
  Boolean(current.value && canResetCard(current.value, clock.value, studySettings(props.library))),
)
function bindingLabel(id: string, fallback: string) {
  return inputCommands ? inputCommands.bindings(id).join(' / ') : fallback
}
const menuItems = computed<DropdownMenuItem[]>(() => {
  const bindings = (id: string, fallback: string[]) =>
    inputCommands ? inputCommands.bindings(id) : fallback
  const items: (DropdownMenuItem & { id: string; essential?: boolean })[] = [
    {
      id: 'app.add',
      label: t('添加'),
      icon: 'i-lucide-plus',
      kbds: bindings('app.add', ['A']),
      disabled: actionsLocked.value,
      onSelect: addCurrent,
    },
    {
      id: 'review.edit',
      essential: true,
      label: t('编辑'),
      icon: 'i-lucide-pencil',
      kbds: bindings('review.edit', ['E']),
      disabled: actionsLocked.value,
      onSelect: editCurrent,
    },
    {
      id: 'review.delete',
      label: t('删除'),
      icon: 'i-lucide-trash-2',
      kbds: bindings('review.delete', ['Ctrl', 'Del']),
      color: 'error',
      disabled: actionsLocked.value,
      onSelect: deleteCurrent,
    },
    ...(!practice.value
      ? [
          {
            id: 'review.bury',
            label: t('今天暂缓'),
            kbds: bindings('review.bury', ['B']),
            disabled: actionsLocked.value,
            onSelect: () => {
              void changeCurrent('bury')
            },
          },
          {
            id: 'review.suspend',
            label: t('暂停此卡'),
            kbds: bindings('review.suspend', ['S']),
            disabled: actionsLocked.value,
            onSelect: () => {
              void changeCurrent('suspend')
            },
          },
          {
            id: 'review.reset',
            label: t('恢复为新卡'),
            icon: 'i-lucide-rotate-ccw',
            kbds: bindings('review.reset', []),
            disabled: actionsLocked.value || !canResetCurrent.value,
            onSelect: resetCurrent,
          },
        ]
      : []),
  ]
  return arrangeMenu(
    items,
    (menuPreferences?.value.value ?? defaultMenus()).surfaces['review-menu'],
  )
})
watch(
  () => props.busy || props.editing || questionState.busy || grading.value,
  (value) => emit('activity', value),
  { immediate: true, flush: 'sync' },
)
watch(
  currentId,
  () => {
    sourceOpen.value = false
    questionState.allowedGrades = []
    questionState.suggestedGrade = undefined
    questionState.assessment = undefined
    questionState.practiceId = undefined
    questionState.complete = undefined
    questionState.busy = false
  },
  { flush: 'sync' },
)
const limited = computed(() =>
  props.study
    ? 0
    : blockedByLimit(props.library, clock.value, props.deckId, canReviewCard, views.value),
)
const canUndo = computed(() =>
  practice.value
    ? studied.value.length > 0
    : Boolean(props.library.reviews.at(-1)?.previous) &&
      (!props.study ||
        (studied.value.length > 0 &&
          studied.value.at(-1)?.reviewId === props.library.reviews.at(-1)?.id)),
)
const canUndoPractice = computed(
  () =>
    practice.value &&
    studied.value.length > 0 &&
    studied.value.at(-1)?.operationId === props.lastOperationId,
)
const deck = computed(() => props.library.decks.find((entry) => entry.id === current.value?.deckId))
const preview = computed(() =>
  current.value && !practice.value
    ? previewReview(current.value, clock.value, deck.value, props.library)
    : undefined,
)
const nextCard = computed(
  () =>
    views.value
      .filter(
        (card) =>
          canReviewCard(card) &&
          available(card, clock.value, studySettings(props.library)) &&
          (!props.deckId || card.deckId === props.deckId) &&
          new Date(card.schedule.due) > clock.value,
      )
      .sort((a, b) => a.schedule.due.localeCompare(b.schedule.due))[0],
)
const headerDeck = computed(
  () =>
    deck.value ??
    (props.deckId ? props.library.decks.find((entry) => entry.id === props.deckId) : undefined),
)
const grades = [
  { value: 1, label: '重来', hint: '未能答对', class: 'again' },
  { value: 2, label: '困难', hint: '答对，但有困难', class: 'hard' },
  { value: 3, label: '良好', hint: '正确回答', class: 'good' },
  { value: 4, label: '简单', hint: '轻松答对', class: 'easy' },
] as const

function gradeAriaLabel(item: (typeof grades)[number]) {
  const name = t(item.label)
  const interval = practice.value
    ? t('不改进度')
    : preview.value
      ? intervalLabel(preview.value[item.value].card.due, clock.value)
      : ''
  const shortcut = bindingLabel(`review.${item.class}`, String(item.value))
  return [name, interval, shortcut].filter(Boolean).join(' · ')
}

function selectNext() {
  clock.value = new Date()
  currentId.value = queue.value[0]?.id
  revealed.value = false
}
function restart(id: string, noteId: string) {
  clock.value = new Date()
  const target =
    views.value.find((card) => card.id === id) ?? views.value.find((card) => card.noteId === noteId)
  if (
    !target ||
    !available(target, clock.value, studySettings(props.library)) ||
    !canReviewCard(target)
  ) {
    if (props.mixedCardId) emit('step', false)
    return selectNext()
  }
  if (
    !props.study &&
    !dueCards(props.library, clock.value, props.deckId, canReviewCard, views.value).some(
      (card) => card.id === target.id,
    )
  ) {
    if (props.mixedCardId) emit('step', false)
    return selectNext()
  }
  currentId.value = target.id
  revealed.value = false
  sourceOpen.value = false
  questionState.allowedGrades = []
  questionState.suggestedGrade = undefined
  questionState.assessment = undefined
  questionState.practiceId = undefined
  questionState.complete = undefined
  questionState.busy = false
  revision.value++
}
function reconcileUndo(operation: Operation) {
  if (operation.reviewId) rememberRatingUndo(operation.reviewId)
  if (current.value && operation.noteIds.includes(current.value.noteId))
    return restart(current.value.id, current.value.noteId)
  const restored = views.value.find((card) => card.id === operation.cardId)
  if (restored) restart(restored.id, restored.noteId)
  else if (!current.value) selectNext()
}
function rememberRatingUndo(reviewId: string) {
  replayedOutsideSession.value = replayedOutsideSession.value.filter(
    (entry) => entry.reviewId !== reviewId,
  )
  const entry = studied.value.find((entry) => entry.reviewId === reviewId)
  if (!entry) return
  studied.value = studied.value.filter((item) => item !== entry)
  undoneRatings.set(reviewId, entry)
  if (undoneRatings.size > 20) undoneRatings.delete(undoneRatings.keys().next().value!)
  completed.value = Math.max(0, completed.value - 1)
}
function reconcileRedo(operation: Operation) {
  if (operation.kind !== 'review') return reconcileUndo(operation)
  const review = props.library.reviews.find((review) => review.id === operation.reviewId)
  if (!review) return
  const entry = undoneRatings.get(review.id)
  // Only ratings made in this mounted session contribute to its counter.
  // Replaying persisted history from another session must not invent progress.
  if (entry) {
    undoneRatings.delete(review.id)
    if (!studied.value.some((item) => item.reviewId === review.id)) {
      studied.value.push(entry)
      completed.value++
    }
  } else if (
    props.study &&
    !practice.value &&
    props.study.ids.includes(review.cardId) &&
    !studied.value.some((item) => item.reviewId === review.id) &&
    !replayedOutsideSession.value.some((item) => item.reviewId === review.id)
  ) {
    replayedOutsideSession.value.push({ reviewId: review.id, cardId: review.cardId })
  }
  if (entry || current.value?.id === review.cardId || !current.value) selectNext()
}
defineExpose({
  restart,
  undoLast,
  canUndo,
  reconcileUndo,
  reconcileRedo,
  addCurrent,
  current,
  canUndoPractice,
  locked: computed(() => props.busy || props.editing || questionState.busy || grading.value),
})
function addCurrent() {
  if (!current.value || props.busy || props.editing || questionState.busy || grading.value) return
  menuOpen.value = false
  emit('add', current.value)
}
function deleteCurrent() {
  if (!current.value || props.busy || props.editing || questionState.busy || grading.value) return
  menuOpen.value = false
  emit('delete', current.value)
}
function editCurrent() {
  if (!current.value || props.busy || props.editing || questionState.busy || grading.value) return
  menuOpen.value = false
  emit('edit', current.value)
}
function resetCurrent() {
  if (
    !current.value ||
    !canResetCurrent.value ||
    practice.value ||
    props.busy ||
    props.editing ||
    questionState.busy ||
    grading.value
  )
    return
  menuOpen.value = false
  emit('reset', current.value)
}
watch(queue, (cards) => {
  if (!current.value && cards.length) {
    currentId.value = cards[0]?.id
    revealed.value = false
  }
})
async function grade(value: Grade) {
  if (
    !current.value ||
    !revealed.value ||
    props.busy ||
    props.editing ||
    grading.value ||
    questionState.busy ||
    !questionState.allowedGrades.includes(value)
  )
    return
  const id = current.value.id
  let practiceEventId: string | undefined
  if (practice.value && !questionState.practiceId) {
    practiceEventId = practiceEventIds.get(id) ?? crypto.randomUUID()
    practiceEventIds.set(id, practiceEventId)
  }
  const complete = questionState.complete
  grading.value = true
  try {
    const saved = practice.value
      ? questionState.practiceId
        ? await props.finishPractice(questionState.practiceId, id, questionState.assessment)
        : await props.recordPlainPractice(practiceEventId!, id, props.workspaceScope)
      : await props.submit(id, value, questionState.assessment, questionState.practiceId)
    if (saved) {
      const submittedReview = practice.value ? undefined : props.library.reviews.at(-1)
      const submittedOperationId = props.lastOperationId
      await complete?.()
      const effects = submittedReview?.effects
      const context = submittedReview?.id
      if (effects?.siblings.length)
        notify(
          msg('同笔记的 {count} 张关联卡片已自动暂缓至明天。', { count: effects.siblings.length }),
          'info',
          context,
        )
      if (effects?.markedLeech)
        notify('这张卡已标记为顽固卡，可在卡片列表中筛选并改写问题。', 'warning', context)
      studied.value.push({
        id,
        grade: value,
        reviewId: submittedReview?.id,
        operationId: submittedOperationId,
        practiceEventId,
      })
      completed.value++
      if (props.mixedCardId) emit('step', true)
      selectNext()
    }
  } finally {
    grading.value = false
  }
}
async function undoLast() {
  if (!canUndo.value || props.busy || props.editing || questionState.busy || grading.value) return
  const id = practice.value ? studied.value.at(-1)?.id : props.library.reviews.at(-1)?.cardId
  const reviewId = props.library.reviews.at(-1)?.id
  const eventId = studied.value.at(-1)?.practiceEventId
  grading.value = true
  try {
    if (
      practice.value &&
      eventId &&
      !(await props.undoPlainPractice(eventId, props.workspaceScope))
    )
      return
    if (practice.value || (await props.undo())) {
      if (practice.value) {
        studied.value.pop()
        completed.value = Math.max(0, completed.value - 1)
      } else if (reviewId) rememberRatingUndo(reviewId)
      selectNext()
      if (queue.value.some((card) => card.id === id)) currentId.value = id
    }
  } finally {
    grading.value = false
  }
}
async function changeCurrent(action: 'suspend' | 'bury') {
  if (props.busy || props.editing || grading.value || questionState.busy || !current.value) return
  menuOpen.value = false
  grading.value = true
  try {
    if (await props.change([current.value.id], action)) {
      if (props.mixedCardId) emit('step', false)
      selectNext()
    }
  } finally {
    grading.value = false
  }
}
function keydown(event: KeyboardEvent) {
  // Keys pressed while an IME composition is open are meant for the IME (e.g. typing "e"
  // in pinyin) and must not reveal answers or grade cards.
  if (shortcutBlocked(event)) return
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key === 'Delete'
  ) {
    event.preventDefault()
    deleteCurrent()
    return
  }
  if (
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    props.busy ||
    questionState.busy ||
    grading.value
  )
    return
  if (props.editing) return
  if (event.key.toLowerCase() === 'a' && current.value) {
    event.preventDefault()
    addCurrent()
    return
  }
  if (event.key.toLowerCase() === 'e' && current.value) {
    event.preventDefault()
    editCurrent()
    return
  }
  if (!practice.value && current.value && ['b', 's'].includes(event.key.toLowerCase())) {
    event.preventDefault()
    void changeCurrent(event.key.toLowerCase() === 'b' ? 'bury' : 'suspend')
    return
  }
  if (event.code === 'Space' && current.value && !questionState.busy) {
    if ((event.target as HTMLElement)?.closest('button, summary')) return
    event.preventDefault()
    revealed.value = true
  }
  const value = Number(event.key)
  if (!automatic.value && [1, 2, 3, 4].includes(value) && revealed.value) void grade(value as Grade)
  if (event.key === 'Escape') {
    event.preventDefault()
    if (menuOpen.value) menuOpen.value = false
    else emit('close')
  }
}
let timer: ReturnType<typeof setInterval>
let releaseInput: (() => void)[] = []
onMounted(() => {
  selectNext()
  if (inputCommands) {
    const actions: Record<string, { available?: () => boolean; execute: () => unknown }> = {
      'review.edit': { execute: editCurrent },
      'review.delete': { execute: deleteCurrent },
      'review.bury': { available: () => !practice.value, execute: () => changeCurrent('bury') },
      'review.suspend': {
        available: () => !practice.value,
        execute: () => changeCurrent('suspend'),
      },
      'review.reset': {
        available: () => !practice.value && canResetCurrent.value,
        execute: resetCurrent,
      },
      'review.reveal': {
        available: () => !revealed.value,
        execute: () => {
          revealed.value = true
        },
      },
      ...Object.fromEntries(
        ['again', 'hard', 'good', 'easy'].map((name, index) => [
          `review.${name}`,
          {
            available: () => !automatic.value && revealed.value,
            execute: () => grade((index + 1) as Grade),
          },
        ]),
      ),
      'review.close': {
        execute: () => {
          if (menuOpen.value) menuOpen.value = false
          else emit('close')
        },
      },
    }
    releaseInput = Object.entries(actions).map(([id, action]) =>
      inputCommands.register({
        ...inputDefaults.find((entry) => entry.id === id)!,
        available: () =>
          !props.busy &&
          !questionState.busy &&
          !grading.value &&
          !props.editing &&
          (id === 'review.close' || !!current.value) &&
          action.available?.() !== false,
        execute: async () => {
          await action.execute()
        },
      }),
    )
  } else {
    window.addEventListener('keydown', keydown)
  }
  timer = setInterval(() => {
    clock.value = new Date()
  }, 10_000)
})
onUnmounted(() => {
  releaseInput.forEach((release) => release())
  clearInterval(timer)
  if (!inputCommands) window.removeEventListener('keydown', keydown)
  emit('activity', false)
})
</script>

<template>
  <section class="review-space b-review-space review-session">
    <div class="b-review-chrome" :class="{ 'is-mixed': Boolean(mixedCardId) }">
      <header v-if="!mixedCardId" class="review-header">
        <UiButton
          variant="ghost"
          class="text-button b-review-close"
          :aria-label="study ? t('结束专项练习') : t('结束复习')"
          :disabled="busy || questionState.busy || grading"
          @click="emit('close')"
        >
          <ArrowLeft :size="17" class="b-review-close-desktop-icon" aria-hidden="true" />
          <X :size="20" class="b-review-close-mobile-icon" aria-hidden="true" />
          <span class="b-review-close-label">{{ study ? t('结束专项练习') : t('结束复习') }}</span>
        </UiButton>
        <span v-if="headerDeck" class="b-review-deck" :title="headerDeck.name">
          <span
            class="deck-dot b-review-deck-dot"
            :data-deck-color="headerDeck.color"
            aria-hidden="true"
          />
          <span class="b-review-deck-name">{{ headerDeck.name }}</span>
        </span>
        <span
          class="muted b-review-counter"
          :title="t('已复习 {p0} 次 · 当前待学 {p1} 张', { p0: completed, p1: queue.length })"
          :aria-label="t('已复习 {p0} 次 · 当前待学 {p1} 张', { p0: completed, p1: queue.length })"
        >
          {{ completed }} / {{ Math.max(startedWith, completed + queue.length) }}
        </span>
      </header>
      <UProgress
        v-if="!mixedCardId"
        class="b-review-progress"
        :ui="{
          base: 'h-[4px] rounded-[4px] bg-[var(--app-soft-line)]',
          indicator:
            'bg-[var(--ui-primary)] rounded-[4px] transition-[transform,background-color] duration-200 ease-out motion-reduce:transition-none',
        }"
        :model-value="
          Math.min(100, (completed / Math.max(startedWith, completed + queue.length, 1)) * 100)
        "
        :aria-label="t('复习')"
      />

      <div class="review-tools">
        <UDropdownMenu
          v-if="current"
          v-model:open="menuOpen"
          :items="menuItems"
          :content="{
            align: 'end',
            onEscapeKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
          }"
        >
          <UiButton
            variant="ghost"
            icon
            class="review-menu"
            :aria-label="t('更多操作')"
            :disabled="actionsLocked"
          >
            <Ellipsis :size="20" />
          </UiButton>
        </UDropdownMenu>
      </div>
    </div>
    <p v-if="study" class="study-banner">
      {{
        t('{p0} 每张卡片本轮练习一次，已暂停或今日暂缓的卡片会跳过。', {
          p0: practice
            ? t('只练习：不保存评分，也不改变复习进度。')
            : t('更新进度：评分会更新复习时间并计入今日学习，不受每日上限限制。'),
        })
      }}
    </p>
    <template v-if="current && plugin">
      <div class="review-context b-card-meta">
        <span
          v-if="deck?.name"
          class="pill b-card-deck-label"
          :class="{ 'is-deck-scoped': Boolean(deckId) }"
          :title="deck.name"
          >{{ deck.name }}</span
        ><span class="b-card-state-badge">{{
          current.schedule.state === 0 ? t('新卡片') : t('复习卡片')
        }}</span>
        <span v-if="current.leech" class="status-chip leech">{{ t('顽固卡 · 多次遗忘') }}</span>
      </div>
      <div v-for="panel in enabledReviewPanels" :key="panel.id" class="b-review-panel">
        <component
          :is="panel.reviewPanel"
          :key="panel.id"
          :card="current"
          :reviews="library.reviews"
          :revealed="revealed"
        />
      </div>
      <article
        :key="`${current.id}:${revision}`"
        class="flashcard"
        :class="{ 'plugin-card': current.type === 'plugin' }"
        aria-live="polite"
      >
        <component
          :is="plugin.showQuestion"
          :key="`${current.id}:${revision}`"
          :card="current"
          :media="library.media"
          :get-media="getMedia"
          :state="questionState"
          :revealed="revealed"
          :workspace-scope="workspaceScope"
          :practices="cardHistory.practices"
          :attempts="cardHistory.attempts"
          :get-attempt="getAttempt"
          :save-attempt="saveAttempt"
        />
        <div v-if="current.tags.length" class="tag-list">
          <span v-for="tag in current.tags" :key="tag" class="tag">{{ tag }}</span>
        </div>
        <div
          v-if="revealed"
          class="card-answer"
          :class="{ 'long-content': current.back.length > 300 }"
        >
          <span class="eyebrow">{{ t('答案') }}</span>
          <component
            :is="plugin.showAnswer"
            :card="current"
            :media="library.media"
            :get-media="getMedia"
            :state="questionState"
            :revealed="revealed"
          />
        </div>
        <div v-if="revealed && currentSource" class="review-source">
          <UiButton variant="ghost" type="button" class="text-button" @click="sourceOpen = true">
            {{ t('查看原文') }} · {{ currentSource.title }}</UiButton
          ><SourceContext
            v-if="sourceOpen"
            :source="currentSource"
            :origin="currentOrigin"
            :sources="library.sources"
            :excerpt="current.excerpt"
            :read="getSource"
            :get-media="getMedia"
            @close="sourceOpen = false"
          />
        </div>
      </article>
      <div class="b-review-dock-safe" aria-hidden="true" />
      <div class="b-review-dock" :class="{ 'is-revealed': revealed }">
        <div class="b-dock-bar">
          <div class="b-dock-slot b-dock-slot-start">
            <UiButton
              v-if="!mixedCardId"
              variant="ghost"
              icon
              class="b-dock-side-action b-dock-undo"
              :aria-label="t('撤销上次评分')"
              :title="t('撤销上次评分')"
              :disabled="actionsLocked || !canUndo"
              @click="undoLast"
            >
              <Undo2 :size="19" aria-hidden="true" />
            </UiButton>
          </div>
          <div class="b-dock-center">
            <div v-if="!revealed" class="reveal-action">
              <UiButton
                variant="primary"
                class="button primary b-reveal-button min-h-[max(2.375rem,var(--ui-control-height))] justify-center gap-2 rounded-[8px] px-6 whitespace-nowrap"
                :disabled="questionState.busy"
                @click="revealed = true"
              >
                {{ t(current.type === 'plugin' ? '结束作答并查看答案' : '显示答案') }}
              </UiButton>
              <kbd
                v-if="bindingLabel('review.reveal', 'Space')"
                class="b-reveal-kbd"
                aria-hidden="true"
                >{{ bindingLabel('review.reveal', 'Space') }}</kbd
              >
            </div>
            <div v-else class="grade-area">
              <div v-if="automatic" class="b-auto-grade">
                <p v-if="!questionState.suggestedGrade">
                  {{ t('尚无判题结果。可以继续作答，或将本次记为“重来”。') }}
                </p>
                <UiButton
                  variant="primary"
                  class="button primary"
                  :disabled="
                    busy ||
                    questionState.busy ||
                    !questionState.allowedGrades.includes(questionState.suggestedGrade ?? 1)
                  "
                  @click="grade(questionState.suggestedGrade ?? 1)"
                >
                  {{ t('保存评分：{grade}', { grade: t(suggestedName || '重来') }) }}
                </UiButton>
              </div>
              <div v-else class="grade-buttons">
                <UiButton
                  variant="rating"
                  :tone="item.class"
                  v-for="item in grades"
                  :key="item.value"
                  :aria-label="gradeAriaLabel(item)"
                  :title="t(item.hint)"
                  :class="[
                    'grade-button px-3 py-2.5 text-[var(--rating-foreground)] bg-[var(--rating-background)] hover:bg-[var(--rating-hover)]',
                    item.class,
                  ]"
                  :disabled="
                    busy ||
                    questionState.busy ||
                    grading ||
                    !questionState.allowedGrades.includes(item.value)
                  "
                  @click="grade(item.value)"
                >
                  <span class="grade-title"
                    ><span class="grade-label-group"
                      ><span class="grade-dot" aria-hidden="true" />{{ t(item.label) }}</span
                    >
                    <kbd v-if="bindingLabel(`review.${item.class}`, String(item.value))">{{
                      bindingLabel(`review.${item.class}`, String(item.value))
                    }}</kbd></span
                  >
                  <strong>{{
                    practice
                      ? t('不改进度')
                      : preview && intervalLabel(preview[item.value].card.due, clock)
                  }}</strong>
                </UiButton>
              </div>
            </div>
          </div>
          <div class="b-dock-slot b-dock-slot-end">
            <UiButton
              variant="ghost"
              icon
              class="b-dock-side-action b-dock-edit"
              :aria-label="t('编辑卡片')"
              :title="t('编辑卡片')"
              :disabled="actionsLocked"
              @click="editCurrent"
            >
              <Pencil :size="18" aria-hidden="true" />
            </UiButton>
          </div>
        </div>
      </div>
    </template>
    <div v-else class="review-done">
      <div class="done-icon"><Check :size="32" /></div>
      <h2>
        {{
          study
            ? t('本轮练习结束')
            : limited
              ? t('已达到今日上限')
              : completed
                ? t('本轮复习结束')
                : t('暂无待复习卡片')
        }}
      </h2>
      <p v-if="limited">
        {{
          t('还有 {p0} 张卡片因每日上限未加入队列。可明天继续，或调整卡组设置。', { p0: limited })
        }}
      </p>
      <p v-if="study">
        {{
          t('已练习 {p0} 张，其中 {p1} 张选择了重来。{p2}', {
            p0: completed,
            p1: studied.filter((entry) => entry.grade === 1).length,
            p2: practice ? t('学习进度保持不变。') : t('已更新复习时间。'),
          })
        }}
      </p>
      <p v-else>
        {{
          t('本轮完成 {p0} 次复习。{p1}', {
            p0: completed,
            p1: nextCard
              ? t('下一张卡片将在约 {p0} 后到期。', {
                  p0: intervalLabel(new Date(nextCard.schedule.due), clock),
                })
              : '',
          })
        }}
      </p>
      <UiButton variant="primary" class="button primary" @click="emit('close')">
        <ArrowLeft :size="16" aria-hidden="true" />{{ t(returnLabel ?? '返回学习概览') }}
      </UiButton>
      <div class="b-done-secondary">
        <UiButton
          v-if="!mixedCardId && canUndo"
          variant="ghost"
          class="text-button"
          :disabled="busy || questionState.busy || grading"
          @click="undoLast"
        >
          <Undo2 :size="15" aria-hidden="true" />{{ t('撤销上次评分') }}
        </UiButton>
        <UiButton variant="ghost" v-if="!study" class="text-button" @click="selectNext">
          <RotateCcw :size="15" />{{ t('检查到期卡片') }}
        </UiButton>
      </div>
    </div>
  </section>
</template>
<style scoped>
kbd {
  margin-left: auto;
  font: inherit;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.review-context.b-card-meta .b-card-deck-label.is-deck-scoped {
  display: none;
}
/* Frosted macOS rating dock: one translucent floating surface holding undo,
   the reveal / rating controls and edit. It stays in flow, so the end of a
   long card always scrolls clear of it. */
.b-dock-bar {
  --b-dock-side: 2rem;
  width: min(46rem, 100%);
  margin: 1.25rem auto 0;
  padding: 0.25rem;
  display: grid;
  grid-template-columns: var(--b-dock-side) minmax(0, 1fr) var(--b-dock-side);
  align-items: center;
  gap: 0.25rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--paper) 76%, transparent);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  backdrop-filter: blur(20px) saturate(180%);
  box-shadow: var(--shadow-popover);
}
.b-review-space:has(.plugin-card) .b-dock-bar {
  width: min(65rem, 100%);
}
.b-review-dock.is-revealed .b-dock-bar {
  position: sticky;
  bottom: 0.75rem;
  z-index: 3;
}
.b-dock-slot {
  display: flex;
  align-items: center;
  justify-content: center;
}
.b-dock-center {
  min-width: 0;
  width: 100%;
}
.b-dock-bar .b-dock-side-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  min-width: 2rem;
  height: 2rem;
  min-height: 2rem;
  padding: 0;
  border-radius: var(--radius-sm);
  color: var(--ui-text-muted);
}
.b-dock-bar .b-dock-side-action:hover:not(:disabled) {
  color: var(--ui-text);
}
.b-dock-bar .reveal-action {
  width: 100%;
  margin: 0;
  padding: 0.125rem 0;
}
.b-dock-bar .grade-area {
  position: static;
  width: 100%;
  margin: 0;
  padding: 0;
  background: transparent;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
.b-done-secondary {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.25rem 0.5rem;
  margin-top: -0.5rem;
}
.b-done-secondary:empty {
  display: none;
}
.b-done-secondary .ui-button {
  color: var(--ui-text-muted);
}
.review-done h2 {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--font-size-page);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-heading);
}
@media (max-height: 560px) {
  .b-review-dock.is-revealed .b-dock-bar {
    position: static;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .b-dock-bar {
    background: var(--paper);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@media (max-width: 499px) {
  .b-dock-slot-end {
    display: none;
  }
  .b-dock-slot-start:empty {
    display: none;
  }
  .b-dock-bar {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .b-dock-bar:has(.b-dock-slot-start:empty) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

<style>
@media (max-width: 720px) {
  .app-layout:not(.desktop-window) .b-review-space .review-context.b-card-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    width: calc(100% - 24px);
    margin: 12px 12px 0;
    font-size: 0.78125rem;
    color: var(--ui-text-muted);
  }
  .app-layout:not(.desktop-window) .b-review-space .review-context.b-card-meta .b-card-state-badge {
    order: 1;
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 7px;
    border-radius: 6px;
    background: var(--app-fill-hover);
    color: var(--ui-text-muted);
    font-size: 0.75rem;
    font-weight: var(--font-weight-semibold);
    white-space: nowrap;
  }
  .app-layout:not(.desktop-window) .b-review-space .review-context.b-card-meta .b-card-deck-label,
  .app-layout:not(.desktop-window)
    .b-review-space
    .review-context.b-card-meta
    .b-card-deck-label.is-deck-scoped {
    order: 2;
    display: inline;
    max-width: 100%;
    padding: 0;
    border-radius: 0;
    background: transparent;
    color: var(--ui-text-muted);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .app-layout:not(.desktop-window) .b-review-space .review-context.b-card-meta .status-chip.leech {
    order: 3;
    margin: 0;
  }
  .app-layout:not(.desktop-window) .b-review-space .b-dock-bar,
  .app-layout:not(.desktop-window) .b-review-space .b-review-dock.is-revealed .b-dock-bar {
    position: static;
    width: 100%;
    margin: 0;
    padding: 0;
    gap: 6px;
    grid-template-columns: auto minmax(0, 1fr) auto;
    border: 0;
    border-radius: 0;
    box-shadow: none;
    background: transparent;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
  .app-layout:not(.desktop-window) .b-review-space .b-dock-slot:empty {
    display: none;
  }
  .app-layout:not(.desktop-window) .b-review-space .b-dock-bar:has(.b-dock-slot-start:empty) {
    grid-template-columns: minmax(0, 1fr) auto;
  }
}
@media (max-width: 499px) {
  .app-layout:not(.desktop-window) .b-review-space .b-dock-bar,
  .app-layout:not(.desktop-window) .b-review-space .b-review-dock.is-revealed .b-dock-bar {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .app-layout:not(.desktop-window) .b-review-space .b-dock-bar:has(.b-dock-slot-start:empty) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
