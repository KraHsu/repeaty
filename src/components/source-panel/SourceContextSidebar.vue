<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MaterialSearchHit } from '@repeaty/plugin-api'
import { UiButton, UiCollapsible, UiSelect } from '../ui'
import StudyPriorityField from '../StudyPriorityField.vue'
import { studyPriorityOrigin } from '../study-priority-label'
import SourceLinks from '../SourceLinks.vue'
import SourceMetadata from '../SourceMetadata.vue'
import SourceAnnotations from '../SourceAnnotations.vue'
import SourceExcerptList from '../SourceExcerptList.vue'
import type { MaterialWorkbenchActions } from '../material-workbench-actions'
import type { MaterialKnowledge } from '../../composables/material-knowledge'
import { t } from '../../i18n'
import type { Library, Note } from '../../core/model'
import type { Source, SourceExcerpt } from '../../core/source-data'
import type { SavedExcerpt } from '../../core/source-navigation'
import { effectiveSourcePriority } from '../../core/study-priority'
import { PRIORITY_LABELS } from './constants'

const props = defineProps<{
  source: Source
  library: Library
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
  canSetStudyPriority: boolean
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
  changeStudyPriority: [value: number | undefined]
  changePriority: [value: string]
}>()

const contextPanel = ref<HTMLElement>()
const annotations = ref<InstanceType<typeof SourceAnnotations>>()
const excerptList = ref<InstanceType<typeof SourceExcerptList>>()

const priorityItems = computed(() =>
  Object.entries(PRIORITY_LABELS).map(([value, label]) => ({
    label: t(label),
    value,
  })),
)

const inheritedPriority = computed(() =>
  effectiveSourcePriority(
    { ...props.source, studyPriority: undefined, priority: undefined },
    props.library,
  ),
)

const inheritedPriorityOrigin = computed(() =>
  studyPriorityOrigin(props.library, inheritedPriority.value),
)

const studyPriorityModelValue = computed(
  () =>
    props.source.studyPriority ??
    (props.source.priority
      ? ({ high: 1, normal: 5, low: 9 } as const)[props.source.priority]
      : undefined),
)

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
    <section class="source-context-section" :aria-label="t('属性')">
      <h3 class="source-context-heading">{{ t('属性') }}</h3>
      <StudyPriorityField
        v-if="canSetStudyPriority"
        id="source-study-priority"
        compact
        :label="t('优先级')"
        :model-value="studyPriorityModelValue"
        :inherited-value="inheritedPriority.value"
        :inherited-from="inheritedPriorityOrigin"
        :disabled="busy || arranging || moving"
        @update:model-value="emit('changeStudyPriority', $event)"
      />
      <div v-else class="form-field source-priority-control">
        <label for="source-reading-priority">{{ t('优先级') }}</label>
        <UiSelect
          id="source-reading-priority"
          :items="priorityItems"
          :model-value="source.priority ?? 'normal'"
          :disabled="busy || arranging || moving"
          @update:model-value="emit('changePriority', String($event ?? ''))"
        />
      </div>
      <SourceMetadata :source="source" :scope="scope" :read-properties="readProperties" />
    </section>
    <SourceLinks
      :source="source"
      :knowledge="knowledge"
      :target="wikiTarget"
      :busy="busy || inRound"
      @open="emit('openSearchResult', $event)"
      @close-preview="emit('closeWikiPreview')"
    />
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
.source-context-section {
  display: grid;
  gap: 0.625rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--ui-border-muted);
}
.source-context-heading {
  margin: 0;
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text-muted);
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
