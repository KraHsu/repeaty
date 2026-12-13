<script setup lang="ts">
import { matchesInputShortcut, useOptionalInputCommands } from '../input/controller'
import UModal from '@nuxt/ui/components/Modal.vue'
import UCard from '@nuxt/ui/components/Card.vue'
import UAlert from '@nuxt/ui/components/Alert.vue'
import { UiButton } from './ui'
import { t } from '../i18n'

import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, useSlots } from 'vue'
import { X } from '@lucide/vue'
import { isTextEditing } from '../shortcuts'

export type AppModalSize = 'sm' | 'md' | 'lg' | 'xl'
export type AppModalCloseSource = 'escape' | 'close-button' | 'outside' | 'cancel'

defineOptions({ name: 'AppModal' })
const props = withDefaults(
  defineProps<{
    title: string
    /** 420 / 560 / 760 / 1080px. Omitted keeps the 640px compatibility width. */
    size?: AppModalSize
    /** Backward-compatible alias for `size="xl"`. */
    wide?: boolean
    /** Confirmations use `alertdialog`; initial focus lands on the footer's first (Cancel) button. */
    role?: 'dialog' | 'alertdialog'
    /** Unsaved changes: Esc, the X button, backdrop clicks and `requestClose()` ask before discarding. */
    dirty?: boolean
    /** Full-bleed editors pass `false` and own their padding and scrolling. */
    bodyPadding?: boolean
    busy?: boolean
    error?: string
    preventOutsideClose?: boolean
  }>(),
  { role: 'dialog', bodyPadding: true },
)
const emit = defineEmits<{ close: []; outsideAttempt: [] }>()
const slots = useSlots()
const panel = ref<HTMLElement>()
const resolvedSize = computed<AppModalSize | undefined>(
  () => props.size ?? (props.wide ? 'xl' : undefined),
)
const hasFooter = computed(() => Boolean(slots.footer || slots['footer-start']))
// AppModal is controlled by its parent rather than a DialogTrigger. Reka's
// default close handler only restores a registered trigger, so retain the
// actual opener for editors and nested application dialogs.
function modalOpener() {
  let element = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
  const visited = new Set<HTMLElement>()
  // Menu items disappear when selection opens an editor. Restore the menu's
  // surviving trigger (also walking out of submenus), rather than that item.
  while (element && !visited.has(element)) {
    visited.add(element)
    const menu = element.closest('[role="menu"]')
    if (!menu?.id) break
    const trigger = [...document.querySelectorAll<HTMLElement>('[aria-controls]')].find(
      (candidate) => candidate.getAttribute('aria-controls')?.split(/\s+/).includes(menu.id),
    )
    if (!trigger) break
    element = trigger
  }
  return element
}
const opener = modalOpener()
function restoreFocus(event: Event) {
  event.preventDefault()
  void nextTick(() => {
    if (opener?.isConnected) opener.focus({ preventScroll: true })
  })
}
const focusableSelector =
  'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])'
function openAutoFocus(event: Event) {
  if (props.role !== 'alertdialog') return
  // Destructive confirmations start on the safe choice (Cancel), never on the
  // danger button or the window-style close control.
  const safe =
    panel.value?.querySelector<HTMLElement>('[data-modal-initial-focus]') ??
    panel.value?.querySelector<HTMLElement>('.app-modal-footer-end button:not(:disabled)')
  if (!safe) return
  event.preventDefault()
  safe.focus({ preventScroll: true })
}

// Unsaved-changes guard shared by every close path.
const discardOpen = shallowRef(false)
function requestClose(source: AppModalCloseSource = 'cancel') {
  outsidePointer = undefined
  if (props.busy || discardOpen.value) return
  if (source === 'outside' && props.preventOutsideClose) {
    signalProtected()
    emit('outsideAttempt')
    return
  }
  if (props.dirty) {
    discardOpen.value = true
    return
  }
  emit('close')
}
function keepEditing() {
  discardOpen.value = false
}
function discardChanges() {
  discardOpen.value = false
  emit('close')
}
defineExpose({ requestClose })

