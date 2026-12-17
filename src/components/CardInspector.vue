<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import {
  ChevronDown,
  ChevronUp,
  History,
  Layers,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Trash2,
  X,
} from '@lucide/vue'
import { UiButton, UiCollapsible, UiIconButton } from './ui'
import MaterialStateIcon from './MaterialStateIcon.vue'
import { appearance } from '../appearance'
import { t, locale } from '../i18n'
import { noteTypes, type CardView, type Library } from '../core/model'
import { canResetCard } from '../core/scheduler'
import { cardStatus } from '../core/search'
import { studySettings } from '../core/study-settings'
import { usePlugins } from '../plugins'
import { usePluginManager } from '../plugins/manager'

// Markdown faces render like the review card (N13); the renderer loads on demand.
const CardContent = defineAsyncComponent(() => import('./CardContent.vue'))

const props = defineProps<{
  card: CardView | null
  library: Library
  now: Date
  busy: boolean
  hasHistory: boolean
  closable?: boolean
}>()

const emit = defineEmits<{
  edit: [card: CardView]
  toggleSuspend: [card: CardView]
  reset: [card: CardView]
  delete: [noteId: string]
  history: [card: CardView]
  close: []
}>()

const canReset = computed(() =>
  Boolean(props.card && canResetCard(props.card, props.now, studySettings(props.library))),
)

const deck = computed(() =>
  props.card ? props.library.decks.find((entry) => entry.id === props.card!.deckId) : undefined,
)
const deckName = computed(() =>
  props.card
    ? (props.library.decks.find((deck) => deck.id === props.card!.deckId)?.name ?? '')
    : '',
)

const { installedPlugins } = usePlugins()
const { pluginPackages } = usePluginManager()

function pluginLabel(id?: string): string {
  if (!id) return t('插件')
  const installed = installedPlugins.find(({ plugin }) => plugin.id === id)
  if (installed?.plugin.label) return t(installed.plugin.label)
  const pkg = pluginPackages.find((entry) => entry.id === id)
  if (pkg?.bundle?.manifest.name) return pkg.bundle.manifest.name
  return id
}

const typeLabel = computed(() => {
  const card = props.card
  if (!card) return ''
  if (card.type === 'cloze') return t('挖空 {number}', { number: Number(card.variant.slice(6)) })
  if (card.type === 'plugin') {
    return pluginLabel(card.plugin?.id)
  }
  const base = t(noteTypes[card.type])
  if (card.type === 'reversed') {
    return `${base} · ${t(card.variant === 'reverse' ? '背面 → 正面' : '正面 → 背面')}`
  }
  return base
})

const reviewState = computed<'archived' | 'pending' | 'scheduled'>(() => {
  if (!props.card) return 'pending'
  if (props.card.suspended) return 'archived'
  return props.card.schedule.state === 0 ? 'pending' : 'scheduled'
})

const statusLabel = computed(() =>
  props.card ? t(cardStatus(props.card, props.now, studySettings(props.library))) : '',
)

const stabilityLabel = computed(() => {
  const card = props.card
  if (!card || card.schedule.state === 0 || card.schedule.stability <= 0) return '—'
  const rounded =
    card.schedule.stability >= 10
      ? card.schedule.stability.toFixed(1)
      : card.schedule.stability.toFixed(2)
  return t('{days} 天', { days: rounded })
})

const difficultyLabel = computed(() => {
  const card = props.card
  if (!card || card.schedule.state === 0 || card.schedule.difficulty <= 0) return '—'
  return card.schedule.difficulty.toFixed(1)
})

