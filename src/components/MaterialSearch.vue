<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { MaterialSearchHit } from '@repeaty/plugin-api'
import { usePluginManager } from '../plugins/manager'
import { t } from '../i18n'
import { SlidersHorizontal, CornerDownLeft } from '@lucide/vue'
import { UiButton, UiIconButton, UiInput, UiSelect, UiCheckbox } from './ui'
import type { MaterialKnowledge } from '../composables/material-knowledge'
import { readSynonyms } from '../material-search-settings'

const props = defineProps<{ scope: string; busy?: boolean; knowledge?: MaterialKnowledge }>()
const emit = defineEmits<{ open: [hit: MaterialSearchHit]; settings: [] }>()
const plugins = usePluginManager()
const providers = computed(() =>
  plugins.pluginRuntime.installations.flatMap((installation) =>
    (installation.searchProviders ?? []).map((provider) => ({
      key: `${installation.plugin.id}:${provider.id}`,
      pluginId: installation.plugin.id,
      provider,
    })),
  ),
)
const choice = ref('library'),
  query = ref(''),
  loading = ref(false),
  error = ref(''),
  searched = ref(false)
const hits = shallowRef<readonly MaterialSearchHit[]>([])
const cursor = ref<string>()
const expand = ref(true),
  progress = ref('')
let controller: AbortController | undefined,
  sequence = 0
let resultSignature: string | undefined
function clear() {
  sequence++
  controller?.abort()
  hits.value = []
  cursor.value = undefined
  error.value = ''
  loading.value = false
  searched.value = false
  progress.value = ''
  resultSignature = undefined
}
watch([choice, query, expand, () => props.scope, () => props.knowledge], clear)
watch(
  providers,
  (entries) => {
    clear()
    if (
      (choice.value === 'library' && !props.knowledge) ||
      (choice.value !== 'library' && !entries.some((entry) => entry.key === choice.value))
    )
      choice.value = props.knowledge ? 'library' : (entries[0]?.key ?? '')
  },
  { immediate: true },
)
onUnmounted(clear)
async function search(more = false) {
  const entry = providers.value.find((item) => item.key === choice.value)
  if (
    (!entry && !(choice.value === 'library' && props.knowledge)) ||
    !query.value.trim() ||
    loading.value
  )
    return
  if (more && choice.value === 'library' && resultSignature !== props.knowledge?.signature?.()) {
    clear()
    error.value = t('材料已变化，请重新搜索。')
    return
  }
  if (!more) clear()
  const signature = props.knowledge?.signature?.()
  const current = ++sequence
  controller = new AbortController()
  loading.value = true
  error.value = ''
  try {
    const result =
      choice.value === 'library' && props.knowledge
        ? await props.knowledge.search(
            query.value.trim(),
            expand.value ? readSynonyms().groups : [],
            expand.value,
            more ? Number(cursor.value) || 0 : 0,
            {
              signal: controller.signal,
              progress: (done, total) => {
                if (sequence === current && total)
                  progress.value = t('正在准备检索：{done} / {total}', { done, total })
              },
            },
          )
        : await plugins.searchMaterialProvider(
            entry!.pluginId,
            entry!.provider.id,
            { text: query.value.trim(), limit: 20, cursor: more ? cursor.value : undefined },
            { signal: controller.signal },
          )
    if (sequence !== current) return
    hits.value = more ? [...hits.value, ...result.hits] : result.hits
    cursor.value = result.nextCursor
    resultSignature = signature
    searched.value = true
  } catch (issue) {
    if (sequence === current && !(issue instanceof DOMException && issue.name === 'AbortError'))
      error.value = t(issue as Error)
  } finally {
    if (sequence === current) {
      loading.value = false
      progress.value = ''
    }
  }
}
// The results list and the synonym options float below the one-row toolbar so
// searching never pushes the reader down; both close on Escape or an outside
// pointer, and stay in this region so its accessible name keeps scoping them.
const root = ref<HTMLElement>()
const resultsOpen = ref(false),
  optionsOpen = ref(false)
const hasFeedback = computed(
  () => !!progress.value || !!error.value || searched.value || hits.value.length > 0,
)
watch([loading, searched, error], ([busy, done, issue]) => {
  if (busy || done || issue) {
    optionsOpen.value = false
    resultsOpen.value = true
  }
})
function toggleOptions() {
  optionsOpen.value = !optionsOpen.value
  if (optionsOpen.value) resultsOpen.value = false
}
function formFocusin(event: FocusEvent) {
  if ((event.target as Element | null)?.closest('.material-search-options-toggle')) return
  optionsOpen.value = false
  resultsOpen.value = hasFeedback.value
}
function dismiss(event: PointerEvent) {
  if (root.value && !root.value.contains(event.target as Node)) {
    resultsOpen.value = false
    optionsOpen.value = false
  }
}
function escape(event: KeyboardEvent) {
  if (!resultsOpen.value && !optionsOpen.value) return
  event.stopPropagation()
  resultsOpen.value = false
  optionsOpen.value = false
}
watch(
  () => resultsOpen.value || optionsOpen.value,
  (open) =>
    open
      ? document.addEventListener('pointerdown', dismiss, true)
      : document.removeEventListener('pointerdown', dismiss, true),
)
onUnmounted(() => document.removeEventListener('pointerdown', dismiss, true))
function openSettings() {
  optionsOpen.value = false
  emit('settings')
}
</script>

