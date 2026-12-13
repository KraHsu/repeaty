<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useNotifications } from '../notifications'
import { useOptionalLogs } from '../logs'
import { popupEnabled } from '../preferences'
import NotificationToast from './NotificationToast.vue'
import NotificationModal from './NotificationModal.vue'

const props = withDefaults(
  defineProps<{
    teleport?: boolean
    bottomOffset?: number
  }>(),
  {
    teleport: false,
    bottomOffset: 0,
  },
)

const { notifications, dismissNotification } = useNotifications()
const logs = useOptionalLogs()
const centerRef = ref<HTMLDivElement>()

const activeModal = computed(() =>
  notifications.value.find((entry) => entry.mode === 'modal' && popupEnabled(entry.level)),
)
const floating = computed(() =>
  notifications.value.filter((entry) => entry.mode === 'toast' && popupEnabled(entry.level)),
)
const inline = computed(() => notifications.value.filter((entry) => !popupEnabled(entry.level)))

const centerStyle = computed(() =>
  props.bottomOffset > 0 ? { '--log-panel-offset': `${props.bottomOffset}px` } : undefined,
)

function exposeCenter() {
  const el = centerRef.value
  if (!el || !floating.value.length) return
  if (el.hasAttribute('aria-hidden')) el.removeAttribute('aria-hidden')
  if (el.hasAttribute('data-aria-hidden')) el.removeAttribute('data-aria-hidden')
  if (el.hasAttribute('inert')) el.removeAttribute('inert')
}

// Reka dialogs mark sibling body nodes aria-hidden/inert when opened; keep active
// floating popups exposed to assistive tech and pointer/click interactions both when
// new toasts appear and when a modal opens over already-visible toasts.
watch(
  () => floating.value.map((entry) => entry.id),
  async (ids) => {
    if (!ids.length) return
    await nextTick()
    exposeCenter()
  },
  { flush: 'post' },
)

watch(
  centerRef,
  (el, _previous, onCleanup) => {
    if (!el) return
    exposeCenter()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      exposeCenter()
    })
    observer.observe(el, {
      attributes: true,
      attributeFilter: ['aria-hidden', 'data-aria-hidden', 'inert'],
    })
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)

function dismissing(element: Element) {
  // A fading toast has already been dismissed; it must not remain an interactive
  // or announced duplicate while the visual exit finishes.
  element.setAttribute('inert', '')
  element.setAttribute('aria-hidden', 'true')
}

function inspectLog(logId: number, dismissModalId?: number) {
  if (dismissModalId !== undefined) dismissNotification(dismissModalId)
  logs?.openLogPanel({ entryId: logId })
}
</script>

<template>
  <NotificationModal
    v-if="activeModal"
    :entry="activeModal"
    @dismiss="dismissNotification(activeModal.id)"
    @inspect-log="inspectLog($event, activeModal.id)"
  />
  <Teleport to="body" :disabled="!teleport">
    <div ref="centerRef" class="notification-center" :style="centerStyle">
      <TransitionGroup
        tag="div"
        name="notification-toast"
        class="notification-stack"
        @before-leave="dismissing"
      >
        <NotificationToast
          v-for="entry in floating"
          :key="entry.id"
          :entry="entry"
          @inspect-log="inspectLog"
        />
      </TransitionGroup>
    </div>
  </Teleport>
  <div v-if="inline.length" class="inline-notifications">
    <NotificationToast
      v-for="entry in inline"
      :key="entry.id"
      :entry="entry"
      inline
      @inspect-log="inspectLog"
    />
  </div>
</template>

<style>
.notification-center {
  position: fixed;
  /* Float above application dialogs so interactive notices (e.g., editor guidance)
     remain visible and dismissible while a modal is open. */
  z-index: 1200;
  right: 20px;
  bottom: calc(20px + var(--log-panel-offset, 0px));
  width: min(380px, calc(100vw - 32px));
  max-height: min(60dvh, calc(100dvh - var(--log-panel-offset, 0px) - 40px));
  overflow: visible;
  pointer-events: none;
}
/* While an application modal or sticky reader selection action bar is open, anchor
   floating notifications near the top center so they stay visible without covering
   bottom action buttons. */
