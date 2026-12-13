<script setup lang="ts">
import { ref } from 'vue'
import type { MaterialSearchHit } from '@repeaty/plugin-api'
import { UiButton, UiCollapsible } from '../ui'
import SourceLinks from '../SourceLinks.vue'
import SourceMetadata from '../SourceMetadata.vue'
import SourceAnnotations from '../SourceAnnotations.vue'
import SourceExcerptList from '../SourceExcerptList.vue'
import type { MaterialWorkbenchActions } from '../material-workbench-actions'
import type { MaterialKnowledge } from '../../composables/material-knowledge'
import { t } from '../../i18n'
import type { Note } from '../../core/model'
import type { Source, SourceExcerpt } from '../../core/source-data'
import type { SavedExcerpt } from '../../core/source-navigation'

defineProps<{
  source: Source
  scope: string
  knowledge: MaterialKnowledge
  wikiTarget?: string
  busy: boolean
  inRound: boolean
  moving: boolean
  arranging: boolean
  today: string
  text: string
  selection?: SourceExcerpt
  canLocate: boolean
  linked: readonly Note[]
  savedExcerpts: SavedExcerpt[]
  workbench?: MaterialWorkbenchActions
  readProperties?: (id: string) => Promise<string>
  read: (id: string, signal?: AbortSignal, mediaId?: string) => Promise<string>
  getMedia?: (id: string) => Promise<Blob | undefined>
}>()

const emit = defineEmits<{
  openSearchResult: [hit: MaterialSearchHit]
  closeWikiPreview: []
  editNote: [noteId: string]
  locateExcerpt: [id: string]
  openExcerptSource: [id: string]
}>()

const contextPanel = ref<HTMLElement>()
const annotations = ref<InstanceType<typeof SourceAnnotations>>()
const excerptList = ref<InstanceType<typeof SourceExcerptList>>()

defineExpose({
  scrollIntoView: () => contextPanel.value?.scrollIntoView({ block: 'start' }),
  flushAnnotations: () => annotations.value?.flush() ?? Promise.resolve(true),
  addAnnotation: (excerpt: SourceExcerpt) => annotations.value?.add(excerpt),
  isAnnotationsDirty: () => Boolean(annotations.value?.dirty),
  showExcerptMatches: () => excerptList.value?.showMatches(),
})
</script>

<template>
  <aside
    ref="contextPanel"
    class="source-context-panel app-section-grid"
    :aria-label="t('材料上下文')"
  >
    <SourceLinks
      :source="source"
      :knowledge="knowledge"
      :target="wikiTarget"
      :busy="busy || inRound"
      @open="emit('openSearchResult', $event)"
      @close-preview="emit('closeWikiPreview')"
    />
    <SourceMetadata :source="source" :scope="scope" :read-properties="readProperties" />
    <SourceAnnotations
      v-if="workbench"
      ref="annotations"
      :source="source"
      :scope="scope"
      :busy="busy"
      :actions="workbench"
      :read="read"
      :get-media="getMedia"
    />
    <UiCollapsible v-if="linked.length" :unmount-on-hide="false" class="source-linked">
      <template #default="{ open }"
        ><UiButton type="button" variant="ghost" :aria-expanded="open">
          {{ t('关联笔记（{count}）', { count: linked.length }) }}
        </UiButton></template
      ><template #content>
        <ul>
          <li v-for="note in linked" :key="note.id">
            <UiButton variant="ghost" type="button" @click="emit('editNote', note.id)">
              {{ note.front.slice(0, 120) }}
            </UiButton>
          </li>
        </ul>
      </template>
    </UiCollapsible>
    <SourceExcerptList
      v-if="savedExcerpts.length"
      :key="source.id + ':' + source.mediaId"
      ref="excerptList"
      :entries="savedExcerpts"
      :text="text"
      :selection="selection"
      :today="today"
      :busy="busy || moving || arranging"
      :can-locate="canLocate"
      @locate="emit('locateExcerpt', $event)"
      @open="emit('openExcerptSource', $event)"
    />
  </aside>
</template>

<style scoped>
.source-context-panel {
  display: grid;
  gap: 0.875rem;
  min-width: 0;
  padding: 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  max-height: 80vh;
  overflow: auto;
  position: sticky;
  top: 1rem;
}
.source-linked ul {
  padding-left: 1.3rem;
  display: grid;
  gap: 0.6rem;
  overflow-wrap: anywhere;
}
@media (max-width: 1100px) {
  .source-context-panel {
    position: static;
    max-height: none;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  }
}
</style>
