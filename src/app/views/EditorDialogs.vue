<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { ChevronRight, Info } from '@lucide/vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import USlider from '@nuxt/ui/components/Slider.vue'
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'
import { UiInput, UiTextarea, UiButton, UiCollapsible, UiSelect } from '../../components/ui'
import { t } from '../../i18n'
import AppModal from '../../components/AppModal.vue'
import NoteEditor from '../../components/NoteEditor.vue'
import { studySettings } from '../../core/study-settings'
import {
  parseStudyPriority,
  studyPriorityDescription,
  studyPriorityOptions,
  studyPrioritySelectValue,
} from '../../components/study-priority'
import ImportNotes from '../../components/ImportNotes.vue'
import { colors } from '../../core/model'
import { useApplication } from '../context'

type DeckColor = (typeof colors)[number]

const noteEditor = useTemplateRef<InstanceType<typeof NoteEditor>>('noteEditor')
const {
  workspace,
  library,
  busy,
  selectedDeck,
  modal,
  modalError,
  editingId,
  sourceDraft,
  deckForm,
  retentionPercent,
  editingNote,
  editingDeck,
  confirmation,
  saveDeck,
  saveCard,
  deckDeleteMessage,
  deleteEditingDeck,
  confirmAction,
  importNotes,
  importAnki,
} = useApplication()
function dialogError(context: string) {
  const message = modalError?.(context)
  return message ? t(message) : undefined
}
const formId = `${useId()}-deck-form`
const deckRulesOpen = shallowRef(false)
// Delete is a stacked alertdialog: the deck sheet (and any unsaved edits)
// stays mounted underneath, and cancelling returns to it unchanged.
const deckDeleteOpen = shallowRef(false)
const deckBaseline = shallowRef('')
const deckSnapshot = () => JSON.stringify(deckForm)
watch(
  [() => modal?.value, () => editingId?.value],
  ([activeModal, id]) => {
    if (activeModal !== 'deck') return
    deckRulesOpen.value = Boolean(id)
    deckDeleteOpen.value = false
    deckBaseline.value = deckSnapshot()
  },
  { immediate: true },
)
const deckDirty = computed(() => modal?.value === 'deck' && deckSnapshot() !== deckBaseline.value)
const deckRulesSummary = computed(() =>
  t('每日 {newLimit} 新卡 · {reviewLimit} 复习 · 保留率 {retention}%', {
    newLimit: deckForm.newLimit,
    reviewLimit: deckForm.reviewLimit,
    retention: retentionPercent.value,
  }),
)
const colorLabels = computed<Record<DeckColor, string>>(() => ({
  sage: t('鼠尾草绿'),
  sand: t('暖沙色'),
  lavender: t('薰衣草紫'),
  blue: t('雾蓝色'),
  rose: t('蔷薇粉'),
}))
// Roving radio group: one tab stop, arrow keys move and select (WAI-ARIA radio pattern).
const swatchGroup = useTemplateRef<HTMLElement>('swatchGroup')
function chooseColor(value: DeckColor, focus = false) {
  deckForm.color = value
  if (!focus) return
  void nextTick(() =>
    swatchGroup.value?.querySelector<HTMLElement>(`[role="radio"][value="${value}"]`)?.focus(),
  )
}
function swatchKeydown(event: KeyboardEvent) {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0
  if (!step) return
  event.preventDefault()
  const index = Math.max(0, colors.indexOf(deckForm.color))
  chooseColor(colors[(index + step + colors.length) % colors.length]!, true)
}
const priorityInherited = computed(() => studySettings(library.value).defaultPriority)
const priorityOptions = computed(() => studyPriorityOptions(priorityInherited.value))
const priorityDescription = computed(() => studyPriorityDescription(t('默认学习优先级')))
const priorityValue = computed({
  get: () => studyPrioritySelectValue(deckForm.studyPriority),
  set: (value: string) => {
    deckForm.studyPriority = parseStudyPriority(value)
  },
})
const numberUi = { base: 'text-right tabular-nums' }
const numberFormat = { useGrouping: false, maximumFractionDigits: 0 }

