<script setup lang="ts">
import { computed } from 'vue'
import { Check, FileText } from '@lucide/vue'
import CardContent from '../components/CardContent.vue'
import { UiButton, UiInput } from '../components/ui'
import type { Library } from '../core/model'
import { t } from '../i18n'
import type { ChangeStatus, FileChange } from '../workspace/changes'
import type { computeLineDiff } from './text-diff'
import type { WorkspaceFileDisplay } from './workspace-file-display'

export type InspectorViewMode = 'preview' | 'working' | 'diff' | 'accepted'

interface FileEntry {
  file: FileChange
  display: WorkspaceFileDisplay
}

interface Props {
  files: readonly FileChange[]
  visibleEntries: readonly FileEntry[]
  filteredCount: number
  pendingCount: number
  fileScope: 'all' | 'pending'
  query: string
  page: number
  pages: number
  selected: string
  current: FileChange | undefined
  currentDisplay: WorkspaceFileDisplay | undefined
  viewMode: InspectorViewMode
  raw: string
  diff: ReturnType<typeof computeLineDiff>
  canAccept: boolean
  canRemove: boolean
  locked: boolean
  labels: Record<ChangeStatus, string>
  reasonText: (reason: string) => string
  library: Library
  getMedia?: (id: string) => Promise<Blob | undefined>
}

const props = defineProps<Props>()

const emit = defineEmits<{
  'update:query': [value: string]
  'update:page': [value: number]
  'update:viewMode': [value: InspectorViewMode]
  setScope: [scope: 'all' | 'pending']
  selectFile: [path: string]
  accept: []
  remove: []
}>()

const hasPreview = computed(() => Boolean(props.currentDisplay?.preview))
</script>

