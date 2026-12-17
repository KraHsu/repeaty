<script setup lang="ts">
import AppModal from '../../components/AppModal.vue'
import { UiButton } from '../../components/ui'
import { useApplication } from '../context'
import { t } from '../../i18n'
const { prompt, resolve } = useApplication().networkConsent
</script>
<template>
  <AppModal
    v-if="prompt"
    :title="t('允许插件连接此网站？')"
    size="sm"
    role="alertdialog"
    @close="resolve(false)"
  >
    <div class="network-consent">
      <p>{{ prompt.owner.label }} {{ t('请求访问：') }}</p>
      <p class="network-origin">{{ prompt.origin }}</p>
      <p class="network-description">
        {{
          t(
            '允许后，插件可以向此网站发送请求，并使用为此网站保存的设备凭据。授权仅在当前学习库、本次插件启用期间有效。',
          )
        }}
      </p>
    </div>
    <template #footer>
      <UiButton variant="secondary" type="button" @click="resolve(false)">{{ t('取消') }}</UiButton>
      <UiButton variant="primary" type="button" @click="resolve(true)">{{
        t('允许连接')
      }}</UiButton>
    </template>
  </AppModal>
</template>
<style scoped>
.network-consent {
  display: grid;
  gap: 0.5rem;
}
.network-consent p {
  margin: 0;
}
.network-origin {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.network-description {
  color: var(--ui-text-muted);
}
</style>
