<script setup lang="ts">
import SourceBatchDialog from '../SourceBatchDialog.vue'
import SourceContext from '../SourceContext.vue'
import type { StudySettings } from '../../core/study-settings'
import type { Source, SourceBatchAction, SourceExcerpt } from '../../core/source-data'
import type { SourceSelection } from './constants'

defineProps<{
  sources: Source[]
  source?: Source
  text: string
  now: Date
  scheduling: StudySettings
  batchDraft?: { entries: SourceSelection[]; scope: string }
  savingBatch: boolean
  busy: boolean
  actionError?: string
  ancestrySource?: Source
  viewedExcerpt?: Source
  viewedSelection?: SourceExcerpt
  originOpen: boolean
  original?: Source
  saveBatch: (action: SourceBatchAction) => Promise<void>
  read: (id: string, signal?: AbortSignal, mediaId?: string) => Promise<string>
  getMedia?: (id: string) => Promise<Blob | undefined>
}>()

const emit = defineEmits<{
  closeBatch: []
  closeAncestry: []
  closeViewedExcerpt: []
  closeOrigin: []
}>()
</script>

<template>
  <SourceBatchDialog
    v-if="batchDraft"
    :settings="scheduling"
    :titles="batchDraft.entries.map((entry) => entry.title)"
    :now="now"
    :busy="busy || savingBatch"
    :error="actionError"
    :save="saveBatch"
    @close="emit('closeBatch')"
  />
  <SourceContext
    v-if="ancestrySource"
    :get-media="getMedia"
    :source="ancestrySource"
    :sources="sources"
    :read="read"
    @close="emit('closeAncestry')"
  />
  <SourceContext
    v-if="viewedExcerpt"
    :key="viewedExcerpt.id"
    :get-media="getMedia"
    :source="viewedExcerpt"
    :origin="source"
    :excerpt="viewedSelection"
    :sources="sources"
    :read="read"
    @close="emit('closeViewedExcerpt')"
  />
  <SourceContext
    v-if="originOpen && original && source?.origin"
    :get-media="getMedia"
    :source="original"
    :excerpt="source.derived ? undefined : { ...source.origin, quote: text }"
    :sources="sources"
    :read="read"
    @close="emit('closeOrigin')"
  />
</template>
