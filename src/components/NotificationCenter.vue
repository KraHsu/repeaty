<script setup lang="ts">
import { computed } from 'vue'
import { useNotifications } from '../notifications'
import { useOptionalLogs } from '../logs'
import { popupEnabled } from '../preferences'
import NotificationToast from './NotificationToast.vue'
import NotificationModal from './NotificationModal.vue'

const { notifications, dismissNotification } = useNotifications()
const logs = useOptionalLogs()

const activeModal = computed(() =>
  notifications.value.find((entry) => entry.mode === 'modal' && popupEnabled(entry.level)),
)
const floating = computed(() =>
  notifications.value.filter((entry) => entry.mode === 'toast' && popupEnabled(entry.level)),
)
const inline = computed(() => notifications.value.filter((entry) => !popupEnabled(entry.level)))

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
  <TransitionGroup
    tag="div"
    name="notification-toast"
    class="notification-center"
    @before-leave="dismissing"
  >
    <NotificationToast
      v-for="entry in floating"
      :key="entry.id"
      :entry="entry"
      @inspect-log="inspectLog"
    />
  </TransitionGroup>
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
  /* Application dialogs own their surface; background toasts must not cover
     modal headings or remain visually actionable above an inert background. */
  z-index: 900;
  right: 24px;
  bottom: calc(16px + var(--log-panel-offset, 0px));
  width: min(440px, calc(100vw - 48px));
  max-height: min(50dvh, calc(100dvh - var(--log-panel-offset, 0px) - 32px));
  overflow: auto;
  display: grid;
  gap: 0.65rem;
  pointer-events: none;
}
.notification {
  pointer-events: auto;
}
.notification.info {
  --notification-tone: var(--ui-info);
}
.notification.warning {
  --notification-tone: var(--ui-warning);
}
.notification.error {
  --notification-tone: var(--ui-error);
}
.notification-center > .notification {
  /* A floating message needs an opaque surface so underlying page text cannot
     show through the semantic tint provided by UAlert's soft variant. */
  background: color-mix(in srgb, var(--notification-tone) 8%, var(--ui-bg));
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-popover);
}
.notification-toast-enter-active,
.notification-toast-leave-active {
  transition:
    color var(--motion-base) ease-out,
    background-color var(--motion-base) ease-out;
}
.notification-toast-enter-from,
.notification-toast-leave-to {
  opacity: 0;
}
.notification > svg {
  flex-shrink: 0;
}
.notification [data-slot='description'] {
  overflow-wrap: anywhere;
}
.notification .icon-button {
  flex-shrink: 0;
}
.inline-notifications {
  display: grid;
  gap: 0.65rem;
  margin: 1rem 2rem;
}
.inline-notification {
  box-shadow: none;
}
@media (max-width: 720px) {
  .notification-center {
    right: 16px;
    bottom: calc(12px + var(--log-panel-offset, 0px));
    width: calc(100vw - 32px);
  }
  .inline-notifications {
    margin: 1rem;
  }
}
</style>
