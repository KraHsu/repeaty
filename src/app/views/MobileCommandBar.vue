<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import {
  BookOpen,
  Layers,
  LayoutGrid,
  Plus,
  Redo2,
  Repeat2,
  Search,
  Terminal,
  Undo2,
  X,
} from '@lucide/vue'
import PluginNavigationIcon from '../../components/PluginNavigationIcon.vue'
import { t } from '../../i18n'
import { useOptionalLogs } from '../../logs'
import { useApplication } from '../context'
import { useNavigationItems, type NavigationItem } from '../useNavigationItems'

const props = withDefaults(
  defineProps<{
    open: boolean
    teleport?: boolean
  }>(),
  {
    teleport: true,
  },
)

const emit = defineEmits<{
  close: []
  toggle: []
}>()

const {
  library,
  busy,
  tab,
  review,
  mixed,
  selectedDeck,
  cards,
  due,
  readyReading,
  navigate,
  startReading,
  startReview,
  editDeck,
  editCard,
  openAddSource,
  shortcutLocked,
  canUndoAction,
  undoTitle,
  undoLastAction,
  canRedoAction,
  redoTitle,
  redoLastAction,
} = useApplication()

const logs = useOptionalLogs()

const {
  items,
  groupedItems,
  hasCustomOrder,
  pendingWorkspaceCount,
  hasWorkspaceDetectionError,
  itemIcon,
  usesPluginIcon,
} = useNavigationItems()

const closeButtonRef = ref<HTMLButtonElement>()
let opener: HTMLElement | undefined
let outsidePointer: number | undefined

const managementHeading = computed(() =>
  groupedItems.value.management.some((item) => item.pluginId)
    ? `${t('资料与管理')} · ${t('插件页面')}`
    : t('资料与管理'),
)

const hasWorkspaceBadge = computed(
  () => pendingWorkspaceCount.value > 0 || hasWorkspaceDetectionError.value,
)

const workspaceBadgeText = computed(() =>
  pendingWorkspaceCount.value > 0
    ? pendingWorkspaceCount.value > 99
      ? '99+'
      : String(pendingWorkspaceCount.value)
    : '!',
)

const formattedCardCount = computed(() => cards.value.length.toLocaleString())

const gridButtonLabel = computed(() =>
  pendingWorkspaceCount.value > 0
    ? `${t('主导航')} · ${t('{count} 项文件修改待检查', { count: pendingWorkspaceCount.value })}`
    : t('主导航'),
)

const overviewCta = computed(() => {
  if (!library.value.decks.length) {
    return {
      variant: 'primary' as const,
      label: t('创建卡组'),
      count: '',
      action: () => editDeck(),
    }
  }
  if (due.value.length > 0) {
    return {
      variant: 'primary' as const,
      label: t('开始复习'),
      count: String(due.value.length),
      action: () => startReview(),
    }
  }
  if (readyReading.value.length > 0) {
    return {
      variant: 'primary' as const,
      label: t('开始今日阅读'),
      count: String(readyReading.value.length),
      action: () => startReading(),
    }
  }
  if (cards.value.length > 0) {
    return {
      variant: 'secondary' as const,
      label: t('查看复习安排'),
      count: '',
      action: () => startReview(selectedDeck.value || undefined),
    }
  }
  return {
    variant: 'primary' as const,
    label: t('添加卡片'),
    count: '',
    action: () => editCard(),
  }
})

function focusCardSearch() {
  const input = document.querySelector<HTMLInputElement>(
    '.search-field input, .cards-page input[type="search"]',
  )
  input?.focus()
  input?.scrollIntoView({ block: 'nearest' })
}

function triggerAddSource() {
  if (openAddSource?.()) return
  editCard()
}

function handleSourcePrimary() {
  if (readyReading.value.length > 0) {
    startReading()
    return
  }
  triggerAddSource()
}

function handleTrailingAction() {
  if (tab.value === 'sources') {
    triggerAddSource()
    return
  }
  if (tab.value === 'settings' && canUndoAction.value) {
    void undoLastAction()
    return
  }
  editCard()
}

const trailingActionKind = computed<'source' | 'undo' | 'card'>(() => {
  if (tab.value === 'sources') return 'source'
  if (tab.value === 'settings' && canUndoAction.value) return 'undo'
  return 'card'
})