const dueLabel = computed(() => {
  const card = props.card
  if (!card) return '—'
  if (card.suspended) return t('已暂停')
  if (card.schedule.state === 0) return t('尚未开始')
  return new Date(card.schedule.due).toLocaleString(locale.value, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
})

const mediaCount = computed(() =>
  props.card ? props.card.frontMedia.length + props.card.backMedia.length : 0,
)

const linkedSourceTitle = computed(() => {
  const sourceId = props.card?.excerpt?.sourceId
  if (!sourceId) return ''
  return props.library.sources.find((source) => source.id === sourceId)?.title ?? ''
})
</script>

<template>
  <aside class="card-inspector" :aria-label="t('卡片检查器')">
    <header class="card-inspector-header">
      <h2 class="card-inspector-title">{{ t('卡片检查器') }}</h2>
      <div class="card-inspector-tools">
        <template v-if="card">
          <UiButton variant="secondary" type="button" @click="emit('edit', card)">
            <Pencil :size="14" aria-hidden="true" />{{ t('编辑') }}
          </UiButton>
          <UiIconButton
            :label="card.suspended ? t('恢复') : t('暂停')"
            :disabled="busy"
            @click="emit('toggleSuspend', card)"
          >
            <Play v-if="card.suspended" :size="15" />
            <Pause v-else :size="15" />
          </UiIconButton>
          <UiIconButton
            :label="t('恢复为新卡')"
            :disabled="busy || !canReset"
            @click="emit('reset', card)"
          >
            <RotateCcw :size="15" />
          </UiIconButton>
          <UiIconButton
            class="card-inspector-delete"
            :label="t('删除')"
            :disabled="busy"
            @click="emit('delete', card.noteId)"
          >
            <Trash2 :size="15" />
          </UiIconButton>
        </template>
        <UiIconButton v-if="closable" :label="t('显示或隐藏卡片检查器')" @click="emit('close')">
          <X :size="15" />
        </UiIconButton>
      </div>
    </header>

    <div v-if="card" class="card-inspector-body">
      <section class="card-inspector-preview">
        <div class="card-inspector-face">
          <span class="card-inspector-label">{{ t('正面 · 问题') }}</span>
          <div
            v-if="card.front.trim() && card.format === 'markdown'"
            class="card-inspector-front card-inspector-rendered"
          >
            <CardContent :text="card.front" format="markdown" :inline-media="card.inlineMedia" />
          </div>
          <p v-else-if="card.front.trim()" class="card-inspector-front">{{ card.front }}</p>
          <p v-else-if="card.frontMedia.length" class="card-inspector-muted">
            {{ t('{p0} 个媒体', { p0: card.frontMedia.length }) }}
          </p>
          <p v-else class="card-inspector-muted">—</p>
        </div>
        <div class="card-inspector-face card-inspector-face-back">
          <span class="card-inspector-label">{{ t('背面 · 答案') }}</span>
          <div
            v-if="card.back.trim() && card.format === 'markdown'"
            class="card-inspector-back card-inspector-rendered"
          >
            <CardContent :text="card.back" format="markdown" :inline-media="card.inlineMedia" />
          </div>
          <p v-else-if="card.back.trim()" class="card-inspector-back">{{ card.back }}</p>
          <p v-else-if="card.backMedia.length" class="card-inspector-muted">
            {{ t('{p0} 个媒体', { p0: card.backMedia.length }) }}
          </p>
          <p v-else class="card-inspector-muted">—</p>
        </div>
        <div v-if="mediaCount" class="card-inspector-media-note">
          <span class="card-inspector-chip">{{ t('{p0} 个媒体', { p0: mediaCount }) }}</span>
        </div>
      </section>

      <dl class="card-inspector-facts">
        <div class="card-inspector-fact">
          <dt>{{ t('所属卡组') }}</dt>
          <dd class="card-inspector-deck" :title="deckName">
            <span v-if="deck" class="deck-dot" :data-deck-color="deck.color" aria-hidden="true" />{{
              deckName
            }}
          </dd>
        </div>
        <div class="card-inspector-fact">
          <dt>{{ t('卡片类型') }}</dt>
          <dd>{{ typeLabel }}</dd>
        </div>
        <div class="card-inspector-fact">
          <dt>{{ t('当前状态') }}</dt>
          <dd class="card-inspector-status-cell">
            <span
              :class="['status-chip status-chip-with-icon', { fresh: card.schedule.state === 0 }]"
            >
              <MaterialStateIcon kind="review" :state="reviewState" />
              <span
                :style="{
                  opacity: appearance.strongContrast
                    ? 1
                    : appearance.reviewIcons[reviewState].textOpacity,
                }"
              >
                {{ statusLabel }}
              </span>
            </span>
            <span v-if="card.leech" class="status-chip leech">{{ t('顽固卡') }}</span>
          </dd>
        </div>
        <div class="card-inspector-fact">
          <dt>{{ t('复习与遗忘') }}</dt>
          <dd class="card-inspector-mono">
            {{
              t('{reps} 次复习 · {lapses} 次遗忘', {
                reps: card.schedule.reps,
                lapses: card.schedule.lapses,
              })
            }}
          </dd>
        </div>
        <div class="card-inspector-fact">
          <dt>{{ t('下次到期') }}</dt>
          <dd class="card-inspector-mono">{{ dueLabel }}</dd>
        </div>
      </dl>

      <UiCollapsible :unmount-on-hide="false" class="card-inspector-details">
        <template #default="{ open }">
          <UiButton
            variant="ghost"
            type="button"
            class="card-inspector-details-trigger"
            :aria-expanded="open"
          >
            <span>{{ t('复习安排详情') }}</span>
            <ChevronUp v-if="open" :size="14" aria-hidden="true" />
            <ChevronDown v-else :size="14" aria-hidden="true" />
          </UiButton>
        </template>
        <template #content>
          <dl class="card-inspector-facts card-inspector-metrics">
            <div class="card-inspector-fact card-inspector-fact-explained">
              <div class="card-inspector-fact-row">
                <dt>{{ t('记忆稳定性') }}</dt>
                <dd class="card-inspector-mono">{{ stabilityLabel }}</dd>
              </div>
              <p class="card-inspector-fact-note">
                {{ t('回忆概率降至 90% 前预计可保持的天数') }}
              </p>
            </div>
            <div class="card-inspector-fact card-inspector-fact-explained">
              <div class="card-inspector-fact-row">
                <dt>{{ t('记忆难度') }}</dt>
                <dd class="card-inspector-mono">{{ difficultyLabel }}</dd>
              </div>
              <p class="card-inspector-fact-note">
                {{ t('1–10 分，数值越高表示越容易遗忘') }}
              </p>
            </div>
          </dl>
        </template>
      </UiCollapsible>

      <section v-if="card.tags.length" class="card-inspector-section">
        <span class="card-inspector-label">{{ t('标签') }}</span>
        <div class="card-inspector-tags">
          <span v-for="tag in card.tags" :key="tag" class="card-inspector-chip">{{ tag }}</span>
        </div>
      </section>

      <section v-if="card.excerpt" class="card-inspector-excerpt">
        <span class="card-inspector-label">{{ t('关联摘录') }}</span>
        <strong v-if="linkedSourceTitle" class="card-inspector-source">{{
          linkedSourceTitle
        }}</strong>
        <p class="card-inspector-quote">{{ card.excerpt.quote }}</p>
      </section>

      <UiButton
        v-if="hasHistory"
        variant="secondary"
        type="button"
        class="card-inspector-history-btn"
        @click="emit('history', card)"
      >
        <History :size="15" aria-hidden="true" />{{ t('查看练习历史') }}
      </UiButton>
    </div>

    <div v-else class="card-inspector-empty">
      <Layers :size="24" aria-hidden="true" />
      <p>{{ t('选择左侧卡片查看正面、答案与复习安排。') }}</p>
    </div>
  </aside>
