<script setup lang="ts">
import '../../styles/content-pages.css'
import { UiButton } from '../../components/ui'
import { t } from '../../i18n'
import { ArrowUpFromLine, Pencil, Plus, Trash2 } from '@lucide/vue'
import CollectionPanel from '../../components/CollectionPanel.vue'
import DeckStatus from '../../components/DeckStatus.vue'
import AppPage from '../../components/AppPage.vue'
import NewCardBalanceDialog from '../../components/NewCardBalanceDialog.vue'
import { ref } from 'vue'
import { studySettings } from '../../core/study-settings'
import { useApplication } from '../context'
const {
  workspace,
  library,
  busy,
  coarseNow,
  selectedDeck,
  searchQuery,
  filterState,
  openHistory,
  currentDeck,
  deckStates,
  editDeck,
  editCard,
  openImport,
  confirmDeleteDeck,
  confirmDeleteNotes,
  confirmResetCards,
  startStudy,
  saveSearch,
  deleteSearch,
  changeCards,
  batchEdit,
  startReview,
} = useApplication()
const balanceIds = ref<string[]>()
</script>
<template>
  <AppPage
    class="cards-page"
    :title="currentDeck?.name ?? t('全部卡片')"
    :description="currentDeck?.description || t('搜索、编辑卡片，或批量调整卡组和标签。')"
  >
    <template #actions>
      <UiButton
        v-if="currentDeck"
        variant="ghost"
        icon
        type="button"
        :aria-label="t('编辑当前卡组')"
        :title="t('编辑当前卡组')"
        @click="editDeck(currentDeck)"
      >
        <Pencil :size="17" aria-hidden="true" />
      </UiButton>
      <UiButton variant="secondary" type="button" @click="openImport">
        <ArrowUpFromLine :size="15" aria-hidden="true" />{{ t('批量导入') }}
      </UiButton>
      <UiButton variant="primary" type="button" @click="editCard()">
        <Plus :size="16" aria-hidden="true" />{{ t('添加卡片') }}
      </UiButton>
      <UiButton
        v-if="currentDeck"
        variant="danger"
        type="button"
        :aria-label="t('删除当前卡组')"
        :title="t('删除当前卡组')"
        @click="confirmDeleteDeck(currentDeck)"
      >
        <Trash2 :size="15" aria-hidden="true" />{{ t('删除卡组') }}
      </UiButton>
    </template>
    <DeckStatus v-if="currentDeck" :status="deckStates.get(currentDeck.id)!" />
    <CollectionPanel
      :query-cards="workspace.queryCards"
      v-model:deck-id="selectedDeck"
      v-model:query="searchQuery"
      v-model:state="filterState"
      :library="library"
      :now="coarseNow"
      :busy="busy"
      :change="changeCards"
      :batch-edit="batchEdit"
      :save-search="saveSearch"
      :delete-search="deleteSearch"
      @study="startStudy"
      @edit="editCard"
      @delete="confirmDeleteNotes"
      @reset="confirmResetCards"
      @review="startReview(selectedDeck || undefined)"
      @history="openHistory"
      @balance="balanceIds = $event"
    />
    <NewCardBalanceDialog
      v-if="balanceIds"
      :key="workspace.scope.value"
      :ids="balanceIds"
      :scope="workspace.scope.value"
      :window-days="studySettings(library).newCardWindowDays"
      :preview="workspace.previewNewCardBalance"
      :apply="workspace.balanceNewCards"
      @close="balanceIds = undefined"
      @applied="balanceIds = undefined"
    />
  </AppPage>
</template>