function selectNavigationItem(item: NavigationItem) {
  emit('close')
  item.action()
}

function runQuickAction(action: () => unknown) {
  emit('close')
  action()
}

function openLogsFromSheet() {
  emit('close')
  logs?.toggleLogPanel()
}

function onScrimPointerDown(event: PointerEvent) {
  outsidePointer =
    event.target === event.currentTarget && event.isPrimary && event.button === 0
      ? event.pointerId
      : undefined
}

function onScrimPointerUp(event: PointerEvent) {
  const matched =
    outsidePointer !== undefined &&
    outsidePointer === event.pointerId &&
    event.target === event.currentTarget
  outsidePointer = undefined
  if (matched) emit('close')
}

function onScrimPointerCancel() {
  outsidePointer = undefined
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
    const sheet = document.getElementById('mobile-page-grid-sheet')
    const hasModalAbove = [
      ...document.querySelectorAll('[data-app-modal-content], dialog[open]'),
    ].some((element) => element !== sheet && !sheet?.contains(element))
    if (hasModalAbove) return
    event.preventDefault()
    event.stopPropagation()
    outsidePointer = undefined
    emit('close')
  }
}

watch(
  () => props.open,
  (isOpen, _previous, onCleanup) => {
    outsidePointer = undefined
    if (isOpen) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
      window.addEventListener('keydown', onWindowKeydown, true)
      onCleanup(() => {
        window.removeEventListener('keydown', onWindowKeydown, true)
      })
      void nextTick(() => {
        closeButtonRef.value?.focus({ preventScroll: true })
      })
    } else if (opener?.isConnected) {
      const target = opener
      opener = undefined
      void nextTick(() => {
        if (target.isConnected) target.focus({ preventScroll: true })
      })
    }
  },
  { immediate: true },
)

onScopeDispose(() => {
  window.removeEventListener('keydown', onWindowKeydown, true)
})
</script>