body:has([data-app-modal-content], .source-excerpt-action) .notification-center {
  top: 12px;
  bottom: auto;
  left: 50%;
  right: auto;
  transform: translateX(-50%);
}
body:has(.desktop-window):has([data-app-modal-content], .source-excerpt-action)
  .notification-center {
  top: 48px;
}
.notification-stack {
  display: grid;
  gap: 10px;
  pointer-events: none;
}
.notification-center .notification {
  pointer-events: auto;
}
.notification-toast-enter-active {
  transition:
    opacity 220ms ease-out,
    transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
}
.notification-toast-leave-active {
  transition:
    opacity 200ms ease-out,
    transform 200ms ease-out;
}
.notification-toast-move {
  transition: transform 220ms ease-out;
}
.notification-toast-enter-from {
  opacity: 0;
  transform: translate3d(28px, 0, 0);
}
.notification-toast-leave-to {
  opacity: 0;
  transform: translate3d(16px, 0, 0);
}
@media (prefers-reduced-motion: reduce) {
  .notification-toast-enter-active,
  .notification-toast-leave-active,
  .notification-toast-move {
    transition: opacity 120ms ease-out;
  }
  .notification-toast-enter-from,
  .notification-toast-leave-to {
    transform: none;
  }
}
:root[data-reduce-motion='true'] .notification-toast-enter-active,
:root[data-reduce-motion='true'] .notification-toast-leave-active,
:root[data-reduce-motion='true'] .notification-toast-move {
  transition: opacity 120ms ease-out;
}
:root[data-reduce-motion='true'] .notification-toast-enter-from,
:root[data-reduce-motion='true'] .notification-toast-leave-to {
  transform: none;
}
.inline-notifications {
  display: grid;
  gap: 10px;
  margin: 1rem 2rem;
}
@media (max-width: 720px) {
  .notification-center {
    right: 16px;
    bottom: calc(14px + var(--log-panel-offset, 0px));
    width: min(360px, calc(100vw - 32px));
  }
  body:has([data-app-modal-content], .source-excerpt-action) .notification-center {
    top: 10px;
    bottom: auto;
    left: 50%;
    right: auto;
    width: min(360px, calc(100vw - 24px));
    transform: translateX(-50%);
  }
  body:has(.desktop-window):has([data-app-modal-content], .source-excerpt-action)
    .notification-center {
    top: 46px;
  }
  /* On <= 720px non-desktop mobile shell, anchor toasts below MobileTopBar so they
     never overlap the floating bottom command bar or review rating dock, using
     opacity-only 200ms ease-out transitions without slide translate. */
  body:not(:has(.desktop-window)) .notification-center {
    top: calc(var(--safe-top, 0px) + 58px);
    bottom: auto;
    left: 12px;
    right: 12px;
    width: auto;
    max-width: 366px;
    margin-inline: auto;
    transform: none;
  }
  body:not(:has(.desktop-window)):has([data-app-modal-content]) .notification-center {
    top: calc(var(--safe-top, 0px) + 12px);
    bottom: auto;
    left: 12px;
    right: 12px;
    width: auto;
    max-width: 366px;
    margin-inline: auto;
    transform: none;
  }
  body:not(:has(.desktop-window)) .notification-toast-enter-active,
  body:not(:has(.desktop-window)) .notification-toast-leave-active,
  body:not(:has(.desktop-window)) .notification-toast-move {
    transition: opacity var(--motion-base, 200ms) ease-out;
  }
  body:not(:has(.desktop-window)) .notification-toast-enter-from,
  body:not(:has(.desktop-window)) .notification-toast-leave-to {
    opacity: 0;
    transform: none;
  }
  .inline-notifications {
    margin: 1rem;
  }
}
</style>