// Protected modals acknowledge a backdrop click with a short shake (zeroed by
// reduced motion) and return focus to the first field when it left the sheet.
const shaking = shallowRef(false)
let shakeTimer: ReturnType<typeof setTimeout> | undefined
function signalProtected() {
  shaking.value = false
  if (shakeTimer) clearTimeout(shakeTimer)
  void nextTick(() => {
    shaking.value = true
    shakeTimer = setTimeout(() => {
      shaking.value = false
      shakeTimer = undefined
    }, 360)
  })
  const root = panel.value
  if (!root || root.contains(document.activeElement)) return
  root
    .querySelector<HTMLElement>(`.app-modal-body :is(${focusableSelector})`)
    ?.focus({ preventScroll: true })
}
onBeforeUnmount(() => {
  if (shakeTimer) clearTimeout(shakeTimer)
})

let outsidePointer: number | undefined
function outside(event: PointerEvent) {
  const layer = panel.value?.closest('[data-app-modal-content]')
  const bounds = panel.value?.getBoundingClientRect()
  return (
    event.target === layer &&
    bounds &&
    (event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom)
  )
}
function pointerDown(event: PointerEvent) {
  outsidePointer =
    !props.busy && event.isPrimary && event.button === 0 && outside(event)
      ? event.pointerId
      : undefined
}
function pointerUp(event: PointerEvent) {
  const matched = outsidePointer === event.pointerId && outside(event)
  outsidePointer = undefined
  if (!matched || props.busy) return
  requestClose('outside')
}
function cancelPointer() {
  outsidePointer = undefined
}
const inputCommands = useOptionalInputCommands()
function submitButton(form: HTMLFormElement) {
  // Pinned footers live outside the <form>; their submit button associates via
  // the `form` attribute, so look at both the form and the footer.
  const inside = form.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])')
  if (inside) return inside
  if (!form.id) return null
  return (
    [
      ...(panel.value?.querySelectorAll<HTMLButtonElement>('button[type="submit"][form]') ?? []),
    ].find((button) => button.getAttribute('form') === form.id) ?? null
  )
}
function keydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.keyCode === 229 ||
    !matchesInputShortcut(inputCommands, 'editor.save', event) ||
    props.busy ||
    discardOpen.value
  )
    return
  // Only forms get the save shortcut. Destructive confirmations still require
  // their explicit button, and a nested editor can handle the chord first.
  const form = panel.value?.querySelector('form')
  if (!form || (isTextEditing(event) && event.target instanceof HTMLSelectElement)) return
  if (
    event
      .composedPath()
      .some(
        (target) =>
          target instanceof HTMLElement && target.matches('[role="combobox"], [role="listbox"]'),
      )
  )
    return
  const submit = submitButton(form)
  if (submit?.disabled) return
  event.preventDefault()
  if (submit && !form.contains(submit)) form.requestSubmit(submit)
  else form.requestSubmit()
}
// Several modals can coexist (editor over history); a fixed id would point every
// aria-labelledby at the first heading in the document.
const titleId = `${useId()}-title`
function escape(event: KeyboardEvent) {
  event.preventDefault()
  event.stopPropagation()
  outsidePointer = undefined
  if (!props.busy && !event.isComposing && event.keyCode !== 229) requestClose('escape')
}
const modalContent = computed(() => ({
  'data-app-modal-content': '',
  role: props.role,
  'aria-labelledby': titleId,
  'aria-modal': true,
  onPointerdown: pointerDown,
  onPointerup: pointerUp,
  onPointercancel: cancelPointer,
  onKeydown: keydown,
  onEscapeKeyDown: escape,
  onOpenAutoFocus: openAutoFocus,
  onCloseAutoFocus: restoreFocus,
}))
</script>

