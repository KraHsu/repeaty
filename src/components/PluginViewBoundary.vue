<script setup lang="ts">
import { onBeforeUnmount, onErrorCaptured, shallowRef, type Component } from 'vue'
import type { PluginReviewSummary } from '../plugins/activity'
import { t } from '../i18n'
import { useOptionalLogs } from '../logs'
import AppPage from './AppPage.vue'
import { UiButton, UiNotice } from './ui'

const props = defineProps<{
  kind: 'page' | 'widget'
  title: string
  component: Component
  scope: string
  reviews?: readonly PluginReviewSummary[]
}>()
const logs = useOptionalLogs()
const failed = shallowRef(false)
const attempt = shallowRef(0)
const lastLogId = shallowRef<number | null>(null)
let alive = true
onErrorCaptured((error) => {
  if (alive) {
    failed.value = true
    lastLogId.value =
      logs?.appendLog({
        level: 'error',
        channel: 'plugins',
        summary: props.kind === 'page' ? '插件页面暂时无法显示。' : '插件组件暂时无法显示。',
        raw: error,
        context: props.title,
      }) ?? null
  }
  return false
})
onBeforeUnmount(() => {
  alive = false
})
function retry() {
  attempt.value++
  failed.value = false
  lastLogId.value = null
}
function inspectLog() {
  if (lastLogId.value !== null) logs?.openLogPanel({ entryId: lastLogId.value })
  else logs?.openLogPanel({ channel: 'plugins' })
}
</script>

<template>
  <AppPage v-if="failed && kind === 'page'" :title="title">
    <UiNotice tone="error">
      {{ t('插件页面暂时无法显示。') }}
      <template #actions>
        <UiButton v-if="logs" variant="ghost" @click="inspectLog">{{ t('查看日志') }}</UiButton>
        <UiButton @click="retry">{{ t('重新加载页面') }}</UiButton>
      </template>
    </UiNotice>
  </AppPage>
  <UiNotice v-else-if="failed" tone="error" :title="title">
    {{ t('插件组件暂时无法显示。') }}
    <template #actions>
      <UiButton v-if="logs" variant="ghost" @click="inspectLog">{{ t('查看日志') }}</UiButton>
      <UiButton @click="retry">{{ t('重新加载组件') }}</UiButton>
    </template>
  </UiNotice>
  <component
    v-else
    :is="component"
    :key="attempt"
    :workspace-scope="scope"
    v-bind="kind === 'widget' ? { reviews } : {}"
  />
</template>