<template>
  <div v-if="!review && !mixed" class="mobile-command-bar-shell">
    <div class="mobile-cmdbar-safe" aria-hidden="true" />
    <div class="mobile-cmdbar" role="region" :aria-label="t('主导航')">
      <button
        type="button"
        class="mobile-cmdbar__icon-btn"
        :class="{ 'is-active': open }"
        aria-haspopup="dialog"
        :aria-expanded="open"
        aria-controls="mobile-page-grid-sheet"
        :aria-label="gridButtonLabel"
        @click="emit('toggle')"
      >
        <LayoutGrid :size="20" aria-hidden="true" />
        <span v-if="hasWorkspaceBadge" class="mobile-cmdbar__badge" aria-hidden="true">{{
          workspaceBadgeText
        }}</span>
      </button>

      <button
        v-if="tab === 'overview'"
        type="button"
        class="mobile-cmdbar__cta"
        :class="
          overviewCta.variant === 'primary'
            ? 'mobile-cmdbar__cta--primary'
            : 'mobile-cmdbar__cta--secondary'
        "
        :disabled="busy"
        @click="overviewCta.action()"
      >
        <span class="mobile-cmdbar__cta-label">{{ overviewCta.label }}</span>
        <span v-if="overviewCta.count" class="mobile-cmdbar__count">{{ overviewCta.count }}</span>
      </button>

      <button
        v-else-if="tab === 'cards'"
        type="button"
        class="mobile-cmdbar__search"
        :aria-label="t('搜索卡片')"
        @click="focusCardSearch"
      >
        <Search :size="17" aria-hidden="true" />
        <span class="mobile-cmdbar__search-label">{{ t('搜索卡片') }}</span>
        <span v-if="cards.length" class="mobile-cmdbar__search-count">{{
          formattedCardCount
        }}</span>
      </button>

      <button
        v-else-if="tab === 'sources'"
        type="button"
        class="mobile-cmdbar__cta mobile-cmdbar__cta--primary"
        :disabled="busy"
        @click="handleSourcePrimary"
      >
        <BookOpen :size="17" aria-hidden="true" />
        <span class="mobile-cmdbar__cta-label">{{
          readyReading.length ? t('开始今日阅读') : t('收集材料')
        }}</span>
        <span v-if="readyReading.length" class="mobile-cmdbar__count">{{
          readyReading.length
        }}</span>
      </button>

      <button
        v-else-if="due.length > 0"
        type="button"
        class="mobile-cmdbar__cta mobile-cmdbar__cta--secondary"
        :disabled="busy"
        @click="startReview()"
      >
        <Layers :size="17" aria-hidden="true" />
        <span class="mobile-cmdbar__cta-label">{{ t('开始复习') }}</span>
        <span class="mobile-cmdbar__count">{{ due.length }}</span>
      </button>

      <button
        v-else
        type="button"
        class="mobile-cmdbar__cta mobile-cmdbar__cta--secondary"
        @click="navigate('overview')"
      >
        <Layers :size="17" aria-hidden="true" />
        <span class="mobile-cmdbar__cta-label">{{ t('学习概览') }}</span>
      </button>

      <button
        type="button"
        class="mobile-cmdbar__icon-btn"
        :class="{ 'mobile-cmdbar__icon-btn--accent': trailingActionKind !== 'undo' }"
        :disabled="trailingActionKind === 'undo' ? shortcutLocked : busy"
        :aria-label="
          trailingActionKind === 'source'
            ? t('收集材料')
            : trailingActionKind === 'undo'
              ? t('撤销')
              : t('添加卡片')
        "
        :title="
          trailingActionKind === 'source'
            ? t('收集材料')
            : trailingActionKind === 'undo'
              ? undoTitle
              : t('添加卡片')
        "
        @click="handleTrailingAction"
      >
        <Undo2 v-if="trailingActionKind === 'undo'" :size="20" aria-hidden="true" />
        <Plus v-else :size="22" aria-hidden="true" />
      </button>
    </div>
  </div>

  <Teleport to="body" :disabled="!teleport">
    <div
      v-if="open"
      class="mobile-sheet-scrim"
      data-mobile-sheet-scrim
      @pointerdown="onScrimPointerDown"
      @pointerup="onScrimPointerUp"
      @pointercancel="onScrimPointerCancel"
    >
      <div
        id="mobile-page-grid-sheet"
        class="mobile-sheet"
        data-app-modal-content
        role="dialog"
        aria-modal="true"
        :aria-label="t('主导航')"
      >
        <div class="mobile-sheet__grabber" aria-hidden="true" />
        <header class="mobile-sheet__header">
          <div class="mobile-sheet__brand">
            <span class="brand-mark">
              <Repeat2 :size="18" :stroke-width="2.4" aria-hidden="true" />
            </span>
            <span class="brand-name">repeaty<span class="brand-dot">.</span></span>
          </div>
          <button
            ref="closeButtonRef"
            type="button"
            class="mobile-sheet__close"
            :aria-label="t('关闭')"
            @click="emit('close')"
          >
            <X :size="20" aria-hidden="true" />
          </button>
        </header>

        <div class="mobile-sheet__body">
          <nav
            id="primary-navigation"
            class="main-nav mobile-page-grid-nav"
            :aria-label="t('主导航')"
          >
            <template v-if="hasCustomOrder">
              <div class="mobile-grid">
                <button
                  v-for="item in items"
                  :key="item.id"
                  type="button"
                  class="mobile-grid-tile"
                  :class="{
                    'is-active': item.selected,
                    'workspace-nav': item.id === 'workspace',
                    'plugin-nav-link': !!item.pluginId,
                    'sidebar-help': item.id === 'help',
                  }"
                  :aria-current="item.selected ? 'page' : undefined"
                  :aria-label="t(item.label)"
                  :aria-description="item.description ? t(item.description) : undefined"
                  :data-plugin-page="item.pluginId ? `${item.pluginId}/${item.pageId}` : undefined"
                  :data-navigation-id="item.id"
                  @click="selectNavigationItem(item)"
                >
                  <span v-if="usesPluginIcon(item)" class="plugin-nav-icon" aria-hidden="true">
                    <PluginNavigationIcon :component="item.icon" />
                  </span>
                  <component :is="itemIcon(item)" v-else :size="20" aria-hidden="true" />
                  <span class="mobile-grid-tile__label">{{ t(item.label) }}</span>
                  <span
                    v-if="item.id === 'workspace' && hasWorkspaceBadge"
                    class="mobile-grid-tile__badge mobile-grid-tile__badge--error"
                    aria-hidden="true"
                    >{{ workspaceBadgeText }}</span
                  >
                  <span
                    v-else-if="item.pluginId"
                    class="mobile-grid-tile__tag"
                    aria-hidden="true"
                    >{{ t('插件') }}</span
                  >
                </button>
              </div>
            </template>

            <template v-else>
              <section v-if="groupedItems.learning.length" class="mobile-grid-section">
                <p class="mobile-grid-heading">{{ t('学习') }}</p>
                <div class="mobile-grid">
                  <button
                    v-for="item in groupedItems.learning"
                    :key="item.id"
                    type="button"
                    class="mobile-grid-tile"
                    :class="{ 'is-active': item.selected }"
                    :aria-current="item.selected ? 'page' : undefined"
                    :aria-label="t(item.label)"
                    :aria-description="item.description ? t(item.description) : undefined"
                    :data-navigation-id="item.id"
                    @click="selectNavigationItem(item)"
                  >
                    <component :is="itemIcon(item)" :size="20" aria-hidden="true" />
                    <span class="mobile-grid-tile__label">{{ t(item.label) }}</span>
                  </button>
                </div>
              </section>

              <section v-if="groupedItems.management.length" class="mobile-grid-section">
                <p class="mobile-grid-heading">{{ managementHeading }}</p>
                <div class="mobile-grid">
                  <button
                    v-for="item in groupedItems.management"
                    :key="item.id"
                    type="button"
                    class="mobile-grid-tile"
                    :class="{
                      'is-active': item.selected,
                      'workspace-nav': item.id === 'workspace',
                      'plugin-nav-link': !!item.pluginId,
                    }"
                    :aria-current="item.selected ? 'page' : undefined"
                    :aria-label="t(item.label)"
                    :aria-description="item.description ? t(item.description) : undefined"
                    :data-plugin-page="
                      item.pluginId ? `${item.pluginId}/${item.pageId}` : undefined
                    "
                    :data-navigation-id="item.id"
                    @click="selectNavigationItem(item)"
                  >
                    <span v-if="usesPluginIcon(item)" class="plugin-nav-icon" aria-hidden="true">
                      <PluginNavigationIcon :component="item.icon" />
                    </span>
                    <component :is="itemIcon(item)" v-else :size="20" aria-hidden="true" />
                    <span class="mobile-grid-tile__label">{{ t(item.label) }}</span>
                    <span
                      v-if="item.id === 'workspace' && hasWorkspaceBadge"
                      class="mobile-grid-tile__badge mobile-grid-tile__badge--error"
                      aria-hidden="true"
                      >{{ workspaceBadgeText }}</span
                    >
                    <span
                      v-else-if="item.pluginId"
                      class="mobile-grid-tile__tag"
                      aria-hidden="true"
                      >{{ t('插件') }}</span
                    >
                  </button>
                </div>
              </section>

              <section v-if="groupedItems.utility.length" class="mobile-grid-section">
                <p class="mobile-grid-heading">{{ t('系统') }}</p>
                <div class="mobile-grid">
                  <button
                    v-for="item in groupedItems.utility"
                    :key="item.id"
                    type="button"
                    class="mobile-grid-tile"
                    :class="{
                      'is-active': item.selected,
                      'sidebar-help': item.id === 'help',
                    }"
                    :aria-current="item.selected ? 'page' : undefined"
                    :aria-label="t(item.label)"
                    :aria-description="item.description ? t(item.description) : undefined"
                    :data-navigation-id="item.id"
                    @click="selectNavigationItem(item)"
                  >
                    <component :is="itemIcon(item)" :size="20" aria-hidden="true" />
                    <span class="mobile-grid-tile__label">{{ t(item.label) }}</span>
                  </button>
                </div>
              </section>
            </template>
          </nav>

          <div class="mobile-sheet__quick-actions">
            <button
              type="button"
              class="mobile-quick-action"
              :disabled="shortcutLocked || !canUndoAction"
              :aria-label="t('撤销')"
              :title="undoTitle"
              @click="runQuickAction(undoLastAction)"
            >
              <Undo2 :size="17" aria-hidden="true" />
              <span>{{ t('撤销') }}</span>
            </button>

            <button
              type="button"
              class="mobile-quick-action"
              :disabled="shortcutLocked || !canRedoAction"
              :aria-label="t('重做')"
              :title="redoTitle"
              @click="runQuickAction(redoLastAction)"
            >
              <Redo2 :size="17" aria-hidden="true" />
              <span>{{ t('重做') }}</span>
            </button>

            <button
              v-if="logs"
              type="button"
              class="mobile-quick-action"
              :class="{ 'is-active': logs.open.value }"
              :aria-pressed="logs.open.value"
              :aria-label="
                logs.unreadErrors.value
                  ? t('{count} 条未读错误日志', { count: logs.unreadErrors.value })
                  : t('输出日志')
              "
              @click="openLogsFromSheet"
            >
              <Terminal :size="17" aria-hidden="true" />
              <span>{{ t('输出日志') }}</span>
              <span
                v-if="logs.unreadErrors.value"
                class="mobile-quick-action__badge"
                aria-hidden="true"
                >{{ logs.unreadErrors.value > 99 ? '99+' : logs.unreadErrors.value }}</span
              >
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.mobile-cmdbar-safe {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  height: calc(var(--safe-bottom, 0px) + 18px);
  background: var(--app-rail);
  z-index: calc(var(--z-dock, 40) - 1);
  pointer-events: none;
}

