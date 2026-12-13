<script setup lang="ts">
import { computed, ref } from 'vue'
import { Upload } from '@lucide/vue'
import AppModal from '../AppModal.vue'
import { UiButton, UiInput, UiSelect, UiTextarea } from '../ui'
import { locale, t, type DisplayMessage } from '../../i18n'
import {
  MAX_SOURCE_CHARACTERS,
  type SaveSourceExcerptInput,
  type Source,
  type SourceDetailsUpdate,
  type SourceInput,
} from '../../core/source-data'

defineProps<{
  source?: Source
  versionsOpen: boolean
  detailsDraft?: Omit<SourceDetailsUpdate, 'position'>
  savingDetails: boolean
  excerptDraft?: { input: SaveSourceExcerptInput; token?: number }
  excerptTitle: string
  savingExcerpt: boolean
  importing: boolean
  readingFile: boolean
  importError: DisplayMessage
  importForm: SourceInput
  deleting: boolean
  linkedCount: number
  hasChildExcerpts: boolean
  busy: boolean
  actionError?: string
}>()

const emit = defineEmits<{
  closeVersions: []
  openVersion: [mediaId: string]
  closeDetails: []
  'update:detailsTitle': [value: string]
  'update:detailsUrl': [value: string]
  saveDetails: []
  closeExcerpt: []
  'update:excerptTitle': [value: string]
  saveExcerpt: []
  closeImport: []
  fileSelected: [file: File | undefined]
  'update:importField': [field: keyof SourceInput, value: string]
  submitImport: []
  closeDelete: []
  confirmDelete: []
}>()

const fileInput = ref<HTMLInputElement>()

const formatItems = computed(() => [
  { label: 'Markdown', value: 'markdown' },
  { label: t('纯文本'), value: 'plain' },
])

function onFileChange(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  emit('fileSelected', file)
}
</script>

