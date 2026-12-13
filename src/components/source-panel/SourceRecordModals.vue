<script setup lang="ts">
import AppModal from '../AppModal.vue'
import { UiButton, UiInput, UiTextarea } from '../ui'
import { locale, t } from '../../i18n'
import type { SaveSourceExcerptInput, Source, SourceDetailsUpdate } from '../../core/source-data'

defineProps<{
  source?: Source
  versionsOpen: boolean
  detailsDraft?: Omit<SourceDetailsUpdate, 'position'>
  savingDetails: boolean
  excerptDraft?: { input: SaveSourceExcerptInput; token?: number }
  excerptTitle: string
  savingExcerpt: boolean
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
  closeDelete: []
  confirmDelete: []
}>()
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
.source-delete {
  padding: 1.25rem 1.75rem;
  line-height: var(--line-height-ui);
}
@media (max-width: 720px) {
  .source-excerpt-form,
  .source-details-form,
  .source-delete {
    padding: 1rem;
  }
}
</style>
