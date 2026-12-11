<script setup lang="ts">
import { UiButton, UiProgress } from '../components/ui'
import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { FolderOpen, BookOpen, FileText, Layers, ShieldCheck, X } from '@lucide/vue'
import { t, type DisplayMessage } from '../i18n'
import type { useLibrary } from '../composables/useLibrary'
import AppModal from '../components/AppModal.vue'
import AppPage from '../components/AppPage.vue'
import { createRepository } from '../core/storage'
import { readBrowserWorkspace } from './worker-client'
import { createBrowserRepository, type BrowserWorkspaceSource } from './repository'
import { WorkspaceReadError, workspaceReadCode } from './errors'
import type { ReadDirectoryHandle, WorkspaceSelection } from './workspace-files'
import { storeToRefs } from 'pinia'
import { useBrowserWorkspaceStore } from '../stores/browser-workspace'
const browserState = useBrowserWorkspaceStore()
const { active: browserWorkspace } = storeToRefs(browserState)

const props = defineProps<{
  workspace: ReturnType<typeof useLibrary>
  beforeChange?: () => boolean | Promise<boolean>
}>()
const emit = defineEmits<{ changed: [] }>()
const folderInput = ref<HTMLInputElement>()
const loading = ref(false),
  picking = ref(false),
  progress = ref(0)
const error = shallowRef<DisplayMessage>('')
const candidate = shallowRef<BrowserWorkspaceSource>()
const confirm = ref<'replace' | 'close'>()
const active = computed(() =>
  browserWorkspace.value?.scope === props.workspace.scope.value ? browserWorkspace.value : null,
)
const locked = computed(() => loading.value || picking.value || props.workspace.busy.value)
const picker = (
  window as unknown as {
    showDirectoryPicker?: (options: { mode: 'read' }) => Promise<ReadDirectoryHandle>
  }
).showDirectoryPicker
let controller: AbortController | undefined
let generation = 0,
  alive = true

function cancel() {
  ++generation
  controller?.abort()
  controller = undefined
  candidate.value?.close()
  candidate.value = undefined
  loading.value = false
  error.value = ''
}
async function read(selection: WorkspaceSelection) {
  if (!alive) return
  cancel()
  const sequence = generation,
    abort = new AbortController()
  controller = abort
  loading.value = true
  progress.value = 0
  try {
    const source = await readBrowserWorkspace(selection, abort.signal, (percent) => {
      if (alive && generation === sequence) progress.value = percent
    })
    if (!alive || generation !== sequence) {
      source.close()
      return
    }
    candidate.value = source
  } catch (issue) {
    if (alive && generation === sequence && !abort.signal.aborted)
      error.value = new WorkspaceReadError(workspaceReadCode(issue))
  } finally {
    if (alive && generation === sequence) {
      loading.value = false
      controller = undefined
    }
  }
}
async function choose() {
  if (locked.value) return
  if (!picker) {
    folderInput.value?.click()
    return
  }
  picking.value = true
  error.value = ''
  try {
    const handle = await picker.call(window, { mode: 'read' })
    await read({ kind: 'directory', handle })
  } catch (issue) {
    if (alive && !(issue instanceof DOMException && issue.name === 'AbortError'))
      error.value = new WorkspaceReadError(workspaceReadCode(issue))
  } finally {
    if (alive) picking.value = false
  }
}
function selected(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length) void read({ kind: 'files', files })
}
async function activate(confirmed = false) {
  if (locked.value || !candidate.value) return
  const selected = candidate.value,
    scope = props.workspace.scope.value
  if (
    !(await (props.beforeChange?.() ?? true)) ||
    !alive ||
    props.workspace.scope.value !== scope ||
    candidate.value !== selected ||
    locked.value
  )
    return
  if (active.value?.changed && !confirmed) {
    confirm.value = 'replace'
    return
  }
  confirm.value = undefined
  const source = candidate.value
  candidate.value = undefined // Ownership transfers to the repository, including on failure.
  const repo = createBrowserRepository(source, () => {
    browserState.markChanged(repo.scope())
  })
  try {
    await props.workspace.replaceRepository(repo)
    browserState.open({
      scope: repo.scope(),
      id: source.snapshot.id,
      name: source.snapshot.name,
      revision: source.snapshot.revision,
      changed: false,
    })
    if (alive) emit('changed')
  } catch (issue) {
    if (alive) error.value = issue as Error
  }
}
async function finish(confirmed = false) {
  if (locked.value || !active.value) return
  const selected = active.value,
    scope = props.workspace.scope.value
  if (
    !(await (props.beforeChange?.() ?? true)) ||
    !alive ||
    props.workspace.scope.value !== scope ||
    active.value?.scope !== selected.scope ||
    locked.value
  )
    return
  if (active.value.changed && !confirmed) {
    confirm.value = 'close'
    return
  }
  confirm.value = undefined
  try {
    await props.workspace.replaceRepository(
      createRepository('repeaty', undefined, { compactHistory: true }),
    )
    browserState.clear()
    if (alive) emit('changed')
  } catch (issue) {
    if (alive) error.value = issue as Error
  }
}
onUnmounted(() => {
  alive = false
  cancel()
})
</script>

