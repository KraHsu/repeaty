<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { useOptionalInputCommands } from '../input/controller'
import { chordFromEvent, normalizeChord } from '../input/shortcuts'
import { SettingField, SettingGroup, UiButton, UiInput, UiNotice, UiSelect } from './ui'
import { useOptionalNotifications } from '../notifications'
import AppModal from './AppModal.vue'

const props = defineProps<{ isCurrent?: () => boolean }>()
const input = useOptionalInputCommands()
const filter = ref(''),
  context = ref('all'),
  editing = ref(''),
  chord = ref(''),
  recording = ref(false)
const saving = ref(false),
  error = ref(''),
  feedback = ref('')
const contextLabels: Record<string, string> = {
  global: '全局',
  review: '复习',
  material: '学习材料',
  editor: '编辑器',
}
const commands = computed(
  () =>
    input?.commands.value.filter(
      (command) =>
        (context.value === 'all' || context.value === command.context) &&
        `${t(command.title)} ${command.id}`.toLowerCase().includes(filter.value.toLowerCase()),
    ) ?? [],
)
const selected = computed(() =>
  input?.commands.value.find((command) => command.id === editing.value),
)
const chords = computed(() =>
  chord.value
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean),
)
const conflicts = computed(() => input?.conflicts(editing.value, chords.value) ?? [])
let alive = true
let saveGeneration = 0
onUnmounted(() => {
  alive = false
  saveGeneration++
})
function isScopeCurrent() {
  return props.isCurrent?.() ?? true
}
function edit(id: string) {
  if (!isScopeCurrent()) return
  saveGeneration++
  saving.value = false
  editing.value = id
  chord.value = input?.bindings(id).join(', ') ?? ''
  recording.value = false
  error.value = ''
  feedback.value = ''
}
function closeEditor() {
  saveGeneration++
  saving.value = false
  editing.value = ''
  recording.value = false
}
function capture(event: KeyboardEvent) {
  if (!recording.value) return
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  if (event.key === 'Escape') {
    recording.value = false
    return
  }
  const value = chordFromEvent(event)
  if (value) {
    chord.value = value
    recording.value = false
  }
}
watch(recording, (active, _prev, onCleanup) => {
  if (!active) return
  window.addEventListener('keydown', capture, true)
  onCleanup(() => window.removeEventListener('keydown', capture, true))
})
const notifications = useOptionalNotifications()
async function save(action: () => Promise<unknown>, close = false) {
  if (saving.value || !alive || !isScopeCurrent()) return
  const current = ++saveGeneration
  const isCurrent = () => alive && current === saveGeneration && isScopeCurrent()
  saving.value = true
  error.value = ''
  feedback.value = ''
  try {
    await action()
    if (!isCurrent()) return
    feedback.value = t('设置已保存')
    notifications?.notify('设置已保存', 'info', 'system', { title: '设置已保存', skipLog: true })
    if (close) closeEditor()
  } catch (issue) {
    if (!isCurrent()) return
    error.value = t(issue instanceof Error ? issue : new Error('设置未能保存，请重试。'))
    notifications?.notify(
      issue instanceof Error ? issue : '设置未能保存，请重试。',
      'error',
      'system',
      { title: '快捷键设置异常', presentation: 'toast' },
    )
  } finally {
    if (alive && current === saveGeneration) saving.value = false
  }
}
</script>

