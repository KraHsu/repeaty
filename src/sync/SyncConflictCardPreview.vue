<script setup lang="ts">
import { computed } from 'vue'
import CardContent from '../components/CardContent.vue'
import MediaList from '../components/MediaList.vue'
import { noteTypes, type Media } from '../core/model'
import { t } from '../i18n'
import type { SyncConflictRecordPreview } from './ui'

interface Props {
  preview: SyncConflictRecordPreview
  media?: readonly Media[]
  getMedia?: (id: string) => Promise<Blob | undefined>
  compact?: boolean
}

const props = defineProps<Props>()

const kindBadge = computed(() => {
  if (props.preview.kind === 'source') return t('学习材料')
  if (props.preview.type === 'cloze') {
    const num = props.preview.variant?.startsWith('cloze:')
      ? Number(props.preview.variant.slice(6))
      : NaN
    return Number.isFinite(num) ? t('挖空 {number}', { number: num }) : t(noteTypes.cloze)
  }
  if (props.preview.type === 'reversed' && props.preview.variant === 'reverse') {
    return `${t(noteTypes.reversed)} · ${t('背面 → 正面')}`
  }
  return t(noteTypes[props.preview.type])
})

const hasMediaResolver = computed(() => Boolean(props.getMedia && props.media?.length))
</script>

<template>
  <div class="sync-card-preview" :class="{ 'sync-card-preview--compact': compact }">
    <div
      v-if="
        preview.kind === 'source'
          ? Boolean(preview.title)
          : Boolean(preview.deckName || kindBadge || preview.tags?.length)
      "
      class="sync-card-preview-meta"
    >
      <template v-if="preview.kind === 'source'">
        <span class="sync-preview-pill">{{ kindBadge }}</span>
        <strong v-if="preview.title" class="sync-preview-source-title">{{ preview.title }}</strong>
      </template>
      <template v-else>
        <span v-if="preview.deckName" class="sync-preview-pill sync-preview-pill--deck">{{
          preview.deckName
        }}</span>
        <span class="sync-preview-pill">{{ kindBadge }}</span>
        <span v-for="tag in preview.tags ?? []" :key="tag" class="sync-preview-pill"
          >#{{ tag }}</span
        >
      </template>
    </div>

    <template v-if="preview.kind === 'source'">
      <div class="sync-card-preview-face">
        <span class="sync-card-preview-label">{{ t('正文') }}</span>
        <div class="sync-card-preview-body">
          <CardContent
            v-if="preview.content.trim()"
            :text="preview.content"
            :format="preview.format"
            :get-media="getMedia"
          />
          <p v-else class="sync-card-preview-empty">—</p>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="sync-card-preview-face">
        <span class="sync-card-preview-label">{{ t('正面 · 问题') }}</span>
        <div class="sync-card-preview-body">
          <CardContent
            v-if="preview.front.trim()"
            :text="preview.front"
            :format="preview.format"
            :inline-media="preview.inlineMedia"
            :get-media="getMedia"
          />
          <p v-else-if="!preview.frontMedia?.length" class="sync-card-preview-empty">—</p>
          <MediaList
            v-if="preview.frontMedia?.length && hasMediaResolver"
            :ids="preview.frontMedia"
            :media="media!"
            :get-media="getMedia!"
          />
          <p v-else-if="preview.frontMedia?.length" class="sync-card-preview-empty">
            {{ t('{p0} 个媒体', { p0: preview.frontMedia.length }) }}
          </p>
        </div>
      </div>

      <div class="sync-card-preview-face sync-card-preview-face--back">
        <span class="sync-card-preview-label">{{ t('背面 · 答案') }}</span>
        <div class="sync-card-preview-body">
          <CardContent
            v-if="preview.back.trim()"
            :text="preview.back"
            :format="preview.format"
            :inline-media="preview.inlineMedia"
            :get-media="getMedia"
          />
          <p v-else-if="!preview.backMedia?.length" class="sync-card-preview-empty">—</p>
          <MediaList
            v-if="preview.backMedia?.length && hasMediaResolver"
            :ids="preview.backMedia"
            :media="media!"
            :get-media="getMedia!"
          />
          <p v-else-if="preview.backMedia?.length" class="sync-card-preview-empty">
            {{ t('{p0} 个媒体', { p0: preview.backMedia.length }) }}
          </p>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.sync-card-preview {
  display: grid;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--ui-bg);
  overflow: hidden;
  text-align: left;
}
.sync-card-preview--compact {
  border-color: var(--ui-border-muted);
  background: var(--app-panel-mid);
}
.sync-card-preview-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  padding: 0.55rem 0.875rem;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--app-panel-mid);
}
.sync-preview-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.45rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  background: var(--ui-bg);
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
  line-height: 1.4;
}
.sync-preview-pill--deck {
  color: var(--ui-text);
  font-weight: var(--font-weight-medium);
}
.sync-preview-source-title {
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.sync-card-preview-face {
  display: grid;
  gap: 0.35rem;
  padding: 0.75rem 0.875rem;
  min-width: 0;
}
.sync-card-preview-face--back {
  border-top: 1px solid var(--ui-border-muted);
}
.sync-card-preview-label {
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text-muted);
}
.sync-card-preview-body {
  min-width: 0;
  max-height: 15rem;
  overflow: auto;
  overscroll-behavior: contain;
  font-size: var(--font-size-control);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.sync-card-preview-body :deep(.card-content p:first-child) {
  margin-top: 0;
}
.sync-card-preview-body :deep(.card-content p:last-child) {
  margin-bottom: 0;
}
.sync-card-preview-empty {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
</style>