const deckDeletePrompt = computed(() =>
  editingDeck.value && deckDeleteMessage ? t(deckDeleteMessage(editingDeck.value)) : '',
)
async function confirmDeckDelete() {
  if (!deleteEditingDeck) return
  if (await deleteEditingDeck()) deckDeleteOpen.value = false
}
function closeDeck() {
  deckDeleteOpen.value = false
  modal.value = null
}
</script>
<template>
  <AppModal
    v-if="modal === 'deck'"
    :error="dialogError('modal:deck')"
    :title="editingId ? t('编辑卡组') : t('创建卡组')"
    size="md"
    :busy="busy"
    :dirty="deckDirty"
    @close="closeDeck"
  >
    <form :id="formId" class="sheet-form deck-sheet" @submit.prevent="saveDeck">
      <section class="sheet-section">
        <div class="sheet-group">
          <div class="sheet-row sheet-row-fill">
            <label class="sheet-row-label" for="deck-name">{{ t('名称') }}</label>
            <div class="sheet-row-control">
              <UiInput
                id="deck-name"
                v-model.trim="deckForm.name"
                :aria-label="t('卡组名称')"
                autofocus
                required
                maxlength="80"
                :disabled="busy"
                :placeholder="t('例如：英语词汇、计算机基础…')"
              />
            </div>
          </div>
          <div class="sheet-row sheet-row-fill sheet-row-top">
            <label class="sheet-row-label" for="deck-description">{{ t('描述') }}</label>
            <div class="sheet-row-control">
              <UiTextarea
                id="deck-description"
                v-model.trim="deckForm.description"
                maxlength="300"
                rows="1"
                autoresize
                :maxrows="4"
                :disabled="busy"
                :placeholder="t('卡组内容或用途（可选）')"
              />
            </div>
          </div>
          <div class="sheet-row sheet-row-fill">
            <span :id="`${formId}-color`" class="sheet-row-label">{{ t('颜色') }}</span>
            <div class="sheet-row-control">
              <div
                ref="swatchGroup"
                class="deck-swatches"
                role="radiogroup"
                :aria-labelledby="`${formId}-color`"
                @keydown="swatchKeydown"
              >
                <button
                  v-for="value in colors"
                  :key="value"
                  type="button"
                  role="radio"
                  class="deck-swatch"
                  :data-deck-color="value"
                  :value="value"
                  :aria-checked="deckForm.color === value"
                  :aria-label="colorLabels[value]"
                  :title="colorLabels[value]"
                  :tabindex="deckForm.color === value ? 0 : -1"
                  :disabled="busy"
                  @click="chooseColor(value)"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <UiCollapsible
        v-model:open="deckRulesOpen"
        :unmount-on-hide="false"
        class="deck-rules-collapsible"
      >
        <template #default="{ open }">
          <button type="button" class="deck-rules-trigger" :aria-expanded="open">
            <ChevronRight
              :size="14"
              class="deck-rules-chevron"
              :class="{ 'is-open': open }"
              aria-hidden="true"
            />
            <span class="deck-rules-trigger-title">{{ t('学习规则') }}</span>
            <span v-if="!open" class="deck-rules-summary">{{ deckRulesSummary }}</span>
          </button>
        </template>
        <template #content>
          <div class="deck-rules-body">
            <section class="sheet-section" :aria-labelledby="`${formId}-limits`">
              <h3 :id="`${formId}-limits`" class="sheet-group-title">{{ t('每日上限') }}</h3>
              <div class="sheet-group">
                <div class="sheet-row">
                  <label :id="`${formId}-new`" class="sheet-row-label" for="new-limit">
                    {{ t('新卡片') }}
                  </label>
                  <div class="sheet-row-control">
                    <UInputNumber
                      id="new-limit"
                      v-model="deckForm.newLimit"
                      :aria-labelledby="`${formId}-limits ${formId}-new`"
                      class="sheet-number"
                      orientation="vertical"
                      :min="0"
                      :max="9999"
                      :step="1"
                      :format-options="numberFormat"
                      :ui="numberUi"
                      :disabled="busy"
                      required
                    />
                  </div>
                </div>
                <div class="sheet-row">
                  <label :id="`${formId}-review`" class="sheet-row-label" for="review-limit">
                    {{ t('复习') }}
                  </label>
                  <div class="sheet-row-control">
                    <UInputNumber
                      id="review-limit"
                      v-model="deckForm.reviewLimit"
                      :aria-labelledby="`${formId}-limits ${formId}-review`"
                      class="sheet-number"
                      orientation="vertical"
                      :min="0"
                      :max="9999"
                      :step="1"
                      :format-options="numberFormat"
                      :ui="numberUi"
                      :disabled="busy"
                      required
                    />
                  </div>
                </div>
              </div>
              <p class="sheet-group-footnote">
                {{ t('按本机日期重置；设为 0 则不安排。学习和重学步骤不受限。') }}
              </p>
            </section>
            <section class="sheet-section" :aria-labelledby="`${formId}-behavior`">
              <h3 :id="`${formId}-behavior`" class="sheet-group-title">{{ t('复习行为') }}</h3>
              <div class="sheet-group">
                <div class="sheet-row">
                  <span :id="`${formId}-retention`" class="sheet-row-label">
                    {{ t('目标记忆保留率') }}
                  </span>
                  <div class="sheet-row-control deck-retention">
                    <USlider
                      id="retention"
                      v-model="retentionPercent"
                      class="deck-retention-slider"
                      :min="70"
                      :max="97"
                      :step="1"
                      :disabled="busy"
                      :aria-labelledby="`${formId}-retention`"
                      :aria-valuetext="`${retentionPercent}%`"
                    />
                    <output class="sheet-value" for="retention">{{ retentionPercent }}%</output>
                  </div>
                </div>
                <div class="sheet-row">
                  <div class="sheet-row-label">
                    <label for="deck-study-priority">{{ t('学习优先级') }}</label>
                    <span
                      :id="`${formId}-priority-info`"
                      class="sheet-row-info"
                      role="img"
                      :aria-label="priorityDescription"
                      :title="priorityDescription"
                    >
                      <Info :size="13" aria-hidden="true" />
                    </span>
                  </div>
                  <div class="sheet-row-control">
                    <UiSelect
                      id="deck-study-priority"
                      v-model="priorityValue"
                      class="deck-priority-select"
                      :items="priorityOptions"
                      :disabled="busy"
                      :aria-describedby="`${formId}-priority-info`"
                    />
                  </div>
                </div>
                <div class="sheet-row">
                  <label class="sheet-row-label" for="deck-bury-siblings">
                    {{ t('同笔记其他卡片暂缓至明天') }}
                  </label>
                  <div class="sheet-row-control">
                    <USwitch
                      id="deck-bury-siblings"
                      v-model="deckForm.burySiblings"
                      :disabled="busy"
                    />
                  </div>
                </div>
                <div class="sheet-row">
                  <div class="sheet-row-label">
                    <label for="leech-threshold">{{ t('顽固卡遗忘阈值') }}</label>
                    <span
                      :id="`${formId}-leech-info`"
                      class="sheet-row-info"
                      role="img"
                      :aria-label="t('复习时遗忘达到指定次数，会标记为顽固卡；设为 0 关闭。')"
                      :title="t('复习时遗忘达到指定次数，会标记为顽固卡；设为 0 关闭。')"
                    >
                      <Info :size="13" aria-hidden="true" />
                    </span>
                  </div>
                  <div class="sheet-row-control">
                    <UInputNumber
                      id="leech-threshold"
                      v-model="deckForm.leechThreshold"
                      :aria-describedby="`${formId}-leech-info`"
                      class="sheet-number"
                      orientation="vertical"
                      :min="0"
                      :max="100"
                      :step="1"
                      :format-options="numberFormat"
                      :ui="numberUi"
                      :disabled="busy"
                      required
                    />
                  </div>
                </div>
              </div>
              <p class="sheet-group-footnote">
                {{ t('保留率越高复习越频繁，修改仅影响之后的评分。') }}
              </p>
            </section>
          </div>
        </template>
      </UiCollapsible>
    </form>
    <AppModal
      v-if="deckDeleteOpen && editingDeck"
      :title="t('删除卡组「{name}」？', { name: editingDeck.name })"
      size="sm"
      role="alertdialog"
      :busy="busy"
      :error="dialogError('modal:deckDelete')"
      @close="deckDeleteOpen = false"
    >
      <p class="confirmation-text">{{ deckDeletePrompt }}</p>
      <template #footer>
        <UiButton
          variant="secondary"
          type="button"
          data-modal-initial-focus
          :disabled="busy"
          @click="deckDeleteOpen = false"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton
          variant="danger"
          type="button"
          class="deck-delete-confirm"
          :disabled="busy"
          @click="confirmDeckDelete"
        >
          {{ t('删除卡组') }}
        </UiButton>
      </template>
    </AppModal>
    <template v-if="editingDeck && deleteEditingDeck" #footer-start>
      <UiButton
        variant="ghost"
        type="button"
        class="deck-delete-action"
        :disabled="busy"
        @click="deckDeleteOpen = true"
      >
        {{ t('删除卡组…') }}
      </UiButton>
    </template>
    <template #footer="{ requestClose }">
      <UiButton
        variant="secondary"
        type="button"
        class="deck-cancel-action"
        :disabled="busy"
        @click="requestClose('cancel')"
      >
        {{ t('取消') }}
      </UiButton>
      <UiButton
        variant="primary"
        type="submit"
        class="deck-save-action"
        :form="formId"
        :aria-label="busy ? undefined : t('保存卡组')"
        :disabled="busy"
        aria-keyshortcuts="Control+Enter Meta+Enter"
      >
        {{ busy ? t('保存中…') : t('保存') }}
      </UiButton>
    </template>
  </AppModal>
  <AppModal
    v-if="modal === 'card'"
    :error="dialogError('modal:card')"
    size="xl"
    prevent-outside-close
    :body-padding="false"
    :title="editingId ? t('编辑卡片') : t('添加卡片')"
    :busy="busy"
    @close="noteEditor ? noteEditor.requestClose('close-button') : (modal = null)"
    ><NoteEditor
      ref="noteEditor"
      :library="library"
      :note="editingNote"
      :initial="sourceDraft"
      :deck-id="selectedDeck || undefined"
      :busy="busy"
      :get-media="workspace.getMedia"
      :submit="saveCard"
      @close="modal = null"
  /></AppModal>
  <AppModal
    v-if="modal === 'bulkImport'"
    :key="workspace.scope.value"
    size="xl"
    :title="t('批量导入笔记')"
    :busy="busy"
    :error="dialogError('modal:bulkImport')"
    @close="modal = null"
    ><ImportNotes
      :library="library"
      :deck-id="selectedDeck"
      :busy="busy"
      :import-anki="importAnki"
      :preview-anki="workspace.previewAnki"
      :get-media="workspace.getMedia"
      :workspace-scope="workspace.scope.value"
      @import="importNotes"
      @close="modal = null"
  /></AppModal>
  <AppModal
    v-if="modal === 'confirm' && confirmation"
    :error="dialogError('modal:confirm')"
    :title="t(confirmation.title)"
    size="sm"
    role="alertdialog"
    :busy="busy"
    @close="modal = null"
  >
    <p class="confirmation-text">{{ t(confirmation.message) }}</p>
    <template #footer>
      <UiButton variant="secondary" type="button" :disabled="busy" @click="modal = null">
        {{ t('取消') }}
      </UiButton>
      <UiButton
        :variant="confirmation.confirmVariant ?? 'danger'"
        type="button"
        :disabled="busy"
        @click="confirmAction"
      >
        {{ t(confirmation.confirmLabel ?? '确认删除') }}
      </UiButton>
    </template>
  </AppModal>