<template>
  <section
    v-if="knowledge || providers.length"
    ref="root"
    class="material-search"
    :aria-label="t('材料全文搜索')"
    @keydown.esc="escape"
  >
    <form class="material-search-form" @submit.prevent="search()" @focusin="formFocusin">
      <UiSelect
        v-if="providers.length"
        v-model="choice"
        class="material-search-provider"
        :aria-label="t('材料搜索提供方')"
        :items="[
          ...(knowledge ? [{ value: 'library', label: t('当前学习库') }] : []),
          ...providers.map((entry) => ({ value: entry.key, label: entry.provider.title })),
        ]"
      />
      <UiInput
        v-model="query"
        class="material-search-input"
        icon="i-lucide-search"
        enterkeyhint="search"
        :placeholder="t('搜索材料内容…')"
        :aria-label="t('材料全文搜索')"
      />
      <UiIconButton
        v-if="!loading"
        type="submit"
        class="material-search-submit"
        :class="{ 'is-idle': !query.trim() }"
        :disabled="!query.trim()"
        :label="t('搜索')"
        :title="t('搜索（回车）')"
        ><CornerDownLeft :size="15" aria-hidden="true"
      /></UiIconButton>
      <UiButton v-if="loading" variant="ghost" @click="clear">{{ t('取消') }}</UiButton>
      <UiIconButton
        v-if="knowledge && choice === 'library'"
        class="material-search-options-toggle"
        :label="t('搜索选项')"
        aria-controls="material-search-options"
        :aria-expanded="optionsOpen"
        :data-active="!expand || undefined"
        @click="toggleOptions"
        ><SlidersHorizontal :size="15" aria-hidden="true"
      /></UiIconButton>
    </form>
    <div
      v-if="knowledge && choice === 'library'"
      v-show="optionsOpen"
      id="material-search-options"
      class="material-search-options material-search-popover"
      role="group"
      :aria-label="t('搜索选项')"
    >
      <UiCheckbox v-model="expand" :label="t('扩展同义词')" />
      <UiButton variant="ghost" @click="openSettings">{{ t('同义词设置') }}</UiButton>
    </div>
    <div
      v-if="hasFeedback"
      v-show="resultsOpen"
      class="material-search-panel material-search-popover"
    >
      <p v-if="progress" role="status" class="form-note">{{ progress }}</p>
      <p v-if="error" role="alert" class="form-note">{{ error }}</p>
      <p v-if="searched && !hits.length" role="status" class="form-note">
        {{ t('没有找到材料。') }}
      </p>
      <ul v-if="hits.length" class="material-search-results" :aria-label="t('材料搜索结果')">
        <li v-for="(hit, index) in hits" :key="`${hit.sourceId}:${index}`">
          <UiButton
            class="material-search-result"
            variant="ghost"
            :disabled="busy"
            @click="emit('open', hit)"
          >
            <span>{{ hit.title }}</span
            ><span class="form-note">{{ hit.snippet }}</span>
          </UiButton>
        </li>
      </ul>
      <UiButton v-if="cursor" variant="ghost" :disabled="loading" @click="search(true)">{{
        t('加载更多')
      }}</UiButton>
    </div>
  </section>
</template>

<style scoped>
.material-search {
  position: relative;
  display: flex;
  min-width: 0;
}
.material-search-form {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  gap: 0.25rem;
}
.material-search-provider {
  flex: 0 1 9rem;
  min-width: 0;
}
.material-search-input {
  flex: 1;
  min-width: 8rem;
}
.material-search-submit.is-idle {
  visibility: hidden;
}
.material-search-options-toggle[data-active='true'] {
  color: var(--ui-primary);
}
.material-search-options-toggle[aria-expanded='true'] {
  background: var(--app-selected);
  color: var(--app-nav-ink);
}
.material-search-popover {
  position: absolute;
  top: calc(100% + 0.375rem);
  z-index: 40;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--paper);
  box-shadow: var(--shadow-popover);
}
.material-search-options {
  right: 0;
  z-index: 41;
  display: grid;
  justify-items: start;
  gap: 0.25rem;
  min-width: 12rem;
  padding: 0.5rem 0.625rem;
  font-size: var(--font-size-meta);
}
.material-search-panel {
  right: 0;
  width: max(100%, min(32rem, 80vw));
  max-height: min(26rem, 60vh);
  overflow: auto;
  display: grid;
  gap: 0.25rem;
  padding: 0.375rem;
}
.material-search-panel > .form-note {
  margin: 0;
  padding: 0.375rem 0.5rem;
}
.material-search-results {
  margin: 0;
  padding: 0;
  list-style: none;
}
.material-search-results li + li {
  border-top: 1px solid var(--ui-border-muted);
}
.material-search-result {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  width: 100%;
  padding: 0.5rem 0.625rem;
  border-radius: var(--radius-sm);
  white-space: normal;
}
.material-search-result .form-note {
  margin: 0.15rem 0 0;
  font-weight: 400;
  font-size: var(--font-size-caption);
  overflow-wrap: anywhere;
}
@media (prefers-reduced-transparency: no-preference) {
  .material-search-popover {
    background: color-mix(in srgb, var(--paper) 94%, transparent);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    backdrop-filter: blur(20px) saturate(180%);
  }
}
</style>