<template>
  <UModal
    :open="true"
    :close="false"
    :dismissible="false"
    :transition="false"
    fullscreen
    :content="modalContent"
    :ui="{ content: 'app-modal-layer', overlay: 'app-modal-overlay' }"
  >
    <template #content>
      <div
        ref="panel"
        class="app-modal-panel"
        :class="[
          resolvedSize && `app-modal-panel-${resolvedSize}`,
          {
            'app-modal-panel-wide': resolvedSize === 'xl',
            'app-modal-panel-shake': shaking,
            'app-modal-panel-flush': !bodyPadding,
          },
        ]"
        :data-size="resolvedSize"
      >
        <UCard
          class="modal-content"
          :ui="{
            root: 'divide-y-0 ring-0',
            header: 'app-modal-header-slot p-0 sm:px-0',
            body: bodyPadding
              ? 'app-modal-body p-0 sm:p-0'
              : 'app-modal-body app-modal-body-flush p-0 sm:p-0',
            footer: 'app-modal-footer-slot p-0 sm:px-0',
          }"
        >
          <template #header>
            <div class="app-modal-grabber" aria-hidden="true" />
            <header class="modal-header">
              <h2 :id="titleId">{{ title }}</h2>
              <UiButton
                variant="ghost"
                icon
                class="app-modal-close"
                :aria-label="t('关闭弹窗')"
                :disabled="busy"
                @click="requestClose('close-button')"
              >
                <X :size="18" />
              </UiButton>
            </header>
          </template>
          <UAlert
            v-if="error"
            class="import-warning"
            role="alert"
            color="error"
            :description="error"
          />
          <slot />
          <template v-if="hasFooter" #footer>
            <div class="app-modal-footer">
              <div v-if="$slots['footer-start']" class="app-modal-footer-start">
                <slot name="footer-start" :request-close="requestClose" />
              </div>
              <div class="app-modal-footer-end">
                <slot name="footer" :request-close="requestClose" />
              </div>
            </div>
          </template>
        </UCard>
      </div>
      <AppModal
        v-if="discardOpen"
        :title="t('放弃未保存的修改？')"
        size="sm"
        role="alertdialog"
        @close="keepEditing"
      >
        <p class="confirmation-text">{{ t('关闭后，本次修改将不会保存。') }}</p>
        <template #footer>
          <UiButton variant="secondary" type="button" data-modal-initial-focus @click="keepEditing">
            {{ t('继续编辑') }}
          </UiButton>
          <UiButton variant="danger" type="button" @click="discardChanges">
            {{ t('放弃修改') }}
          </UiButton>
        </template>
      </AppModal>
    </template>
  </UModal>
</template>

<style>
/* A native top-layer dialog opened by external code owns its pointer scope,
   even while Reka locks pointer events on the surrounding document body. */
dialog:modal {
  pointer-events: auto;
}
.app-modal-layer {
  z-index: 1000;
  display: flex;
  flex-direction: row;
  align-items: safe center;
  justify-content: center;
  overflow-y: auto;
  padding: 1rem;
  background: transparent;
  box-shadow: none;
  transform: none;
}
/* Overlays darken the window (D2); no elevated white haze. */
.app-modal-overlay {
  z-index: 1000;
  background: var(--scrim);
}
body:has(.desktop-window) .app-modal-layer {
  top: var(--desktop-titlebar-height, 36px);
  height: calc(100dvh - var(--desktop-titlebar-height, 36px));
}
.app-modal-panel {
  width: min(640px, 100%);
  max-height: calc(100dvh - 2rem);
  min-width: 0;
  flex-shrink: 0;
}
body:has(.desktop-window) .app-modal-layer .app-modal-panel {
  max-height: calc(100dvh - var(--desktop-titlebar-height, 36px) - 2rem);
}
.app-modal-panel-sm {
  width: min(420px, 100%);
}
.app-modal-panel-md {
  width: min(560px, 100%);
}
.app-modal-panel-lg {
  width: min(760px, 100%);
}
.app-modal-panel-xl,
.app-modal-panel-wide {
  width: min(1080px, 100%);
}
.app-modal-panel .modal-content {
  padding: 0;
  display: flex;
  flex-direction: column;
  max-height: inherit;
  overflow: hidden;
  /* Transparent hairline stays visible in forced-colors mode; the shadow ring
     draws the 0.5px outline everywhere else. */
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--app-modal-surface);
  box-shadow: var(--shadow-modal);
  --tw-ring-shadow: 0 0 #0000;
}
.app-modal-panel .modal-content > [data-slot='header'],
.app-modal-panel .modal-content > [data-slot='footer'] {
  flex: 0 0 auto;
}
/* macOS sheet header: same surface as the body, no gray band or divider. */
.app-modal-panel .modal-content > [data-slot='header'] {
  padding: 18px 14px 10px 20px;
  background: transparent;
  border: 0;
}
.app-modal-body {
  --app-modal-pad-x: 20px;
  --app-modal-pad-bottom: 20px;
  min-height: 0;
  overflow-y: auto;
  padding: 4px var(--app-modal-pad-x) var(--app-modal-pad-bottom);
}
/* Host-owned pinned action row for forms rendered by child components that
   cannot hoist their buttons into #footer. Business components only add the
   class; the host keeps its geometry in sync with the body padding. */
