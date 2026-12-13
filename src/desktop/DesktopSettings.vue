<script setup lang="ts">
import { computed } from 'vue'
import { FolderOpen } from '@lucide/vue'
import { t } from '../i18n'
import { useOptionalShellBridge } from '../app/createApplication'
import { workspaceStatus } from './workspaces'
import { displayFilesystemPath } from './display-path'
import McpSettings from './McpSettings.vue'
import CaptureSettings from './CaptureSettings.vue'
import DesktopExperienceSettings from './DesktopExperienceSettings.vue'
import SyncSettings from '../sync/SyncSettings.vue'
import ProxySettings from './ProxySettings.vue'
import { SettingGroup, UiButton } from '../components/ui'

defineProps<{ section?: 'workspace' | 'mcp' | 'capture' | 'experience' | 'sync' | 'proxy' }>()
const path = computed(() => workspaceStatus.value?.active?.path)
const shellBridge = useOptionalShellBridge()
function openWorkspacePage() {
  shellBridge?.openWorkspace()
}
</script>
<template>
  <SettingGroup v-if="!section || section === 'workspace'" :title="t('工作目录')">
    <p>{{ t('卡片、材料、附件和学习进度保存在同一个文件夹中。') }}</p>
    <p v-if="path" class="workspace-setting-path">{{ displayFilesystemPath(path) }}</p>
    <div class="workspace-setting-actions">
      <UiButton variant="secondary" type="button" @click="openWorkspacePage">
        <FolderOpen :size="16" aria-hidden="true" />{{ t('打开学习库页') }}
      </UiButton>
    </div>
  </SettingGroup>
  <div v-if="!section || section === 'mcp'" :aria-label="t('桌面设置')" role="region">
    <McpSettings />
  </div>
  <CaptureSettings v-if="section === 'capture'" />
  <DesktopExperienceSettings v-if="section === 'experience'" />
  <SyncSettings v-if="section === 'sync'" />
  <ProxySettings v-if="section === 'proxy'" />
</template>
<style scoped>
.workspace-setting-path {
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
  font-size: var(--font-size-meta);
  padding: 0.5rem 0.75rem;
  margin: 0.5rem 0;
  background: var(--sage);
  border-radius: var(--radius-sm);
}
.workspace-setting-actions {
  margin-top: 0.75rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
</style>
