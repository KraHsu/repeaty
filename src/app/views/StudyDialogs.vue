<script setup lang="ts">
import { Settings, Terminal } from '@lucide/vue'
import { UiInput, UiButton } from '../../components/ui'
import { t } from '../../i18n'
import { useOptionalLogs } from '../../logs'
import AppModal from '../../components/AppModal.vue'
import { useApplication } from '../context'

const { busy, modal, mixedRatio, startMixed, shortcutGroups, navigate } = useApplication()
const logs = useOptionalLogs()
const isMac =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent)

function formatKeyToken(token: string) {
  switch (token) {
    case 'Mod':
      return isMac ? '⌘' : 'Ctrl'
    case 'Control':
      return 'Ctrl'
    case 'Meta':
      return isMac ? '⌘' : 'Meta'
    case 'Alt':
      return isMac ? '⌥' : 'Alt'
    case 'Shift':
      return isMac ? '⇧' : 'Shift'
    case 'ArrowLeft':
      return '←'
    case 'ArrowRight':
      return '→'
    case 'ArrowUp':
      return '↑'
    case 'ArrowDown':
      return '↓'
    case 'Escape':
      return 'Esc'
    case 'Delete':
      return 'Del'
    case 'Enter':
      return '↵'
    default:
      return token
  }
}

function splitChord(chord: string): string[] {
  if (chord === '+') return ['+']
  if (chord.includes(' / ')) return [chord]
  return chord
    .split('+')
    .filter(Boolean)
    .map((part) => formatKeyToken(part))
}

function openSettings() {
  modal.value = null
  void navigate('settings')
}

function openLogs() {
  modal.value = null
  logs?.openLogPanel()
}
</script>
<template>
  <AppModal v-if="modal === 'mixed'" :title="t('开始混合学习')" :busy="busy" @close="modal = null">
    <form class="editor-form" @submit.prevent="startMixed">
      <p>{{ t('按现有复习额度安排卡片，在其中穿插今天待阅读的材料。') }}</p>
      <label for="mixed-ratio">{{ t('每轮先复习几张卡片？') }}</label>
      <UiInput
        id="mixed-ratio"
        v-model.number="mixedRatio"
        type="number"
        min="1"
        max="10"
        step="1"
        required
      />
      <p class="form-note">
        {{ t('其中一类处理完后继续另一类。结束或刷新页面后，下次重新开始一轮。') }}
      </p>
      <div class="form-actions">
        <UiButton variant="secondary" type="button" @click="modal = null"> {{ t('取消') }}</UiButton
        ><UiButton variant="primary" type="submit" :disabled="busy">
          {{ t('开始学习') }}
        </UiButton>
      </div>
    </form>
  </AppModal>
  <AppModal v-if="modal === 'shortcuts'" wide :title="t('快捷键')" @close="modal = null">
    <div class="shortcuts-sheet">
      <div class="shortcuts-groups">
        <section v-for="group in shortcutGroups" :key="group.context" class="shortcuts-group">
          <h3 class="shortcuts-group-title">{{ t(group.title) }}</h3>
          <ul class="shortcuts-list">
            <li v-for="item in group.items" :key="item.id" class="shortcuts-row">
              <span class="shortcuts-row-label">{{ t(item.title) }}</span>
              <span class="shortcuts-row-keys">
                <template v-for="(chord, chordIndex) in item.chords" :key="chord">
                  <span v-if="chordIndex > 0" class="shortcuts-or" aria-hidden="true">/</span>
                  <span class="shortcuts-chord">
                    <kbd v-for="(cap, capIndex) in splitChord(chord)" :key="capIndex">{{
                      cap
                    }}</kbd>
                  </span>
                </template>
              </span>
            </li>
          </ul>
        </section>
      </div>

      <div class="shortcuts-notes">
        <p>
          {{
            t('输入框保留文字撤销；学习库支持撤销当前会话最近 20 次修改。评分在重启后仍可撤销。')
          }}
        </p>
        <p>
          {{ t('在设置中调整快捷键、鼠标手势、菜单、阅读字体和配色。选区查询可在插件页面安装。') }}
        </p>
      </div>

      <footer class="shortcuts-footer">
        <UiButton v-if="logs" variant="ghost" @click="openLogs">
          <Terminal :size="15" aria-hidden="true" />{{ t('输出日志') }}
        </UiButton>
        <UiButton variant="secondary" @click="openSettings">
          <Settings :size="15" aria-hidden="true" />{{ t('打开设置') }}
        </UiButton>
      </footer>
    </div>
  </AppModal>
</template>
<style scoped>
.shortcuts-sheet {
  display: grid;
  gap: 1rem;
}
.shortcuts-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: 0.875rem;
  align-items: start;
}
.shortcuts-group {
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  overflow: hidden;
}
.shortcuts-group-title {
  margin: 0;
  padding: 0.5rem 0.875rem;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--app-code-bg);
  font-family: var(--font-heading);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text-muted);
}
.shortcuts-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.shortcuts-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.45rem 0.875rem;
  font-size: var(--font-size-meta);
}
.shortcuts-row + .shortcuts-row {
  border-top: 1px solid var(--ui-border-muted);
}
.shortcuts-row-label {
  color: var(--ui-text);
  min-width: 0;
  overflow-wrap: anywhere;
}
.shortcuts-row-keys {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.25rem;
  flex-shrink: 0;
}
.shortcuts-chord {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
}
.shortcuts-or {
  color: var(--ui-text-dimmed);
  font-size: var(--font-size-caption);
  padding-inline: 0.1rem;
}
.shortcuts-chord kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.5rem;
  height: 1.45rem;
  padding: 0 0.4rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-xs);
  background: var(--ui-bg);
  box-shadow: 0 1px 0 var(--ui-border-accented);
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
  line-height: 1;
}
.shortcuts-notes {
  display: grid;
  gap: 0.375rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-ui);
  color: var(--ui-text-muted);
}
.shortcuts-notes p {
  margin: 0;
}
.shortcuts-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  padding-top: 0.25rem;
}
</style>
