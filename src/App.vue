<script setup lang="ts">
import { defineAsyncComponent, ref, watch, onScopeDispose } from 'vue'
import UApp from '@nuxt/ui/components/App.vue'
import { en, zh_cn, zh_tw, de, es, fr, it, ja, ko, pl, pt_br, ru } from '@nuxt/ui/locale'
import AppSidebar from './app/views/AppSidebar.vue'
import AppHeader from './app/views/AppHeader.vue'
import MobileTopBar from './app/views/MobileTopBar.vue'
import MobileCommandBar from './app/views/MobileCommandBar.vue'
import OverviewPage from './app/views/OverviewPage.vue'
import CardsPage from './app/views/CardsPage.vue'
import BackupPage from './app/views/BackupPage.vue'
import StudyView from './app/views/StudyView.vue'
import SourceView from './app/views/SourceView.vue'
import EditorDialogs from './app/views/EditorDialogs.vue'
import BackupDialogs from './app/views/BackupDialogs.vue'
import StudyDialogs from './app/views/StudyDialogs.vue'
import AutomationDialog from './app/views/AutomationDialog.vue'
import NetworkConsentDialog from './app/views/NetworkConsentDialog.vue'
import { t, locale, connectSystemLanguage } from './i18n'
import { desktopEdition } from './edition'
import { Database, Repeat2 } from '@lucide/vue'
import NotificationCenter from './components/NotificationCenter.vue'
import LogPanel from './components/logs/LogPanel.vue'
import PluginViewBoundary from './components/PluginViewBoundary.vue'
import {
  PlatformSettings,
  SyncSettingsPanel,
  WorkspaceBrowser,
  WorkspaceNotice,
  DesktopTitlebar,
  workspaceAvailable,
} from '@repeaty-platform'
import { createApplication } from './app/createApplication'
import { provideApplication } from './app/context'
import { PracticeHistoryPanel, SettingsPage } from './app/view-components'
import { SIDEBAR_MIN_WIDTH, useSidebarLayout } from './app/useSidebarLayout'
import { useMobileShell } from './app/useMobileShell'
import { useLogPanelLayout } from './composables/useLogPanelLayout'
import { useLogs } from './logs'
import { useColorTheme } from './app/useColorTheme'
import { useAutoHideScrollbars } from './composables/useAutoHideScrollbars'
import { useMathOverflow } from './composables/useMathOverflow'
useColorTheme()
useAutoHideScrollbars()
useMathOverflow()
onScopeDispose(connectSystemLanguage())
const componentLocales = {
  en,
  'zh-CN': zh_cn,
  'zh-TW': zh_tw,
  de,
  es,
  fr,
  it,
  ja,
  ko,
  pl,
  'pt-BR': pt_br,
  ru,
}
const PluginPanel = defineAsyncComponent(() => import('./components/PluginPanel.vue'))
const application = createApplication()
provideApplication(application)
const {
  workspace,
  library,
  ready,
  loadError,
  refreshClock,
  tab,
  activePluginPage,
  historyCardId,
  review,
  mixed,
  navigate,
  run,
} = application
const {
  width: sidebarWidth,
  maxWidth: sidebarMaxWidth,
  collapsed: sidebarCollapsed,
  canToggle: canToggleSidebar,
  toggle: toggleSidebar,
  resizing: sidebarResizing,
  vertical: verticalSidebar,
  startResize,
  moveResize,
  endResize,
  cancelResize,
  resizeWithKeyboard,
  resetWidth,
} = useSidebarLayout({ desktop: !!DesktopTitlebar, scope: workspace.scope, ready })
const { isMobileShell, pageGridOpen, closePageGrid, togglePageGrid } = useMobileShell({
  desktop: !!DesktopTitlebar,
})
const { open: logPanelOpen } = useLogs()
const {
  height: logPanelHeight,
  maxHeight: logPanelMaxHeight,
  resizing: logPanelResizing,
  startResize: startLogResize,
  moveResize: moveLogResize,
  endResize: endLogResize,
  cancelResize: cancelLogResize,
  resizeWithKeyboard: resizeLogWithKeyboard,
  resetHeight: resetLogHeight,
} = useLogPanelLayout({ scope: workspace.scope, ready })
const settingsTarget = ref<string>()
const settingsCategory = ref<string>()
const detailsTarget = ref<string>()
function configurePlugin(id: string) {
  navigate('settings', () => {
    settingsCategory.value = undefined
    settingsTarget.value = id
  })
}
function configureSettings(category: string) {
  navigate('settings', () => {
    settingsTarget.value = undefined
    settingsCategory.value = category
  })
}
function showPluginDetails(id: string) {
  navigate('plugins', () => {
    detailsTarget.value = id
  })
}
watch(tab, (page) => {
  if (page !== 'settings') settingsTarget.value = undefined
  if (page !== 'settings') settingsCategory.value = undefined
  if (page !== 'plugins') detailsTarget.value = undefined
})
watch(workspace.scope, () => {
  settingsTarget.value = undefined
  settingsCategory.value = undefined
  detailsTarget.value = undefined
  closePageGrid()
})
watch([tab, review, mixed], () => {
  closePageGrid()
})
</script>
<template>
  <UApp :locale="componentLocales[locale]" :toaster="null">
    <div
      class="app-layout"
      :class="{
        'desktop-window': DesktopTitlebar,
        'mobile-shell': isMobileShell,
        'sidebar-collapsed': sidebarCollapsed,
        'sidebar-resizing': sidebarResizing,
        'log-panel-open': logPanelOpen,
      }"
      :style="{
        '--sidebar-width': `${sidebarWidth}px`,
        '--log-panel-offset': logPanelOpen ? `${logPanelHeight}px` : '0px',
      }"
    >
      <component v-if="DesktopTitlebar" :is="DesktopTitlebar" />
      <AppSidebar
        v-if="!isMobileShell"
        :collapsed="sidebarCollapsed"
        :can-toggle="canToggleSidebar"
        @toggle="toggleSidebar"
      />
      <div
        v-if="verticalSidebar"
        class="sidebar-resizer"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        :aria-label="t('调整侧栏宽度')"
        :aria-valuemin="SIDEBAR_MIN_WIDTH"
        :aria-valuemax="sidebarMaxWidth"
        :aria-valuenow="sidebarWidth"
        @pointerdown="startResize"
        @pointermove="moveResize"
        @pointerup="endResize"
        @pointercancel="cancelResize"
        @lostpointercapture="cancelResize"
        @keydown="resizeWithKeyboard"
        @dblclick="resetWidth"
      />
      <main class="main-content" tabindex="-1">
        <MobileTopBar
          v-if="isMobileShell"
          :page-grid-open="pageGridOpen"
          @toggle-page-grid="togglePageGrid"
        />
        <AppHeader :mobile-shell="isMobileShell" />
        <NotificationCenter
          teleport
          :bottom-offset="!isMobileShell && logPanelOpen ? logPanelHeight : 0"
        />
        <component
          :is="WorkspaceNotice"
          v-if="WorkspaceNotice"
          :scope="workspace.scope.value"
          @open="navigate('workspace')"
        />
        <WorkspaceBrowser
          v-if="
            WorkspaceBrowser &&
            (tab === 'workspace' ||
              (!workspaceAvailable && tab !== 'settings' && tab !== 'plugins'))
          "
          :workspace="workspace"
          v-bind="desktopEdition ? {} : { beforeChange: application.beforeLeave }"
          @changed="refreshClock"
        />
        <SettingsPage
          v-else-if="tab === 'settings'"
          :key="workspace.scope.value"
          :platform-settings="PlatformSettings"
          :sync-settings="SyncSettingsPanel"
          :focus-plugin="settingsTarget"
          :focus-category="settingsCategory"
          @plugin-details="showPluginDetails"
        />
        <PluginPanel
          v-else-if="tab === 'plugins'"
          :key="workspace.scope.value"
          :focus-plugin="detailsTarget"
          @configure="configurePlugin"
        />
        <section v-else-if="loadError" class="empty-state">
          <Database :size="36" />
          <h1>{{ t('本地存储暂不可用') }}</h1>
          <p role="alert">{{ t(loadError) }}</p>
        </section>
        <section v-else-if="!ready" class="empty-state" role="status">
          <Repeat2 :size="32" />
          <p>{{ t('正在加载…') }}</p>
        </section>
        <StudyView v-else-if="mixed || review" />
        <div
          v-else-if="tab === 'plugin-page' && activePluginPage"
          :key="activePluginPage.key"
          class="plugin-page-host"
        >
          <PluginViewBoundary
            kind="page"
            :title="t(activePluginPage.contribution.title)"
            :component="activePluginPage.contribution.component"
            :scope="activePluginPage.scope"
          />
        </div>
        <OverviewPage v-else-if="tab === 'overview'" />
        <CardsPage v-else-if="tab === 'cards'" />
        <PracticeHistoryPanel
          v-else-if="tab === 'history'"
          :key="workspace.scope.value"
          v-model:card-id="historyCardId"
          :library="library"
          :get-attempt="workspace.getAttempt"
          @reveal="(id) => run(() => workspace.revealPracticeHistory(id, workspace.scope.value))"
        />
        <SourceView v-else-if="tab === 'sources'" @settings="configureSettings" />
        <BackupPage v-else />
      </main>
      <MobileCommandBar
        v-if="isMobileShell"
        :open="pageGridOpen"
        @toggle="togglePageGrid"
        @close="closePageGrid"
      />
      <LogPanel
        :height="logPanelHeight"
        :max-height="logPanelMaxHeight"
        :resizing="logPanelResizing"
        :mobile-sheet="isMobileShell"
        @start-resize="startLogResize"
        @move-resize="moveLogResize"
        @end-resize="endLogResize"
        @cancel-resize="cancelLogResize"
        @resize-with-keyboard="resizeLogWithKeyboard"
        @reset-height="resetLogHeight"
      />
      <EditorDialogs /><BackupDialogs /><StudyDialogs /><AutomationDialog /><NetworkConsentDialog />
    </div>
  </UApp>
</template>