.mobile-cmdbar {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(var(--safe-bottom, 0px) + 10px);
  z-index: var(--z-dock, 40);
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: var(--mobile-cmdbar-h, 62px);
  padding: 7px;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--sheet-radius, 12px);
  background: var(--mobile-cmdbar-bg, var(--app-rail-vibrancy));
  -webkit-backdrop-filter: blur(24px);
  backdrop-filter: blur(24px);
  box-shadow: var(--shadow-popover);
}

.mobile-cmdbar__icon-btn {
  position: relative;
  width: var(--touch-min, 44px);
  height: var(--touch-min, 44px);
  flex-shrink: 0;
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

.mobile-cmdbar__icon-btn:hover:not(:disabled),
.mobile-cmdbar__icon-btn.is-active {
  background-color: var(--app-fill-subtle);
  color: var(--ui-text);
}

.mobile-cmdbar__icon-btn--accent {
  color: var(--ui-primary);
}

.mobile-cmdbar__icon-btn--accent:hover:not(:disabled) {
  background-color: var(--app-accent-tint);
  color: var(--ui-primary);
}

.mobile-cmdbar__icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.mobile-cmdbar__badge {
  position: absolute;
  top: 5px;
  right: 4px;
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

.mobile-cmdbar__cta {
  flex: 1;
  min-width: 0;
  min-height: 46px;
  padding: 0 14px;
  border-radius: 10px;
  border: 1px solid transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-family: var(--font-ui);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    border-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-cmdbar__cta--primary {
  background: var(--ui-primary);
  color: var(--ui-text-inverted);
  border-color: var(--ui-primary);
}

.mobile-cmdbar__cta--primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ui-primary) 88%, var(--ui-text));
}