<template>
  <div v-if="input" class="input-settings">
    <SettingGroup
      :title="t('快捷键')"
      :description="t('按命令调整按键；编辑器中的原生输入、撤销与选区操作保持可用。')"
    >
      <template #actions
        ><UiButton
          variant="ghost"
          :disabled="saving"
          @click="save(() => input!.resetShortcuts())"
          >{{ t('重置快捷键') }}</UiButton
        ></template
      >
      <div class="input-settings-filter">
        <UiInput v-model="filter" :placeholder="t('搜索命令')" :aria-label="t('搜索命令')" />
        <UiSelect
          v-model="context"
          :aria-label="t('命令范围')"
          :items="[
            { value: 'all', label: t('全部') },
            ...Object.entries(contextLabels).map(([value, label]) => ({ value, label: t(label) })),
          ]"
        />
      </div>
      <div class="input-command-list">
        <div v-for="entry in commands" :key="entry.id" class="input-command-row">
          <div class="input-command-title">
            <span>{{ t(entry.title) }}</span
            ><small>{{ t(contextLabels[entry.context] ?? entry.context) }}</small>
          </div>
          <UiButton
            variant="secondary"
            class="input-binding"
            :aria-label="`${t('修改快捷键')} · ${t(entry.title)}`"
            @click="edit(entry.id)"
            >{{ input.bindings(entry.id).join(' / ') || t('未绑定') }}</UiButton
          >
          <span
            v-if="input.conflicts(entry.id, input.bindings(entry.id)).length"
            role="status"
            class="input-conflict"
            >{{ t('冲突') }}</span
          >
        </div>
        <p v-if="!commands.length" class="muted">{{ t('没有匹配的命令') }}</p>
      </div>
    </SettingGroup>

    <UiNotice v-if="!notifications && (error || input.error.value)" tone="error" role="alert">{{
      error || t(input.error.value)
    }}</UiNotice>
    <p v-else-if="!notifications && feedback" role="status" class="muted">{{ feedback }}</p>
    <AppModal
      v-if="editing && selected"
      :title="t(selected.title)"
      :busy="saving"
      @close="closeEditor"
    >
      <div class="shortcut-editor" @keydown.capture="capture">
        <SettingField
          :label="t('快捷键')"
          :model-value="chord"
          :description="
            t('使用 Mod 表示 Windows 的 Ctrl 或 macOS 的 Command。多个快捷键以逗号分隔，最多三个。')
          "
          placeholder="Mod+Shift+K"
          @update:model-value="chord = String($event)"
        />
        <UiButton variant="secondary" @click="recording = !recording">{{
          recording ? t('请按下快捷键') : t('录制快捷键')
        }}</UiButton>
        <p v-if="conflicts.length" role="alert" class="input-conflict">
          {{ t('快捷键冲突') }}：{{ conflicts.map((entry) => t(entry.title)).join('、') }}
        </p>
        <UiNotice v-if="error" tone="error">{{ error }}</UiNotice>
        <div class="shortcut-editor-actions">
          <UiButton
            variant="ghost"
            :disabled="saving"
            @click="save(() => input!.resetShortcuts(editing), true)"
            >{{ t('恢复默认') }}</UiButton
          >
          <UiButton
            variant="ghost"
            :disabled="saving"
            @click="save(() => input!.saveShortcuts(editing, []), true)"
            >{{ t('取消绑定') }}</UiButton
          >
          <UiButton
            :disabled="
              saving ||
              recording ||
              conflicts.length > 0 ||
              chords.length > 3 ||
              chords.some((key) => !normalizeChord(key))
            "
            @click="save(() => input!.saveShortcuts(editing, chords), true)"
            >{{ t('保存') }}</UiButton
          >
        </div>
      </div>
    </AppModal>
  </div>
</template>

<style scoped>
.input-settings {
  display: grid;
  gap: 1.25rem;
  min-width: 0;
}
.input-settings-filter,
.input-command-row,
.shortcut-editor-actions {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  flex-wrap: wrap;
}
.input-settings-filter > :first-child {
  flex: 1;
  min-width: 180px;
}
.input-command-list {
  margin-top: 0.5rem;
}
.input-command-row {
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--app-soft-line);
}
.input-command-title {
  display: grid;
  gap: 2px;
  flex: 1;
  min-width: 160px;
}
.input-command-title small {
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
}
.input-binding {
  min-width: 96px;
  min-height: var(--ui-control-height);
  border-radius: var(--radius-xs);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
@media (pointer: fine) {
  .input-binding {
    min-height: 1.75rem;
  }
}
.input-conflict {
  color: var(--ui-error);
}
.shortcut-editor {
  display: grid;
  gap: 16px;
}
.shortcut-editor-actions {
  justify-content: flex-end;
}
</style>