<template>
  <AppModal v-if="versionsOpen && source" :title="t('历史版本')" @close="emit('closeVersions')">
    <p>{{ t('旧版正文和阅读位置保留。查看旧版不会改变当前阅读进度。') }}</p>
    <ul class="source-version-list">
      <li v-for="(version, index) in source.versions" :key="version.mediaId">
        <UiButton variant="secondary" type="button" @click="emit('openVersion', version.mediaId)">
          {{
            t('版本 {number} · {date}', {
              number: index + 1,
              date: new Date(version.acceptedAt).toLocaleString(locale),
            })
          }}</UiButton
        ><span v-if="version.reading" class="form-note">{{
          t('阅读位置：{offset}', { offset: version.reading.offset })
        }}</span>
      </li>
    </ul>
  </AppModal>
  <AppModal
    v-if="detailsDraft"
    :title="t('编辑材料信息')"
    :busy="busy || savingDetails"
    :error="actionError"
    @close="emit('closeDetails')"
  >
    <form class="editor-form source-details-form" @submit.prevent="emit('saveDetails')">
      <label for="source-details-title">{{ t('材料标题') }}</label>
      <UiInput
        id="source-details-title"
        :model-value="detailsDraft.details.title"
        required
        maxlength="160"
        :disabled="busy || savingDetails"
        @update:model-value="emit('update:detailsTitle', String($event ?? ''))"
      />
      <label for="source-details-url">{{ t('来源链接（可选）') }}</label>
      <UiInput
        id="source-details-url"
        :model-value="detailsDraft?.details.url ?? ''"
        type="url"
        maxlength="2048"
        placeholder="https://"
        :disabled="busy || savingDetails"
        @update:model-value="emit('update:detailsUrl', String($event ?? ''))"
      />
      <p class="form-note">{{ t('操作前会保存快照，可在「数据与备份」中恢复。') }}</p>
      <div class="form-actions">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy || savingDetails"
          @click="emit('closeDetails')"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy || savingDetails">
          {{ t('保存材料信息') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
  <AppModal
    v-if="excerptDraft"
    wide
    :title="t('保存为摘录')"
    :busy="busy || savingExcerpt"
    :error="actionError"
    @close="emit('closeExcerpt')"
  >
    <form class="editor-form source-excerpt-form" @submit.prevent="emit('saveExcerpt')">
      <label for="excerpt-title">{{ t('摘录标题') }}</label>
      <UiInput
        id="excerpt-title"
        :model-value="excerptTitle"
        required
        maxlength="160"
        :disabled="busy || savingExcerpt"
        @update:model-value="emit('update:excerptTitle', String($event ?? ''))"
      />
      <label for="excerpt-body">{{ t('选中的原文') }}</label>
      <UiTextarea
        id="excerpt-body"
        :model-value="excerptDraft.input.excerpt.quote"
        readonly
        rows="8"
      />
      <p class="form-note">{{ t('摘录会加入待阅读列表，可单独阅读和制卡。') }}</p>
      <div class="form-actions">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy || savingExcerpt"
          @click="emit('closeExcerpt')"
        >
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="primary" type="submit" :disabled="busy || savingExcerpt">
          {{ t('保存摘录') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
  <AppModal
    v-if="importing"
    wide
    :title="t('导入材料')"
    :busy="busy || readingFile"
    :error="actionError"
    @close="emit('closeImport')"
  >
    <form class="editor-form source-import-form" @submit.prevent="emit('submitImport')">
      <p class="form-note">
        {{ t('支持 UTF-8 文本和 Markdown，文件最大 1 MB，正文最多 250000 个字符。') }}
      </p>
      <input
        id="source-file"
        ref="fileInput"
        class="sr-only"
        type="file"
        accept=".txt,.md,.markdown,text/plain,text/markdown"
        :disabled="busy || readingFile"
        :aria-label="t('选择材料文件')"
        @change="onFileChange"
      /><UiButton
        variant="secondary"
        type="button"
        class="attachment-button"
        :disabled="busy || readingFile"
        @click="fileInput?.click()"
      >
        <Upload :size="18" />{{ t('选择材料文件') }}</UiButton
      ><label for="source-title">{{ t('材料标题') }}</label
      ><UiInput
        id="source-title"
        :model-value="importForm.title"
        required
        maxlength="160"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'title', String($event ?? ''))"
      /><label for="source-url">{{ t('来源链接（可选）') }}</label
      ><UiInput
        id="source-url"
        :model-value="importForm.url"
        type="url"
        maxlength="2048"
        placeholder="https://"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'url', String($event ?? ''))"
      /><label for="source-format">{{ t('内容格式') }}</label
      ><UiSelect
        id="source-format"
        :items="formatItems"
        :model-value="importForm.format"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'format', String($event ?? 'markdown'))"
      /><label for="source-content">{{ t('粘贴正文') }}</label
      ><UiTextarea
        id="source-content"
        :model-value="importForm.content"
        required
        rows="10"
        :maxlength="MAX_SOURCE_CHARACTERS"
        :disabled="busy || readingFile"
        @update:model-value="emit('update:importField', 'content', String($event ?? ''))"
      />
      <p v-if="readingFile" role="status">{{ t('正在读取原文…') }}</p>
      <p v-if="importError" class="import-warning" role="alert">{{ t(importError) }}</p>
      <div class="form-actions">
        <UiButton variant="secondary" type="button" :disabled="busy" @click="emit('closeImport')">
          {{ t('取消') }}</UiButton
        ><UiButton variant="primary" type="submit" :disabled="busy || readingFile">
          {{ t('保存材料') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
  <AppModal
    v-if="deleting && source"
    :title="t('删除材料？')"
    :busy="busy"
    :error="actionError"
    @close="emit('closeDelete')"
  >
    <div class="source-delete">
      <p>
        {{
          t(
            '将删除「{title}」的原文快照，并解除 {count} 条笔记的来源关联。卡片内容和复习进度保留。',
            { title: source.title, count: linkedCount },
          )
        }}
      </p>
      <p v-if="hasChildExcerpts" class="form-note">
        {{ t('由此保存的摘录仍保留，出处关联会解除。') }}
      </p>
      <p class="form-note">{{ t('操作前会保存快照，可在「数据与备份」中恢复。') }}</p>
      <div class="form-actions">
        <UiButton variant="secondary" type="button" :disabled="busy" @click="emit('closeDelete')">
          {{ t('取消') }}</UiButton
        ><UiButton variant="danger" type="button" :disabled="busy" @click="emit('confirmDelete')">
          {{ t('确认删除') }}
        </UiButton>
      </div>
    </div>
  </AppModal>
</template>

<style scoped>
.source-excerpt-form,
.source-details-form {
  padding: 1.25rem 1.75rem;
  overflow: auto;
}
.source-excerpt-form textarea {
  --ui-textarea-min-height: 10rem;
  max-height: 35vh;
  white-space: pre-wrap;
  line-height: var(--line-height-ui);
}
.source-import-form {
  overflow: auto;
  padding: 1.25rem 1.75rem;
}
.source-import-form .form-actions {
  position: sticky;
  bottom: -1.25rem;
  margin-inline: -1.75rem;
  margin-block-end: -1.25rem;
  padding-inline: 1.75rem;
  padding-block-end: 1rem;
  background: var(--ui-bg);
  border-top: 1px solid var(--ui-border);
  box-shadow: none;
}
.source-import-form .attachment-button {
  justify-self: start;
}
.source-import-form input[type='file'] {
  width: 1px;
  min-height: 0;
  height: 1px;
}
.source-delete {
  padding: 1.25rem 1.75rem;
  line-height: var(--line-height-ui);
}
@media (max-width: 720px) {
  .source-import-form,
  .source-excerpt-form,
  .source-details-form,
  .source-delete {
    padding: 1rem;
  }
  .source-import-form .form-actions {
    bottom: -1rem;
    margin-inline: -1rem;
    margin-block-end: -1rem;
    padding-inline: 1rem;
  }
}
</style>
