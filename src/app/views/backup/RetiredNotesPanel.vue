<script setup lang="ts">
/**
 * Desktop-only: 已移除的笔记 (retired notes) inside 备份与恢复 → 存储空间. Only WorkspaceRecovery
 * imports it, so the static web bundle never pulls in the native workspace API.
 */
import { computed, onMounted, onUnmounted, reactive, shallowRef, useId, watch } from 'vue'
import { z } from 'zod'
import { ArchiveRestore } from '@lucide/vue'
import AppModal from '../../../components/AppModal.vue'
import { UiButton, UiCheckbox, UiInput, UiSelect } from '../../../components/ui'
import { t, validationMessage, type DisplayMessage } from '../../../i18n'
import type { NoteInput } from '../../../core/model'
import {
  noteLifecycle,
  retiredSummarySchema,
  type RetiredNote,
  type RetiredSummary,
} from '../../../core/retirement'
import { formatBytes, formatFullDateTime, formatRelativeTime } from '../../../core/format-time'
import { workspacePathKey } from '../../../workspace/changes'
import { registerWorkspaceNote, WorkspaceFormatError } from '../../../workspace/markdown'
import { nativeError, workspaceApi, workspaceStatus } from '../../../desktop/workspaces'
import type { DocumentWrite } from '../../../desktop/repository'
import { useOptionalApplication } from '../../context'

const props = defineProps<{ highlight?: string[] }>()
const emit = defineEmits<{ changed: [] }>()
const app = useOptionalApplication()
const workspace = app?.workspace
const formId = `${useId()}-retired`

const archived = shallowRef<{ notes: RetiredSummary[]; total: number }>({ notes: [], total: 0 })
const query = shallowRef('')
const page = shallowRef(1)
const loading = shallowRef(false)
const error = shallowRef<DisplayMessage>('')
const selected = shallowRef<string[]>([])
let alive = true
let ticket = 0
onUnmounted(() => {
  alive = false
  ticket++
})
const locked = computed(() => loading.value || !!workspace?.busy.value)

async function load(nextPage = 1) {
  const active = workspaceStatus.value?.active
  if (!active) return
  const current = ++ticket
  loading.value = true
  error.value = ''
  try {
    const value = z
      .object({
        notes: z.array(retiredSummarySchema).max(50),
        total: z.number().int().nonnegative(),
      })
      .parse(
        await workspaceApi('workspace_read', {
          token: active.token,
          request: { type: 'retired-list', query: query.value, offset: (nextPage - 1) * 50 },
        }),
      )
    if (!alive || current !== ticket) return
    const last = Math.max(1, Math.ceil(value.total / 50))
    if (nextPage > last && value.total) {
      loading.value = false
      await load(last)
      return
    }
    archived.value = value
    page.value = nextPage
    selected.value = selected.value.filter((id) => value.notes.some((note) => note.id === id))
  } catch (issue) {
    if (alive && current === ticket) error.value = issue instanceof Error ? issue : String(issue)
  } finally {
    if (alive && current === ticket) loading.value = false
  }
}
onMounted(() => void load())
watch(
  () => workspaceStatus.value?.active?.token,
  () => {
    ticket++
    archived.value = { notes: [], total: 0 }
    selected.value = []
    restoring.value = undefined
    previewing.value = undefined
    purging.value = undefined
  },
)
function toggle(id: string, checked: boolean | 'indeterminate') {
  selected.value =
    checked === true
      ? [...selected.value.filter((value) => value !== id), id]
      : selected.value.filter((value) => value !== id)
}

// Preview.
const previewing = shallowRef<{ summary: RetiredSummary; note: RetiredNote }>()
async function preview(summary: RetiredSummary) {
  if (!workspace) return
  error.value = ''
  try {
    const note = await workspace.readRetiredNote(summary.id)
    if (alive) previewing.value = { summary, note }
  } catch (issue) {
    if (alive) error.value = issue instanceof Error ? issue : String(issue)
  }
}