.app-modal-body .app-modal-actions {
  position: sticky;
  bottom: calc(-1 * var(--app-modal-pad-bottom));
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin: 20px calc(-1 * var(--app-modal-pad-x)) calc(-1 * var(--app-modal-pad-bottom));
  padding: 12px var(--app-modal-pad-x);
  border-top: 1px solid var(--app-soft-line);
  background: var(--app-modal-surface);
  box-shadow: none;
}
.app-modal-body-flush,
.app-modal-body:has(> .note-editor) {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
}
.app-modal-body > .note-editor {
  flex: 1;
}
/* Pinned action bar: hairline divider, quiet secondary/destructive start,
   Cancel + primary at the end. */
.app-modal-panel .modal-content > [data-slot='footer'] {
  padding: 12px 20px;
  border-top: 1px solid var(--app-soft-line);
  background: transparent;
}
.app-modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
.app-modal-footer-start {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-right: auto;
  min-width: 0;
}
.app-modal-footer-end {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  margin-left: auto;
}
.app-modal-grabber {
  display: none;
}
.app-modal-panel .modal-header {
  margin: 0;
  gap: 12px;
}
/* Modal titles are chrome: crisp 17px / 600 sans, not the page serif. */
.app-modal-panel .modal-header h2 {
  margin: 0;
  min-width: 0;
  font-family: var(--font-ui);
  font-size: var(--font-size-section);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-heading);
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.app-modal-panel .app-modal-close {
  flex-shrink: 0;
  color: var(--ui-text-muted);
}
.app-modal-panel .app-modal-close:hover {
  color: var(--ui-text);
}
@keyframes app-modal-shake {
  0%,
  100% {
    transform: translateX(0);
  }
  20%,
  60% {
    transform: translateX(-6px);
  }
  40%,
  80% {
    transform: translateX(6px);
  }
}
.app-modal-panel-shake {
  animation: app-modal-shake calc(320ms * var(--motion-scale, 1)) ease-in-out;
}
@media (prefers-reduced-motion: reduce) {
  .app-modal-panel-shake {
    animation: none;
  }
}
/* Apple bottom sheet presentation on <= 720px non-desktop only.
   Desktop (> 720px) and narrow desktop (.desktop-window at 500x400) remain centered dialogs. */
@media (max-width: 720px) {
  body:not(:has(.app-layout.desktop-window)) .app-modal-layer {
    align-items: flex-end;
    justify-content: center;
    padding: calc(var(--safe-top, env(safe-area-inset-top, 0px)) + 10px) 0 0;
    overflow: hidden;
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-panel {
    width: 100%;
    max-width: 100%;
    max-height: calc(100dvh - var(--safe-top, env(safe-area-inset-top, 0px)) - 10px);
    display: flex;
    flex-direction: column;
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-panel:has(.note-editor) {
    height: calc(100dvh - var(--safe-top, env(safe-area-inset-top, 0px)) - 10px);
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-panel .modal-content {
    width: 100%;
    flex: 1 1 auto;
    min-height: 0;
    border: 0;
    border-top: 1px solid var(--ui-border-accented);
    border-radius: var(--sheet-radius, 12px) var(--sheet-radius, 12px) 0 0;
    background: var(--app-modal-surface);
    box-shadow: var(--shadow-modal);
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-grabber {
    display: block;
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--ui-text-muted);
    opacity: 0.45;
    margin: 2px auto 6px;
    flex: none;
  }
  body:not(:has(.app-layout.desktop-window))
    .app-modal-panel
    .modal-content
    > [data-slot='header'] {
    padding: 6px 12px 6px;
    background: transparent;
    border-bottom: 1px solid var(--app-soft-line);
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-panel .modal-header {
    min-height: 44px;
    gap: 10px;
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-panel .modal-header .ui-button {
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-body {
    --app-modal-pad-x: 16px;
    --app-modal-pad-bottom: calc(16px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
    overscroll-behavior: contain;
    padding: 14px var(--app-modal-pad-x) var(--app-modal-pad-bottom);
  }
  body:not(:has(.app-layout.desktop-window)) .app-modal-body-flush,
  body:not(:has(.app-layout.desktop-window)) .app-modal-body:has(> .note-editor) {
    flex: 1 1 auto;
    padding: 0;
  }
  body:not(:has(.app-layout.desktop-window))
    .app-modal-panel
    .modal-content
    > [data-slot='footer'] {
    padding: 12px 16px calc(12px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}
</style>