<template>
  <AppPage
    class="browser-workspace"
    :title="t('在浏览器中打开工作目录')"
    :description="t('查看本地卡片、材料和学习记录，无需上传或连接服务器。')"
  >
    <template #actions>
      <UiButton variant="primary" type="submit" :disabled="locked" @click="choose">
        <FolderOpen :size="19" />{{ t('打开本地工作目录') }}
      </UiButton>
      <UiButton
        variant="secondary"
        type="submit"
        v-if="picker"
        :disabled="locked"
        @click="folderInput?.click()"
      >
        {{ t('使用文件夹选择') }}
      </UiButton>
    </template>
    <input
      ref="folderInput"
      class="sr-only"
      type="file"
      webkitdirectory
      multiple
      :aria-label="t('选择工作目录文件夹')"
      :disabled="locked"
      @change="selected"
    />
    <div class="workspace-readonly-note">
      <span class="workspace-shield-badge" aria-hidden="true"><ShieldCheck :size="18" /></span>
      <p>{{ t('原目录只读。可在独立副本中复习和编辑，试用进度只保留在当前页面。') }}</p>
    </div>
    <p v-if="error" role="alert" class="workspace-read-error">{{ t(error) }}</p>
    <div v-if="loading" class="workspace-progress" role="status">
      <div>
        <span>{{ t('正在读取工作目录…') }}</span
        ><span class="workspace-progress-pct">{{ progress }}%</span>
      </div>
      <UiProgress :model-value="progress" :max="100" :aria-label="t('正在读取工作目录…')" />
      <UiButton variant="secondary" type="submit" @click="cancel"
        ><X :size="17" />{{ t('取消') }}</UiButton
      >
    </div>
    <section v-if="candidate" class="workspace-preview" :aria-label="t('工作目录预览')">
      <div class="workspace-preview-heading">
        <h2>{{ candidate.snapshot.name }}</h2>
        <span class="workspace-version-chip">{{ t('目录格式 {version}', { version: 3 }) }}</span>
      </div>
      <dl class="workspace-totals">
        <div>
          <dt><BookOpen :size="16" />{{ t('卡组') }}</dt>
          <dd>{{ candidate.snapshot.library.decks.length }}</dd>
        </div>
        <div>
          <dt><Layers :size="16" />{{ t('卡片') }}</dt>
          <dd>{{ candidate.snapshot.library.cards.length }}</dd>
        </div>
        <div>
          <dt><FileText :size="16" />{{ t('学习材料') }}</dt>
          <dd>{{ candidate.snapshot.library.sources.length }}</dd>
        </div>
        <div>
          <dt>{{ t('复习记录') }}</dt>
          <dd>{{ candidate.snapshot.library.reviews.length }}</dd>
        </div>
      </dl>
      <p>{{ t('使用桌面已接受的内容；尚未接受的外部编辑不会用于本次试用。') }}</p>
      <div class="workspace-actions">
        <UiButton variant="primary" type="submit" :disabled="locked" @click="activate()">
          {{ t('开始试用') }}
        </UiButton>
        <UiButton variant="secondary" type="submit" :disabled="locked" @click="cancel">
          {{ t('取消') }}
        </UiButton>
      </div>
    </section>
    <section
      v-if="active"
      class="workspace-preview workspace-active-trial"
      :aria-label="t('当前试用副本')"
    >
      <h2>{{ t('正在试用「{name}」', { name: active.name }) }}</h2>
      <p>{{ t('可以从侧栏进入卡片和材料。离开前，可在「数据与备份」中导出试用副本。') }}</p>
      <p>{{ t('文件更新、接受外部修改和自动检测请使用桌面版。') }}</p>
      <div class="workspace-actions">
        <UiButton variant="secondary" type="submit" :disabled="locked" @click="finish()">
          {{ t('返回浏览器学习库') }}
        </UiButton>
      </div>
    </section>
    <section v-else-if="!candidate" class="workspace-guide" :aria-label="t('使用说明')">
      <h2 class="workspace-guide-title">{{ t('使用说明') }}</h2>
      <ul class="workspace-guide-list">
        <li>
          <p class="workspace-folder-help">
            {{ t('先在桌面版中关闭学习库，再选择包含 workspace.json 的整个文件夹。') }}
          </p>
        </li>
        <li>
          <p class="workspace-folder-help">
            {{ t('打开试用副本不会覆盖已有的浏览器学习库。') }}
          </p>
        </li>
      </ul>
    </section>
    <p v-else class="workspace-folder-help">
      {{ t('先在桌面版中关闭学习库，再选择包含 workspace.json 的整个文件夹。') }}
    </p>
    <AppModal v-if="confirm" :title="t('结束当前试用')" :busy="locked" @close="confirm = undefined">
      <p>
        {{
          t('当前试用的修改将不再保留。需要保存时，请先到「数据与备份」导出副本。原目录不受影响。')
        }}
      </p>
      <div class="workspace-actions">
        <UiButton variant="secondary" type="submit" :disabled="locked" @click="confirm = undefined">
          {{ t('继续试用') }}
        </UiButton>
        <UiButton
          variant="primary"
          type="submit"
          :disabled="locked"
          @click="confirm === 'replace' ? activate(true) : finish(true)"
        >
          {{ t('结束试用') }}
        </UiButton>
      </div>
    </AppModal>
  </AppPage>