// Restore (same lifecycle as accepting an external file; the original path is rewritten).
const restoring = shallowRef<{ id: string; raw: string; retired: RetiredNote }>()
const restoreError = shallowRef<DisplayMessage>('')
const form = reactive({
  deckId: '',
  type: 'basic' as NoteInput['type'],
  format: 'markdown' as 'plain' | 'markdown',
  path: '',
})
async function prepareRestore(id: string) {
  if (!workspace) return
  error.value = ''
  restoreError.value = ''
  previewing.value = undefined
  try {
    const retired = await workspace.readRetiredNote(id)
    if (!retired.note || !retired.document) throw nativeError('not-found')
    const decks = workspace.library.value.decks
    const deckId = retired.note.deckId
    form.deckId = decks.some((deck) => deck.id === deckId) ? deckId : (decks[0]?.id ?? '')
    form.type = retired.note.type
    form.format = retired.note.format ?? 'markdown'
    form.path = retired.document.path
    if (alive) restoring.value = { id, raw: retired.document.raw, retired }
  } catch (issue) {
    if (alive) error.value = issue instanceof Error ? issue : String(issue)
  }
}
function actionError(issue: unknown): DisplayMessage {
  if (issue instanceof z.ZodError) return validationMessage(issue)
  if (issue instanceof WorkspaceFormatError) return '文件格式或引用无效，请检查后重新扫描。'
  return issue instanceof Error ? issue : '内容无效，修改未保存。'
}
const proposal = computed(() => {
  const value = restoring.value
  if (!value || !workspace) return undefined
  try {
    if (!workspace.library.value.decks.length)
      return { error: '请先创建卡组，再添加或恢复笔记。' as DisplayMessage }
    if (
      !form.path.startsWith('notes/') ||
      !form.path.endsWith('.md') ||
      !workspacePathKey(form.path)
    )
      throw new Error(t('文件路径必须位于 notes/ 下，并以 .md 结尾。'))
    const doc = registerWorkspaceNote(value.raw, {
      id: value.id,
      deckId: form.deckId,
      type: form.type,
      format: form.format,
    })
    if (doc.content.kind !== 'note') throw nativeError('invalid-data')
    const previous = value.retired.note
    const input: NoteInput = {
      deckId: form.deckId,
      type: form.type,
      format: form.format,
      plugin: doc.header.plugin,
      front: doc.content.front,
      back: doc.content.back,
      tags: Array.isArray(doc.properties.tags)
        ? (doc.properties.tags as string[])
        : (previous?.tags ?? []),
      frontMedia: doc.header.frontMedia?.map((media) => media.id) ?? previous?.frontMedia ?? [],
      backMedia: doc.header.backMedia?.map((media) => media.id) ?? previous?.backMedia ?? [],
      excerpt: previous?.excerpt,
      inlineMedia: previous?.inlineMedia,
    }
    const plan = noteLifecycle(workspace.library.value, input, value.id, value.retired, true)
    return { input, doc, plan }
  } catch (issue) {
    return { error: actionError(issue) }
  }
})
const restoreBusy = shallowRef(false)
async function confirmRestore() {
  const value = restoring.value
  const prepared = proposal.value
  if (!value || !workspace || !prepared || 'error' in prepared) return
  const document: DocumentWrite = {
    kind: 'note',
    id: value.id,
    path: form.path,
    raw: prepared.doc!.raw,
    expectedHash: null,
    missing: true,
  }
  restoreBusy.value = true
  restoreError.value = ''
  try {
    await workspace.acceptExternalNote(value.id, prepared.input!, document)
    if (!alive) return
    restoring.value = undefined
    emit('changed')
    await load(page.value)
  } catch (issue) {
    if (alive) restoreError.value = actionError(issue)
  } finally {
    if (alive) restoreBusy.value = false
  }
}

// Permanent delete (D1): only content that is already removed, after an explicit confirmation.
const purging = shallowRef<RetiredSummary[]>()
const purgeBusy = shallowRef(false)
const purgeError = shallowRef<DisplayMessage>('')
function askPurge(ids: string[]) {
  purgeError.value = ''
  purging.value = archived.value.notes.filter((note) => ids.includes(note.id))
}
async function confirmPurge() {
  const targets = purging.value
  if (!targets?.length || !workspace) return
  purgeBusy.value = true
  purgeError.value = ''
  try {
    const result = await workspace.purgeRetiredNotes(targets.map((note) => note.id))
    if (!alive) return
    purging.value = undefined
    selected.value = []
    if (app)
      app.notice.value = {
        text: t('已永久删除 {count} 条笔记，释放 {size}', {
          count: result.purged,
          size: formatBytes(result.freedBytes),
        }),
        error: false,
      }
    emit('changed')
    await load(page.value)
  } catch (issue) {
    if (alive) purgeError.value = issue instanceof Error ? issue : String(issue)
  } finally {
    if (alive) purgeBusy.value = false
  }
}
const deckItems = computed(() =>
  (workspace?.library.value.decks ?? []).map((deck) => ({ label: deck.name, value: deck.id })),
)
function plain(text: string | undefined) {
  return (text ?? '').replace(/<!--[\s\S]*?-->/g, '').trim()
}
</script>