</template>

<style scoped>
.card-inspector {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
  min-width: 0;
  padding: 1rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  align-self: start;
}
.card-inspector-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.card-inspector-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text-muted);
}
.card-inspector-tools {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.card-inspector-body {
  display: grid;
  gap: 0.875rem;
  min-width: 0;
}
.card-inspector-preview {
  display: grid;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.card-inspector-face {
  display: grid;
  gap: 0.35rem;
  padding: 0.875rem 1rem;
  min-width: 0;
}
.card-inspector-face-back {
  border-top: 1px solid var(--ui-border-muted);
}
.card-inspector-label {
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text-dimmed);
}
.card-inspector-front,
.card-inspector-back,
.card-inspector-muted,
.card-inspector-quote {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.card-inspector-front {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
  max-height: 11rem;
  overflow: auto;
}
.card-inspector-back {
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  max-height: 11rem;
  overflow: auto;
}
.card-inspector-muted {
  font-size: var(--font-size-meta);
  color: var(--ui-text-dimmed);
}
.card-inspector-media-note {
  padding: 0.5rem 1rem 0.75rem;
  border-top: 1px solid var(--ui-border-muted);
}
.card-inspector-facts {
  margin: 0;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.card-inspector-fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.55rem 0.875rem;
  font-size: var(--font-size-meta);
}
.card-inspector-fact + .card-inspector-fact {
  border-top: 1px solid var(--ui-border-muted);
}
.card-inspector-fact dt {
  color: var(--ui-text-muted);
  flex-shrink: 0;
}
.card-inspector-fact dd {
  margin: 0;
  color: var(--ui-text);
  text-align: right;
  min-width: 0;
  overflow-wrap: anywhere;
}
.card-inspector-status-cell {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.card-inspector-mono {
  font-variant-numeric: tabular-nums;
}
.card-inspector-deck {
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
}
.card-inspector-tools .card-inspector-delete {
  color: var(--ui-text-muted);
}
.card-inspector-tools .card-inspector-delete:hover:not(:disabled),
.card-inspector-tools .card-inspector-delete:focus-visible {
  color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 10%, transparent);
}
/* Rendered Markdown keeps the reading type scale but fits the narrow pane. */
.card-inspector-rendered {
  white-space: normal;
}
.card-inspector-rendered :deep(.card-content) {
  font-size: inherit;
  line-height: 1.55;
}
.card-inspector-rendered :deep(.card-content > :first-child) {
  margin-top: 0;
}
.card-inspector-rendered :deep(.card-content > :last-child) {
  margin-bottom: 0;
}
.card-inspector-rendered :deep(pre) {
  font-size: var(--font-size-caption);
}
.card-inspector-details {
  display: grid;
  gap: 0.45rem;
}
.card-inspector-details-trigger {
  justify-content: space-between;
  width: 100%;
  padding: 0.35rem 0.625rem;
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text-muted);
}
.card-inspector-details-trigger:hover {
  color: var(--ui-text);
}
.card-inspector-fact-explained {
  flex-direction: column;
  align-items: stretch;
  gap: 0.25rem;
}
.card-inspector-fact-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.card-inspector-fact-note {
  margin: 0;
  font-size: var(--font-size-caption);
  line-height: 1.45;
  color: var(--ui-text-dimmed);
}
.card-inspector-section {
  display: grid;
  gap: 0.45rem;
}
.card-inspector-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.card-inspector-chip {
  display: inline-flex;
  align-items: center;
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  background: var(--ui-bg);
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.card-inspector-excerpt {
  display: grid;
  gap: 0.35rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-code-bg);
}
.card-inspector-source {
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
}
.card-inspector-quote {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  max-height: 6.5rem;
  overflow: auto;
}
.card-inspector-history-btn {
  width: 100%;
  justify-content: center;
}
.card-inspector-empty {
  display: grid;
  place-items: center;
  gap: 0.5rem;
  padding: 2rem 1rem;
  text-align: center;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
}
.card-inspector-empty p {
  margin: 0;
}
</style>
