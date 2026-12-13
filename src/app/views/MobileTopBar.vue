<script setup lang="ts">
import { nextTick } from 'vue'
import { ChevronDown, Repeat2, Search, Terminal, Undo2 } from '@lucide/vue'
import { t } from '../../i18n'
import { useOptionalLogs } from '../../logs'
import { useApplication } from '../context'

defineProps<{
  pageGridOpen: boolean
}>()

const emit = defineEmits<{
  togglePageGrid: []
}>()

const {
  pageTitle,
  review,
  mixed,
  navigate,
  shortcutLocked,
  canUndoAction,
  undoTitle,
  undoLastAction,
} = useApplication()

const logs = useOptionalLogs()

function focusCardSearch() {
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>(
      '.search-field input, .cards-page input[type="search"]',
    )
    input?.focus()
    input?.scrollIntoView({ block: 'nearest' })
  })
}

function openQuickSearch() {
  navigate('cards', focusCardSearch)
}
</script>

<template>
  <header v-if="!review && !mixed" class="mobile-topbar">
    <div class="mobile-topbar__inner">
      <button
        type="button"
        class="mobile-topbar__brand"
        :aria-label="t('Repeaty 首页')"
        @click="navigate('overview')"
      >
        <span class="brand-mark">
          <Repeat2 :size="18" :stroke-width="2.4" aria-hidden="true" />
        </span>
      </button>

      <button
        type="button"
        class="mobile-topbar__switcher"
        aria-haspopup="dialog"
        :aria-expanded="pageGridOpen"
        aria-controls="mobile-page-grid-sheet"
        @click="emit('togglePageGrid')"
      >
        <span class="mobile-topbar__title">{{ pageTitle }}</span>
        <ChevronDown
          :size="16"
          :stroke-width="2"
          class="mobile-topbar__chevron"
          aria-hidden="true"
        />
      </button>

      <div class="mobile-topbar__actions">
        <button
          v-if="canUndoAction"
          type="button"
          class="mobile-topbar__icon-btn"
          :disabled="shortcutLocked"
          :aria-label="undoTitle"
          :title="undoTitle"
          @click="undoLastAction"
        >
          <Undo2 :size="19" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="mobile-topbar__icon-btn"
          :aria-label="t('搜索卡片')"
          :title="t('搜索卡片')"
          @click="openQuickSearch"
        >
          <Search :size="19" aria-hidden="true" />
        </button>

        <button
          v-if="logs"
          type="button"
          class="mobile-topbar__icon-btn mobile-topbar__log-btn"
          :class="{ 'is-active': logs.open.value }"
          :aria-pressed="logs.open.value"
          :aria-label="
            logs.unreadErrors.value
              ? t('{count} 条未读错误日志', { count: logs.unreadErrors.value })
              : t('输出日志')
          "
          :title="t('打开 / 关闭输出日志')"
          @click="logs.toggleLogPanel()"
        >
          <Terminal :size="18" aria-hidden="true" />
          <span v-if="logs.unreadErrors.value" class="mobile-topbar__badge" aria-hidden="true">{{
            logs.unreadErrors.value > 99 ? '99+' : logs.unreadErrors.value
          }}</span>
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.mobile-topbar {
  position: sticky;
  top: 0;
  z-index: var(--z-tabbar, 30);
  padding-top: var(--safe-top, 0px);
  background: var(--mobile-cmdbar-bg, var(--app-rail-vibrancy));
  -webkit-backdrop-filter: blur(24px);
  backdrop-filter: blur(24px);
  border-bottom: 1px solid var(--ui-border-muted);
  flex-shrink: 0;
}

.mobile-topbar__inner {
  height: var(--mobile-topbar-h, 50px);
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px 0 8px;
  min-width: 0;
}

.mobile-topbar__brand {
  width: var(--touch-min, 44px);
  height: var(--touch-min, 44px);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  padding: 0;
  cursor: pointer;
  transition: background-color var(--motion-base, 200ms) ease-out;
}

.mobile-topbar__brand:hover {
  background-color: var(--app-fill-subtle);
}

.mobile-topbar__brand:focus-visible,
.mobile-topbar__switcher:focus-visible,
.mobile-topbar__icon-btn:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}

.mobile-topbar__brand :deep(.brand-mark) {
  margin-right: 0;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: var(--ui-primary);
  color: var(--ui-text-inverted);
  display: grid;
  place-items: center;
}

.mobile-topbar__switcher {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  min-height: var(--touch-min, 44px);
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--ui-text);
  font-family: var(--font-heading);
  font-size: 1.0625rem;
  font-weight: var(--font-weight-semibold);
  letter-spacing: -0.01em;
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-topbar__switcher:hover {
  background-color: var(--app-fill-subtle);
}

.mobile-topbar__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.mobile-topbar__chevron {
  color: var(--app-text-tertiary, var(--ui-text-muted));
  flex-shrink: 0;
}

.mobile-topbar__actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.mobile-topbar__icon-btn {
  position: relative;
  width: var(--touch-min, 44px);
  height: var(--touch-min, 44px);
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--ui-text-muted);
  padding: 0;
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-topbar__icon-btn:hover:not(:disabled) {
  background-color: var(--app-fill-subtle);
  color: var(--ui-text);
}

.mobile-topbar__icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.mobile-topbar__log-btn.is-active {
  background-color: var(--app-nav-active);
  color: var(--app-nav-ink);
}

.mobile-topbar__badge {
  position: absolute;
  top: 6px;
  right: 5px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-xs);
  background: var(--ui-error);
  color: var(--ui-text-inverted);
  font-family: var(--font-mono);
  font-size: 0.625rem;
  font-weight: var(--font-weight-bold, 700);
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

@media (max-height: 500px) {
  .mobile-topbar__inner {
    height: 44px;
  }
}
</style>