</template>

<style scoped>
.deck-sheet {
  gap: 16px;
}
.deck-swatches {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-block: 2px;
}
.deck-swatch {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--deck-swatch);
  box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.12);
  cursor: pointer;
  transition: box-shadow var(--motion-fast, 200ms) ease-out;
}
.deck-swatch[aria-checked='true'] {
  box-shadow:
    0 0 0 2px var(--app-sheet-group-bg),
    0 0 0 4px var(--ui-primary);
}
.deck-swatch:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 4px;
}
.deck-swatch:disabled {
  cursor: default;
  opacity: 0.6;
}
.deck-rules-collapsible {
  display: grid;
  gap: 10px;
}
.deck-rules-trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 28px;
  padding: 2px 12px 2px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ui-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.deck-rules-trigger:hover {
  background: var(--app-fill-subtle);
}
.deck-rules-trigger:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 1px;
}
.deck-rules-chevron {
  flex-shrink: 0;
  color: var(--ui-text-muted);
  transition: transform var(--motion-fast, 200ms) ease-out;
}
.deck-rules-chevron.is-open {
  transform: rotate(90deg);
}
.deck-rules-trigger-title {
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-semibold);
}
.deck-rules-summary {
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-caption);
  color: var(--app-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.deck-rules-body {
  display: grid;
  gap: 16px;
}
.deck-retention {
  flex: 0 1 15rem;
  gap: 12px;
  min-width: 0;
}
.deck-retention-slider {
  flex: 1 1 auto;
  min-width: 7rem;
  padding-inline: 8px;
}
.deck-retention .sheet-value {
  flex: 0 0 3.5ch;
}
.deck-priority-select {
  width: 11rem;
}
.deck-delete-action {
  color: var(--ui-error);
}
.deck-delete-action:not(:disabled):hover {
  color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 10%, transparent);
}
</style>
