<script setup lang="ts">
import { computed } from 'vue'
import AppModal from '../../components/AppModal.vue'
import { UiButton, UiNotice } from '../../components/ui'
import { useApplication } from '../context'
import { t } from '../../i18n'
const { automationConsent, library } = useApplication()
const { prompt, resolve } = automationConsent
const scopeNames = computed(() => {
  const value = prompt.value
  if (!value || value.kind !== 'grant') return []
  const scope = value.scope
  if (scope.kind === 'all') return [t('当前学习库的全部内容')]
  if (scope.kind === 'sources')
    return scope.sourceIds.map((id) => library.value.sources.find((v) => v.id === id)?.title ?? id)
  return scope.folderIds.map(
    (id) => library.value.materialFolders.find((v) => v.id === id)?.name ?? id,
  )
})
const changes = computed(() => {
  const value = prompt.value
  if (value?.kind !== 'apply') return []
  const names: Record<string, string> = {
    'source.create': '新建材料',
    'source.patch': '编辑材料',
    'source.archive': '归档材料',
    'source.restore': '恢复材料',
    'source.move': '移动材料',
    'folder.create': '新建目录',
    'folder.patch': '重命名目录',
    'folder.remove': '移除目录，保留内容',
    'folder.move': '移动目录',
    'collection.create': '新建引用集合',
    'collection.patch': '重命名引用集合',
    'collection.members': '调整集合成员',
    'collection.reorder': '调整集合顺序',
    'collection.archive': '删除引用集合，保留成员',
    'collection.restore': '恢复引用集合',
    'note.create': '新建笔记',
    'note.patch': '编辑笔记',
    'note.move': '移动笔记',
    'note.tags': '修改标签',
    'note.remove': '删除笔记',
    'deck.create': '新建卡组',
    'deck.patch': '编辑卡组',
    'history.undo': '撤销上一步',
    'history.redo': '重做上一步',
    'retired.restore': '恢复退役笔记',
    'checkpoint.restore': '恢复学习库快照',
  }
  const labels: Record<string, string> = {
    title: '标题',
    body: '正文',
    front: '问题',
    back: '答案',
    name: '名称',
    description: '说明',
    tags: '标签',
    add: '添加标签',
    remove: '移除标签',
    deckId: '卡组',
    url: '来源链接',
    format: '内容格式',
    type: '笔记类型',
    newLimit: '每日新卡上限',
    reviewLimit: '每日复习上限',
    burySiblings: '暂缓关联卡片',
    leechThreshold: '难记卡阈值',
    desiredRetention: '目标保留率',
    studyPriority: '学习优先级',
    color: '卡组颜色',
    frontMedia: '问题附件',
    backMedia: '答案附件',
    sourceIds: '材料顺序',
  }
  const sourceName = (id: string) => library.value.sources.find((v) => v.id === id)?.title ?? id
  const folderName = (id: string) =>
    library.value.materialFolders.find((v) => v.id === id)?.name ?? id
  const deckName = (id: string) => library.value.decks.find((v) => v.id === id)?.name ?? id
  const noteName = (id: string) => library.value.notes.find((v) => v.id === id)?.front ?? id
  return value.preview.request.commands.map((command) => {
    const fields: [string, string][] = []
    const payload =
      'input' in command ? command.input : 'patch' in command ? command.patch : command
    for (const [key, item] of Object.entries(payload)) {
      if (!labels[key] || item === undefined) continue
      const text =
        key === 'deckId'
          ? deckName(String(item))
          : typeof item === 'boolean'
            ? item
              ? t('是')
              : t('否')
            : Array.isArray(item)
              ? item.join('、')
              : String(item)
      const collection =
        command.kind.startsWith('collection.') && ['add', 'remove', 'sourceIds'].includes(key)
      fields.push([
        collection && key !== 'sourceIds'
          ? key === 'add'
            ? t('添加材料')
            : t('移除材料')
          : t(labels[key]!),
        collection && Array.isArray(item)
          ? item.map((id) => sourceName(String(id))).join('、')
          : text,
      ])
    }
    if ('destination' in command && command.destination) {
      const dest = command.destination
      fields.push([
        t('移动到'),
        dest.folderId
          ? folderName(dest.folderId)
          : 'parentSourceId' in dest && dest.parentSourceId
            ? sourceName(dest.parentSourceId)
            : t('学习库根目录'),
      ])
    }
    if ('beforeId' in command && command.beforeId)
      fields.push([t('放在此项之前'), sourceName(command.beforeId)])
    const target =
      'collectionId' in command
        ? (library.value.materialCollections.find((v) => v.id === command.collectionId)?.name ??
          command.collectionId)
        : 'sourceId' in command
          ? sourceName(command.sourceId)
          : 'folderId' in command
            ? folderName(command.folderId)
            : 'noteId' in command
              ? noteName(command.noteId)
              : 'noteIds' in command
                ? command.noteIds.map(noteName).join('、')
                : 'deckId' in command
                  ? deckName(command.deckId)
                  : 'checkpointId' in command
                    ? command.checkpointId
                    : ''
    return { title: t(names[command.kind]!), target, fields }
  })
})
</script>
<template>
  <AppModal
    v-if="prompt"
    :title="prompt.kind === 'grant' ? t('授权学习库访问') : t('审查拟执行的修改')"
    wide
    @close="resolve(false)"
  >
    <div class="automation-consent app-section-stack">
      <p>{{ prompt.owner.label }}</p>
      <template v-if="prompt.kind === 'grant'">
        <p>
          {{ t('授权仅对当前学习库和所选范围有效。撤销授权、停用插件或切换学习库后失效。') }}
        </p>
        <ul>
          <li v-for="name in scopeNames" :key="name">{{ name }}</li>
        </ul>
        <UiNotice>{{
          prompt.write
            ? t('可读取内容并提出修改。每批修改在保存前都会展示给你确认。')
            : t('仅允许读取内容，不能保存修改。')
        }}</UiNotice>
        <p class="form-note">
          {{ t('对话中使用的内容会发送给你选择的模型服务。') }}
        </p>
      </template>
      <template v-else>
        <UiNotice>{{
          t('本批修改会作为一次事务保存，并保留恢复点。学习库发生变化后，此预览自动失效。')
        }}</UiNotice>
        <p>{{ t('涉及记录') }}: {{ prompt.preview.changes.length }}</p>
        <div class="automation-preview">
          <section
            v-for="(change, index) in changes"
            :key="index"
            :class="{ 'app-section-divider': index > 0 }"
          >
            <h3>{{ index + 1 }}. {{ change.title }}</h3>
            <p v-if="change.target" class="form-note">{{ change.target }}</p>
            <dl>
              <template v-for="[label, value] in change.fields" :key="label"
                ><dt>{{ label }}</dt>
                <dd>{{ value }}</dd></template
              >
            </dl>
          </section>
        </div>
      </template>
      <div class="form-actions">
        <UiButton @click="resolve(false)">{{ t('取消') }}</UiButton>
        <UiButton variant="primary" @click="resolve(true)">{{
          prompt.kind === 'grant' ? t('允许此范围') : t('确认应用修改')
        }}</UiButton>
      </div>
    </div>
  </AppModal>
</template>
<style scoped>
.automation-consent {
  --app-content-gap: 1rem;
  min-width: 0;
}
.automation-consent p {
  margin-block-end: 0;
}
.automation-consent ul {
  max-height: 25vh;
  overflow: auto;
  padding-inline-start: 24px;
}
.automation-preview {
  max-height: 45vh;
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 12px 14px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  font-size: var(--text-sm);
  background: var(--app-surface-subtle);
}
.automation-preview h3 {
  font-size: var(--text-base);
  margin: 0 0 8px;
}
.automation-preview dl {
  display: grid;
  grid-template-columns: 7em minmax(0, 1fr);
  gap: 8px 16px;
  margin: 12px 0 0;
}
.automation-preview dt {
  color: var(--ui-text-muted);
}
.automation-preview dd {
  margin: 0;
  white-space: pre-wrap;
}
@media (max-width: 540px) {
  .automation-preview dl {
    grid-template-columns: 1fr;
    gap: 4px;
  }
  .automation-preview dd {
    margin-bottom: 12px;
  }
}
</style>