.mobile-cmdbar__cta--secondary {
  background: var(--ui-bg);
  color: var(--ui-text);
  border-color: var(--ui-border-accented);
}

.mobile-cmdbar__cta--secondary:hover:not(:disabled) {
  background: var(--app-fill-hover);
}

.mobile-cmdbar__cta:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.mobile-cmdbar__cta-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.mobile-cmdbar__count {
  font-family: var(--font-mono);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

.mobile-cmdbar__search {
  flex: 1;
  min-width: 0;
  min-height: var(--touch-min, 44px);
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--ui-border-muted);
  background: var(--app-fill-subtle);
  color: var(--ui-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-ui);
  font-size: var(--font-size-body);
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    border-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-cmdbar__search:hover {
  background: var(--app-fill-hover);
  color: var(--ui-text);
}

.mobile-cmdbar__search-label {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-cmdbar__search-count {
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--app-text-tertiary, var(--ui-text-muted));
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.mobile-cmdbar__icon-btn:focus-visible,
.mobile-cmdbar__cta:focus-visible,
.mobile-cmdbar__search:focus-visible,
.mobile-sheet__close:focus-visible,
.mobile-grid-tile:focus-visible,
.mobile-quick-action:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}

/* Page Grid bottom sheet (teleported to body) */
.mobile-sheet-scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-sheet, 1000);
  background: var(--scrim);
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.mobile-sheet {
  width: 100%;
  max-width: 540px;
  max-height: calc(100dvh - var(--safe-top, 0px) - 24px);
  display: flex;
  flex-direction: column;
  background: var(--app-panel-mid);
  color: var(--ui-text);
  border-top: 1px solid var(--ui-border-accented);
  border-radius: var(--sheet-radius, 12px) var(--sheet-radius, 12px) 0 0;
  box-shadow: var(--shadow-modal);
  padding-bottom: calc(var(--safe-bottom, 0px) + 12px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.mobile-sheet__grabber {
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--app-text-tertiary, var(--ui-text-muted));
  margin: 8px auto 0;
  flex-shrink: 0;
}

.mobile-sheet__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 48px;
  padding: 4px 8px 4px 16px;
  flex-shrink: 0;
}