</template>

<style scoped>
h2 {
  font-family: var(--font-heading);
  font-size: var(--font-size-section);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-heading);
  margin: 0;
  overflow-wrap: anywhere;
}
p {
  font-size: var(--font-size-body);
  line-height: var(--line-height-ui);
}
.workspace-folder-help,
.workspace-preview > p {
  color: var(--ui-text-muted);
}
.workspace-readonly-note {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  margin-bottom: 1rem;
}
.workspace-readonly-note p {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text);
}
.workspace-shield-badge {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-sm);
  background: var(--app-selected);
  color: var(--green);
}
.workspace-guide {
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-lg);
  background: var(--ui-bg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.workspace-guide-title {
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--app-panel-mid);
  font-size: var(--font-size-meta);
  font-family: var(--font-ui);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text-muted);
}
.workspace-guide-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.workspace-guide-list li {
  padding: 0.875rem 1rem;
}
.workspace-guide-list li + li {
  border-top: 1px solid var(--ui-border-muted);
}
.workspace-guide-list p {
  margin: 0;
  font-size: var(--font-size-meta);
}
.workspace-folder-help {
  margin: 0.875rem 0 0;
}
.workspace-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.625rem;
  margin-top: 1.125rem;
}
.workspace-preview,
.workspace-progress {
  padding: 1.25rem 1.5rem;
  margin-top: 1rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-lg);
  background: var(--ui-bg);
  box-shadow: var(--shadow-card);
}
.workspace-active-trial {
  border-left: 1px solid var(--green);
}
.workspace-preview-heading,
.workspace-progress > div {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.75rem;
  align-items: center;
}
.workspace-version-chip,
.workspace-progress-pct {
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  background: var(--app-panel-mid);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}
.workspace-totals {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.625rem;
  margin: 1.125rem 0;
}
.workspace-totals > div {
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.workspace-totals dt {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  line-height: var(--line-height-ui);
}
.workspace-totals dd {
  font-family: var(--font-heading);
  font-size: var(--font-size-display);
  font-weight: var(--font-weight-semibold);
  margin: 0.25rem 0 0;
  color: var(--ui-text);
  font-variant-numeric: tabular-nums;
}
.workspace-preview > p {
  margin: 0.5rem 0 0;
  font-size: var(--font-size-meta);
}
.workspace-read-error {
  padding: 0.75rem 1rem;
  margin-top: 1rem;
  border: 1px solid var(--ui-error);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  color: var(--ui-error);
  font-size: var(--font-size-meta);
}
.workspace-progress progress {
  display: block;
  width: 100%;
  height: 8px;
  margin: 0.875rem 0;
  accent-color: var(--green);
}
@media (max-width: 760px) {
  .workspace-preview {
    padding: 1rem;
  }
  .workspace-totals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