<template>
  <div class="workspace-inspector">
    <div class="workspace-files">
      <div class="workspace-file-search">
        <label for="workspace-file-search">{{ t('查找文件') }}</label>
        <span class="form-note">{{ t('文件数：{count}', { count: filteredCount }) }}</span>
      </div>
      <div class="workspace-file-scope" :aria-label="t('文件检查')">
        <UiButton
          variant="ghost"
          type="button"
          :class="{ selected: fileScope === 'all' }"
          :aria-pressed="fileScope === 'all'"
          @click="emit('setScope', 'all')"
        >
          {{ t('全部') }} <span class="workspace-scope-count">{{ files.length }}</span>
        </UiButton>
        <UiButton
          variant="ghost"
          type="button"
          :class="{ selected: fileScope === 'pending' }"
          :aria-pressed="fileScope === 'pending'"
          @click="emit('setScope', 'pending')"
        >
          {{ t('待处理') }} <span class="workspace-scope-count">{{ pendingCount }}</span>
        </UiButton>
      </div>
      <UiInput
        id="workspace-file-search"
        :model-value="query"
        :placeholder="t('搜索标题或文件路径')"
        @update:model-value="
          (val) => {
            emit('update:query', String(val))
            emit('update:page', 1)
          }
        "
      />
      <div class="workspace-file-list" :aria-label="t('文件检查')">
        <UiButton
          v-for="entry in visibleEntries"
          :key="entry.file.path"
          variant="ghost"
          type="button"
          class="workspace-file"
          :class="{ selected: selected === entry.file.path }"
          :aria-pressed="selected === entry.file.path"
          @click="emit('selectFile', entry.file.path)"
        >
          <FileText :size="17" aria-hidden="true" />
          <span class="workspace-file-info">
            <strong class="workspace-file-title">{{ entry.display.title }}</strong>
            <span class="workspace-file-meta">
              <span v-if="entry.display.subtitle" class="workspace-file-tag">{{
                t(entry.display.subtitle)
              }}</span>
              <span class="workspace-file-status" :data-state="entry.file.status">{{
                t(labels[entry.file.status])
              }}</span>
            </span>
            <span class="workspace-file-path">{{ entry.file.path }}</span>
          </span>
        </UiButton>
        <p v-if="!visibleEntries.length" class="workspace-no-match form-note">
          {{
            t(
              fileScope === 'pending' && !query && !pendingCount
                ? '暂无待处理的文件'
                : '没有匹配的文件',
            )
          }}
        </p>
      </div>
      <div v-if="pages > 1" class="workspace-actions workspace-pager">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="page === 1"
          @click="emit('update:page', page - 1)"
        >
          {{ t('上一页') }}</UiButton
        ><span>{{ page }} / {{ pages }}</span
        ><UiButton
          variant="secondary"
          type="button"
          :disabled="page === pages"
          @click="emit('update:page', page + 1)"
        >
          {{ t('下一页') }}
        </UiButton>
      </div>
    </div>

    <div class="workspace-document">
      <header class="workspace-document-heading">
        <div>
          <div class="workspace-document-title-row">
            <h3>{{ currentDisplay?.title ?? t('选择文件') }}</h3>
            <span v-if="currentDisplay?.subtitle" class="workspace-document-kind">{{
              t(currentDisplay.subtitle)
            }}</span>
          </div>
          <p v-if="current" class="workspace-document-path">{{ current.path }}</p>
        </div>
        <span v-if="current" class="workspace-document-status" :data-state="current.status">{{
          t(labels[current.status])
        }}</span>
      </header>
      <div v-if="current" class="workspace-document-toolbar">
        <div class="workspace-versions" :aria-label="t('选择文件')">
          <UiButton
            v-if="hasPreview"
            variant="ghost"
            type="button"
            :class="{ selected: viewMode === 'preview' }"
            :aria-pressed="viewMode === 'preview'"
            @click="emit('update:viewMode', 'preview')"
          >
            {{ t('渲染预览') }}</UiButton
          ><UiButton
            variant="ghost"
            type="button"
            :class="{ selected: viewMode === 'working' }"
            :aria-pressed="viewMode === 'working'"
            @click="emit('update:viewMode', 'working')"
          >
            {{ t('磁盘上的新版本') }}</UiButton
          ><UiButton
            variant="ghost"
            type="button"
            :class="{ selected: viewMode === 'diff' }"
            :aria-pressed="viewMode === 'diff'"
            @click="emit('update:viewMode', 'diff')"
          >
            {{ t('差异对比')
            }}<span v-if="diff.hasChanges" class="workspace-diff-counts"
              ><span v-if="diff.added" class="diff-add-count">+{{ diff.added }}</span
              ><span v-if="diff.removed" class="diff-remove-count">-{{ diff.removed }}</span></span
            ></UiButton
          ><UiButton
            variant="ghost"
            type="button"
            :class="{ selected: viewMode === 'accepted' }"
            :aria-pressed="viewMode === 'accepted'"
            @click="emit('update:viewMode', 'accepted')"
          >
            {{ t('当前学习用的版本') }}</UiButton
          >
        </div>
        <div class="workspace-actions">
          <UiButton
            v-if="canAccept"
            variant="primary"
            type="button"
            :disabled="locked"
            @click="emit('accept')"
          >
            <Check :size="18" aria-hidden="true" />{{ t('接受修改') }}
          </UiButton>
          <UiButton
            v-if="canRemove"
            variant="danger"
            type="button"
            :disabled="locked"
            @click="emit('remove')"
          >
            {{ t('移除这条笔记') }}
          </UiButton>
        </div>
      </div>

      <div v-if="current" class="workspace-document-body">
        <p v-if="current.reason" class="workspace-reason" role="status">
          {{ reasonText(current.reason) }}
        </p>
        <p v-else-if="current.status === 'unregistered'" class="workspace-reason" role="status">
          {{ t('文件里缺少 Repeaty 标记，无法与原卡片对应。接受后会为它分配新标记。') }}
        </p>
        <p
          v-if="current.identity?.kind === 'source' && current.status !== 'unchanged'"
          class="form-note"
        >
          {{ t('接受新版本后，已有摘录继续引用原版。阅读安排保持不变。') }}
        </p>

        <div
          v-if="viewMode === 'preview' && currentDisplay?.preview"
          class="workspace-rendered-preview"
          tabindex="0"
          :aria-label="t('渲染预览')"
        >
          <template v-if="currentDisplay.preview.kind === 'note'">
            <section class="workspace-preview-face">
              <span class="workspace-preview-label">{{ t('正面 · 问题') }}</span>
              <CardContent
                v-if="currentDisplay.preview.front?.trim()"
                :text="currentDisplay.preview.front"
                :format="currentDisplay.preview.format"
                :inline-media="currentDisplay.preview.inlineMedia"
                :get-media="getMedia"
              />
              <p v-else class="form-note">—</p>
            </section>
            <section class="workspace-preview-face workspace-preview-face--back">
              <span class="workspace-preview-label">{{ t('背面 · 答案') }}</span>
              <CardContent
                v-if="currentDisplay.preview.back?.trim()"
                :text="currentDisplay.preview.back"
                :format="currentDisplay.preview.format"
                :inline-media="currentDisplay.preview.inlineMedia"
                :get-media="getMedia"
              />
              <p v-else class="form-note">—</p>
            </section>
            <div v-if="currentDisplay.preview.tags?.length" class="workspace-preview-tags">
              <span
                v-for="tag in currentDisplay.preview.tags"
                :key="tag"
                class="workspace-preview-tag"
                >#{{ tag }}</span
              >
            </div>
          </template>
          <template v-else>
            <section class="workspace-preview-face">
              <span class="workspace-preview-label">{{ t('正文') }}</span>
              <CardContent
                v-if="currentDisplay.preview.body?.trim()"
                :text="currentDisplay.preview.body"
                :format="currentDisplay.preview.format"
                :get-media="getMedia"
              />
              <p v-else class="form-note">—</p>
            </section>
          </template>
        </div>

        <div
          v-else-if="viewMode === 'diff'"
          class="workspace-diff"
          tabindex="0"
          :aria-label="t('差异对比')"
        >
          <p v-if="!diff.hasChanges" class="workspace-diff-empty">
            {{ t('暂无内容差异。') }}
          </p>
          <div v-else class="workspace-diff-lines">
            <div
              v-for="(line, index) in diff.lines"
              :key="index"
              class="workspace-diff-line"
              :class="`is-${line.kind}`"
            >
              <span class="workspace-diff-num" aria-hidden="true">{{ line.oldLine ?? '' }}</span>
              <span class="workspace-diff-num" aria-hidden="true">{{ line.newLine ?? '' }}</span>
              <span class="workspace-diff-sign" aria-hidden="true">{{
                line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '
              }}</span>
              <span class="workspace-diff-text">{{ line.text }}</span>
            </div>
          </div>
        </div>

        <pre
          v-else
          class="workspace-raw"
          tabindex="0"
          :aria-label="t(viewMode === 'accepted' ? '当前学习用的版本' : '磁盘上的新版本')"
          >{{ raw }}</pre>
      </div>

      <div v-else class="workspace-empty">
        <FileText :size="28" aria-hidden="true" />
        <p>{{ t('选择左侧文件，预览内容或对比磁盘上的修改。') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped src="../styles/workspace.css"></style>