<template>
  <section
    id="backup-retired-notes"
    class="bk-section workspace-retired"
    aria-labelledby="bk-retired-title"
    :aria-busy="loading || restoreBusy || purgeBusy"
  >
    <div class="bk-section-head">
      <h2 id="bk-retired-title" class="bk-section-title">{{ t('已移除的笔记') }}</h2>
      <span class="bk-section-meta">{{ t('共 {count} 条', { count: archived.total }) }}</span>
    </div>
    <div class="bk-card">
      <p class="bk-card-text">
        {{
          t(
            '外部删除的笔记会保留卡片、调度和复习记录，可以恢复后继续学习；永久删除后无法找回，但不影响其他内容。',
          )
        }}
      </p>
      <form class="bk-toolbar" @submit.prevent="load()">
        <label class="sr-only" :for="`${formId}-search`">{{ t('查找已移除的笔记') }}</label>
        <UiInput
          :id="`${formId}-search`"
          v-model="query"
          class="bk-toolbar-search w-auto"
          icon="i-lucide-search"
          :placeholder="t('查找已移除的笔记')"
          :aria-label="t('查找已移除的笔记')"
          :disabled="locked"
        />
        <UiButton variant="secondary" type="submit" :disabled="locked">{{ t('查找') }}</UiButton>
        <span class="bk-toolbar-spacer" />
        <UiButton
          variant="ghost"
          class="bk-quiet-danger"
          :disabled="locked || !selected.length"
          @click="askPurge(selected)"
        >
          {{ t('永久删除所选…') }}
        </UiButton>
      </form>
      <p v-if="error" class="import-warning" role="alert">{{ t(error) }}</p>
      <ul v-if="archived.notes.length" class="bk-group workspace-retired-list">
        <li
          v-for="entry in archived.notes"
          :key="entry.id"
          class="bk-row workspace-retired-entry"
          :class="{ 'is-highlighted': props.highlight?.includes(entry.id) }"
        >
          <UiCheckbox
            :model-value="selected.includes(entry.id)"
            :aria-label="t('选择 {title}', { title: entry.title })"
            :disabled="locked"
            @update:model-value="toggle(entry.id, $event)"
          />
          <div class="bk-row-main">
            <p class="bk-row-title" :title="entry.title">{{ entry.title }}</p>
            <p class="bk-row-sub bk-num">
              {{ t('{count} 张卡片', { count: entry.cards }) }} ·
              <span :title="formatFullDateTime(entry.retiredAt)">{{
                t('移除于 {time}', { time: formatRelativeTime(entry.retiredAt) })
              }}</span>
              <template v-if="entry.path"> · {{ entry.path }}</template>
            </p>
          </div>
          <div class="bk-row-actions">
            <UiButton variant="ghost" :disabled="locked" @click="preview(entry)">
              {{ t('预览') }}
            </UiButton>
            <UiButton variant="secondary" :disabled="locked" @click="prepareRestore(entry.id)">
              {{ t('恢复笔记') }}
            </UiButton>
          </div>
        </li>
      </ul>
      <p v-else-if="!loading" class="bk-card-text">
        {{ t(query ? '没有匹配的已移除笔记。' : '暂无已移除的笔记。') }}
      </p>
      <div v-if="archived.total > 50" class="bk-toolbar">
        <UiButton variant="secondary" :disabled="locked || page === 1" @click="load(page - 1)">
          {{ t('上一页') }}
        </UiButton>
        <span class="bk-num bk-section-meta"
          >{{ page }} / {{ Math.ceil(archived.total / 50) }}</span
        >
        <UiButton
          variant="secondary"
          :disabled="locked || page * 50 >= archived.total"
          @click="load(page + 1)"
        >
          {{ t('下一页') }}
        </UiButton>
      </div>
    </div>

    <AppModal
      v-if="previewing"
      :title="previewing.summary.title"
      size="md"
      @close="previewing = undefined"
    >
      <div class="bk-retired-preview">
        <p class="bk-meta-line">
          {{ t('{count} 张卡片', { count: previewing.summary.cards }) }} ·
          {{ formatFullDateTime(previewing.summary.retiredAt) }}
          <template v-if="previewing.summary.path"> · {{ previewing.summary.path }}</template>
        </p>
        <p class="bk-inspector-label">{{ t('正面') }}</p>
        <p class="bk-retired-text">{{ plain(previewing.note.note?.front) || '—' }}</p>
        <p class="bk-inspector-label">{{ t('背面') }}</p>
        <p class="bk-retired-text">{{ plain(previewing.note.note?.back) || '—' }}</p>
      </div>
      <template #footer>
        <UiButton variant="secondary" @click="previewing = undefined">{{ t('关闭') }}</UiButton>
        <UiButton variant="primary" @click="prepareRestore(previewing.summary.id)">
          <ArchiveRestore :size="16" aria-hidden="true" />{{ t('恢复笔记') }}
        </UiButton>
      </template>
    </AppModal>

    <AppModal
      v-if="restoring"
      :title="t('恢复笔记')"
      size="md"
      :busy="restoreBusy"
      :error="restoreError ? t(restoreError) : undefined"
      @close="restoring = undefined"
    >
      <form :id="`${formId}-restore`" class="sheet-form" @submit.prevent="confirmRestore">
        <div class="sheet-group">
          <div class="sheet-row sheet-row-fill">
            <label class="sheet-row-label" :id="`${formId}-deck`">{{ t('所属卡组') }}</label>
            <div class="sheet-row-control">
              <UiSelect
                v-model="form.deckId"
                :items="deckItems"
                :aria-labelledby="`${formId}-deck`"
                :disabled="restoreBusy"
              />
            </div>
          </div>
          <div class="sheet-row sheet-row-fill">
            <label class="sheet-row-label" :id="`${formId}-type`">{{ t('笔记类型') }}</label>
            <div class="sheet-row-control">
              <UiSelect
                v-model="form.type"
                :items="[
                  { label: t('正反面'), value: 'basic' },
                  { label: t('双向卡'), value: 'reversed' },
                  { label: t('挖空卡'), value: 'cloze' },
                  ...(form.type === 'plugin' ? [{ label: t('插件题目'), value: 'plugin' }] : []),
                ]"
                :aria-labelledby="`${formId}-type`"
                :disabled="restoreBusy"
              />
            </div>
          </div>
          <div class="sheet-row sheet-row-fill">
            <label class="sheet-row-label" :id="`${formId}-format`">{{ t('内容格式') }}</label>
            <div class="sheet-row-control">
              <UiSelect
                v-model="form.format"
                :items="[
                  { label: t('Markdown / 数学公式'), value: 'markdown' },
                  { label: t('纯文本'), value: 'plain' },
                ]"
                :aria-labelledby="`${formId}-format`"
                :disabled="restoreBusy"
              />
            </div>
          </div>
          <div class="sheet-row sheet-row-fill">
            <label class="sheet-row-label" :for="`${formId}-path`">{{ t('文件路径') }}</label>
            <div class="sheet-row-control">
              <UiInput :id="`${formId}-path`" v-model="form.path" :disabled="restoreBusy" />
            </div>
          </div>
        </div>
        <p v-if="proposal && 'error' in proposal" class="import-warning" role="alert">
          {{ t(proposal.error!) }}
        </p>
        <p v-else-if="proposal?.plan" class="sheet-group-footnote">
          {{
            t(
              '保留 {keep} 张，恢复 {restore} 张，新增 {create} 张，停用 {retire} 张（保留记录，可恢复）。',
              {
                keep: proposal.plan.keep,
                restore: proposal.plan.restore,
                create: proposal.plan.create,
                retire: proposal.plan.retire,
              },
            )
          }}
        </p>
      </form>
      <template #footer="{ requestClose }">
        <UiButton variant="secondary" :disabled="restoreBusy" @click="requestClose()">
          {{ t('取消') }}
        </UiButton>
        <UiButton
          variant="primary"
          type="submit"
          :form="`${formId}-restore`"
          :busy="restoreBusy"
          :disabled="!proposal || 'error' in proposal"
        >
          {{ t('确认恢复') }}
        </UiButton>
      </template>
    </AppModal>

    <AppModal
      v-if="purging?.length"
      :title="t('永久删除 {count} 条笔记？', { count: purging.length })"
      size="sm"
      role="alertdialog"
      :busy="purgeBusy"
      :error="purgeError ? t(purgeError) : undefined"
      @close="purging = undefined"
    >
      <p class="confirmation-text">
        {{
          t(
            '这些笔记的正文、卡片、调度和复习记录会被永久删除，无法恢复。已有的快照和完整备份中仍保留它们。',
          )
        }}
      </p>
      <ul class="bk-retired-purge">
        <li v-for="note in purging" :key="note.id">{{ note.title }}</li>
      </ul>
      <template #footer>
        <UiButton variant="secondary" :disabled="purgeBusy" @click="purging = undefined">
          {{ t('取消') }}
        </UiButton>
        <UiButton variant="danger" :busy="purgeBusy" @click="confirmPurge">
          {{ t('永久删除') }}
        </UiButton>
      </template>
    </AppModal>
  </section>
</template>

<style scoped>
.workspace-retired-entry.is-highlighted {
  background: color-mix(in srgb, var(--ui-warning) 8%, transparent);
}
.bk-retired-preview {
  display: grid;
  gap: 0.375rem;
}
.bk-retired-text {
  max-height: 14rem;
  margin: 0 0 0.5rem;
  overflow: auto;
  color: var(--ui-text);
  font-size: var(--font-size-control);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.bk-retired-purge {
  max-height: 10rem;
  margin: 0;
  padding-left: 1.25rem;
  overflow: auto;
  font-size: var(--font-size-meta);
}
</style>