.mobile-sheet__brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-heading);
  font-size: var(--font-size-brand);
  font-weight: var(--font-weight-brand);
  letter-spacing: -1.2px;
  color: var(--ui-text);
}

.mobile-sheet__brand .brand-mark {
  width: 28px;
  height: 28px;
  margin-right: 0;
  border-radius: var(--radius-sm);
  background: var(--ui-primary);
  color: var(--ui-text-inverted);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.mobile-sheet__brand .brand-dot {
  color: var(--ui-primary);
}

.mobile-sheet__close {
  width: var(--touch-min, 44px);
  height: var(--touch-min, 44px);
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--ui-text-muted);
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-sheet__close:hover {
  background-color: var(--app-fill-subtle);
  color: var(--ui-text);
}

.mobile-sheet__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 16px 8px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.mobile-page-grid-nav {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 0;
}

.mobile-grid-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mobile-grid-heading {
  margin: 0;
  padding: 0 2px;
  font-family: var(--font-ui);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  color: var(--app-text-tertiary, var(--ui-text-muted));
}

.mobile-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.mobile-grid-tile {
  position: relative;
  min-height: 76px;
  padding: 10px 6px;
  border-radius: var(--sheet-radius, 12px);
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  color: var(--ui-text);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-align: center;
  font-family: var(--font-ui);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    border-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-grid-tile:hover {
  background-color: var(--app-fill-hover);
}

.mobile-grid-tile > svg {
  color: var(--ui-text-muted);
  flex-shrink: 0;
}

.mobile-grid-tile.is-active {
  border-color: var(--ui-primary);
  background: var(--app-accent-tint);
  color: var(--ui-primary);
  font-weight: var(--font-weight-semibold);
}

.mobile-grid-tile.is-active > svg {
  color: var(--ui-primary);
}

.mobile-grid-tile__label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.25;
}

.mobile-grid-tile__badge {
  position: absolute;
  top: 6px;
  right: 6px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--radius-xs);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  font-weight: var(--font-weight-bold, 700);
  line-height: 18px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.mobile-grid-tile__badge--error {
  background: var(--ui-error);
  color: var(--ui-text-inverted);
}

.mobile-grid-tile__tag {
  position: absolute;
  top: 6px;
  right: 6px;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--ui-border);
  background: var(--app-panel-mid);
  color: var(--app-text-tertiary, var(--ui-text-muted));
  font-size: 0.6875rem;
  font-weight: var(--font-weight-medium);
  line-height: 1.2;
}

.mobile-sheet__quick-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border-muted);
}

.mobile-quick-action {
  position: relative;
  min-height: var(--touch-min, 44px);
  padding: 0 8px;
  border-radius: 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  color: var(--ui-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-family: var(--font-ui);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--motion-base, 200ms) ease-out,
    border-color var(--motion-base, 200ms) ease-out,
    color var(--motion-base, 200ms) ease-out;
}

.mobile-quick-action:hover:not(:disabled) {
  background-color: var(--app-fill-hover);
}

.mobile-quick-action:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.mobile-quick-action.is-active {
  border-color: var(--ui-primary);
  background: var(--app-accent-tint);
  color: var(--ui-primary);
}

.mobile-quick-action__badge {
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
}
</style>
