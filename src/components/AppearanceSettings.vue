<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInputMenu from '@nuxt/ui/components/InputMenu.vue'
import { t } from '../i18n'
import { useOptionalNotifications } from '../notifications'
import {
  appearance,
  appearanceError,
  paletteSchema,
  contrastRatio,
  defaultPalettes,
  resetAppearance,
  setAppearance,
  type Appearance,
  type Palette,
} from '../appearance'
import { SettingField, SettingGroup, UiButton, UiNotice, type SettingValue } from './ui'
import MaterialIconSettings from './MaterialIconSettings.vue'
const props = defineProps<{ isCurrent: () => boolean }>()
const notifications = useOptionalNotifications()
watch(appearanceError, (value) => {
  if (value && notifications) {
    notifications.notify(value, 'warning', 'system', { title: '外观设置提醒', skipLog: true })
  }
})
const mode = ref<'light' | 'dark'>('light')
const favoriteName = ref('')
const transfer = ref('')
const transferError = ref('')
const palette = computed(() => appearance[mode.value])
const colorLabels: [keyof Palette, string][] = [
  ['accent', '强调色'],
  ['text', '文字'],
  ['canvas', '页面背景'],
  ['surface', '内容背景'],
  ['sidebar', '侧栏背景'],
  ['selection', '选区颜色'],
  ['highlight', '高亮颜色'],
  ['cloze', '挖空颜色'],
]
const scales: {
  key: keyof Appearance
  label: string
  min: number
  max: number
  step: number
  unit: string
}[] = [
  { key: 'interfaceScale', label: '界面缩放', min: 75, max: 200, step: 5, unit: '%' },
  { key: 'navigationScale', label: '导航文字缩放', min: 75, max: 150, step: 5, unit: '%' },
  { key: 'listScale', label: '列表文字缩放', min: 75, max: 150, step: 5, unit: '%' },
  { key: 'readingSize', label: '正文字号', min: 12, max: 36, step: 1, unit: 'px' },
  { key: 'readingWidth', label: '阅读行宽', min: 360, max: 1400, step: 20, unit: 'px' },
  { key: 'readingLineHeight', label: '阅读行高', min: 1.3, max: 2.5, step: 0.05, unit: '' },
  { key: 'paragraphSpacing', label: '段落间距', min: 0, max: 2, step: 0.05, unit: 'em' },
]
const contrast = computed(() =>
  Math.min(
    ...[palette.value.surface, palette.value.canvas, palette.value.sidebar].map((background) =>
      contrastRatio(palette.value.text, background),
    ),
  ),
)
type FontKey = 'font' | 'readingFont' | 'monoFont'
const fontFields: readonly [FontKey, string][] = [
  ['font', '界面字体'],
  ['readingFont', '阅读字体'],
  ['monoFont', '等宽字体'],
]
/** Reka reserves empty values, so 系统默认 uses a sentinel and is stored as ''. */
const SYSTEM_FONT = '__system__'
const FONT_NAME = /^[\p{L}\p{N} ,.'_-]*$/u
/** Curated macOS / Windows / Linux families; any installed font can still be typed in. */
const fontChoices: Record<FontKey, readonly string[]> = {
  font: [
    'IBM Plex Sans',
    'PingFang SC',
    'Hiragino Sans GB',
    'Microsoft YaHei UI',
    'Noto Sans CJK SC',
    'Source Han Sans SC',
    'Helvetica Neue',
    'Segoe UI',
    'Inter',
    'Arial',
  ],
  readingFont: [
    'IBM Plex Serif',
    'Songti SC',
    'Noto Serif CJK SC',
    'Source Han Serif SC',
    'LXGW WenKai',
    'Georgia',
    'Charter',
    'Iowan Old Style',
    'IBM Plex Sans',
    'PingFang SC',
    'Microsoft YaHei UI',
  ],
  monoFont: [
    'IBM Plex Mono',
    'SF Mono',
    'Menlo',
    'Monaco',
    'JetBrains Mono',
    'Cascadia Code',
    'Consolas',
    'Fira Code',
    'Source Code Pro',
  ],
}
const fontErrors = reactive<Record<FontKey, string>>({ font: '', readingFont: '', monoFont: '' })
function fontItems(key: FontKey) {
  const current = appearance[key]
  const names = fontChoices[key]
  return [
    { value: SYSTEM_FONT, label: t('系统默认') },
    ...(current && !names.includes(current)
      ? [{ value: current, label: current, description: t('自定义字体') }]
      : []),
    ...names.map((name) => ({ value: name, label: name })),
  ]
}
function fontPreview(value: unknown) {
  return typeof value === 'string' && value !== SYSTEM_FONT
    ? { fontFamily: `"${value}", var(--font-ui)` }
    : undefined
}
/** Typing replaces the shown family instead of appending to it (macOS combo box behavior). */
function selectFontText(event: FocusEvent) {
  const input = event.target
  if (input instanceof HTMLInputElement) requestAnimationFrame(() => input.select())
}
/** Keeps the exact stored string preference; only the sentinel maps back to ''. */
function chooseFont(key: FontKey, value: unknown) {
  if (!props.isCurrent() || typeof value !== 'string') return
  const name = value === SYSTEM_FONT ? '' : value.trim()
  if (name.length > 120 || !FONT_NAME.test(name)) {
    fontErrors[key] = t("字体名称只能包含文字、数字、空格和 , . ' _ -，且不超过 120 个字符。")
    return
  }
  fontErrors[key] = ''
  if (name !== appearance[key]) update(key, name)
}
function update(key: keyof Appearance, value: SettingValue) {
  if (props.isCurrent()) setAppearance(key, value as never)
}
function updateColor(key: keyof Palette, value: SettingValue) {
  if (props.isCurrent() && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))
    setAppearance(mode.value, { ...palette.value, [key]: value })
}
function saveFavorite() {
  if (!props.isCurrent() || !favoriteName.value.trim()) return
  setAppearance(
    'favorites',
    [
      ...appearance.favorites.filter((item) => item.name !== favoriteName.value.trim()),
      {
        name: favoriteName.value.trim(),
        light: { ...appearance.light },
        dark: { ...appearance.dark },
      },
    ].slice(-12),
  )
  favoriteName.value = ''
}
function importPalette() {
  if (!props.isCurrent()) return
  transferError.value = ''
  try {
    const input = JSON.parse(transfer.value)
    const light = paletteSchema.strict().parse(input.light)
    const dark = paletteSchema.strict().parse(input.dark)
    setAppearance('light', light)
    setAppearance('dark', dark)
  } catch {
    transferError.value = t('配色格式无效，请使用导出的 JSON。')
  }
}
</script>
<template>
  <div class="appearance-settings">
    <UiNotice v-if="!notifications && appearanceError" tone="warning">{{
      t(appearanceError)
    }}</UiNotice>
    <SettingGroup
      :title="t('阅读排版')"
      :description="t('调整显示，不改动材料正文。字体使用此设备上已安装的字体。')"
    >
      <template #actions
        ><UiButton variant="ghost" @click="isCurrent() && resetAppearance()">{{
          t('恢复默认外观')
        }}</UiButton></template
      >
      <div class="appearance-reading-preview-wrap">
        <article
          class="appearance-reading-preview markdown-content"
          :aria-label="t('阅读排版预览')"
        >
          <h3>{{ t('让阅读保持舒适') }}</h3>
          <p>{{ t('文字、行宽和留白共同决定阅读的节奏。这里即时预览你的设置。') }}</p>
          <p>
            <mark>{{ t('高亮重点') }}</mark> · <code>repeaty.study()</code>
          </p>
        </article>
      </div>
      <UFormField
        v-for="[key, label] in fontFields"
        :key="key"
        :name="`appearance-${key}`"
        :label="t(label)"
        :error="fontErrors[key] || undefined"
        orientation="horizontal"
        class="ui-setting-field appearance-font-field"
        :ui="{ root: 'min-w-0 w-full', wrapper: 'min-w-0', container: 'min-w-0' }"
      >
        <template v-if="fontErrors[key]" #error="{ error: message }"
          ><span role="alert">{{ message }}</span></template
        >
        <UInputMenu
          :id="`appearance-${key}`"
          :model-value="appearance[key] || undefined"
          :items="fontItems(key)"
          value-key="value"
          open-on-click
          :create-item="{ when: 'always', position: 'bottom' }"
          :placeholder="t('系统默认')"
          :aria-label="t(label)"
          class="w-full"
          :ui="{ content: 'min-w-[15rem]', itemDescription: 'text-xs' }"
          @update:model-value="chooseFont(key, $event)"
          @create="chooseFont(key, $event)"
          @focus="selectFontText"
        >
          <template #item-label="{ item }"
            ><span :style="fontPreview((item as { value?: unknown }).value)">{{
              (item as { label?: string }).label
            }}</span></template
          >
          <template #create-item-label="{ item }">{{
            t('使用「{name}」', { name: String(item) })
          }}</template>
          <template #empty>{{ t('没有匹配的字体') }}</template>
        </UInputMenu>
      </UFormField>
      <SettingField
        v-for="field in scales"
        :key="field.key"
        type="range"
        :label="t(field.label)"
        :model-value="Number(appearance[field.key])"
        :min="field.min"
        :max="field.max"
        :step="field.step"
        :unit="field.unit"
        @update:model-value="update(field.key, $event)"
      />
    </SettingGroup>
    <SettingGroup
      :title="t('配色')"
      :description="t('浅色与深色分别保存，应用和插件使用相同的颜色。')"
    >
      <SettingField
        type="radio"
        :label="t('编辑配色')"
        :model-value="mode"
        :options="[
          { value: 'light', label: t('浅色') },
          { value: 'dark', label: t('深色') },
        ]"
        @update:model-value="mode = $event as 'light' | 'dark'"
      />
      <UiNotice v-if="contrast < 4.5" tone="warning"
        >{{ t('当前文字与背景的对比度偏低，建议至少达到 4.5:1。') }}
        {{ contrast.toFixed(2) }}:1</UiNotice
      >
      <div class="appearance-palette-grid">
        <div v-for="[key, label] in colorLabels" :key="key" class="appearance-color-row">
          <span
            class="appearance-swatch"
            :style="{ background: palette[key] }"
            aria-hidden="true"
          />
          <SettingField
            :label="t(label)"
            :model-value="palette[key]"
            :maxlength="7"
            placeholder="#34674d"
            commit="change"
            :error="undefined"
            @update:model-value="updateColor(key, $event)"
          />
        </div>
      </div>
      <SettingField
        type="range"
        :label="t('分隔线强度')"
        :model-value="appearance.dividerStrength"
        :min="0"
        :max="100"
        :step="1"
        unit="%"
        @update:model-value="update('dividerStrength', $event)"
      />
      <UiButton
        variant="secondary"
        @click="isCurrent() && setAppearance(mode, { ...defaultPalettes[mode] })"
        >{{ t('恢复此配色') }}</UiButton
      >
      <div class="appearance-favorite-save">
        <SettingField
          :label="t('配色名称')"
          :model-value="favoriteName"
          :maxlength="60"
          @update:model-value="favoriteName = String($event)"
        /><UiButton variant="secondary" :disabled="!favoriteName.trim()" @click="saveFavorite">{{
          t('保存配色')
        }}</UiButton>
      </div>
      <ul v-if="appearance.favorites.length" class="appearance-favorites">
        <li v-for="favorite in appearance.favorites" :key="favorite.name">
          <span>{{ favorite.name }}</span
          ><UiButton
            variant="ghost"
            @click="
              isCurrent() &&
              (setAppearance('light', { ...favorite.light }),
              setAppearance('dark', { ...favorite.dark }))
            "
            >{{ t('应用') }}</UiButton
          ><UiButton
            variant="ghost"
            @click="
              isCurrent() &&
              setAppearance(
                'favorites',
                appearance.favorites.filter((item) => item.name !== favorite.name),
              )
            "
            >{{ t('删除') }}</UiButton
          >
        </li>
      </ul>
      <details>
        <summary>{{ t('导入或导出配色') }}</summary>
        <SettingField
          type="textarea"
          :label="t('配色 JSON')"
          :model-value="transfer"
          monospace
          :error="transferError"
          @update:model-value="transfer = String($event)"
        />
        <div class="appearance-transfer-actions">
          <UiButton
            variant="secondary"
            @click="
              transfer = JSON.stringify({ light: appearance.light, dark: appearance.dark }, null, 2)
            "
            >{{ t('导出配色') }}</UiButton
          ><UiButton variant="secondary" :disabled="!transfer.trim()" @click="importPalette">{{
            t('应用配色')
          }}</UiButton>
        </div>
      </details>
    </SettingGroup>
    <SettingGroup :title="t('阅读与辅助功能')">
      <SettingField
        type="switch"
        :label="t('深色模式下降低图片亮度')"
        :model-value="appearance.dimImages"
        @update:model-value="update('dimImages', $event)"
      />
      <SettingField
        type="select"
        :label="t('PDF 显示模式')"
        :model-value="appearance.pdfMode"
        :options="[
          { value: 'original', label: t('原始颜色') },
          { value: 'warm', label: t('暖色纸张') },
          { value: 'inverted', label: t('反色阅读') },
        ]"
        @update:model-value="update('pdfMode', $event)"
      />
      <SettingField
        type="select"
        :label="t('字体平滑')"
        :model-value="appearance.fontSmoothing"
        :options="[
          { value: 'system', label: t('系统默认') },
          { value: 'antialiased', label: t('平滑') },
        ]"
        @update:model-value="update('fontSmoothing', $event)"
      />
      <SettingField
        type="switch"
        :label="t('增强文字和分隔线对比度')"
        :model-value="appearance.strongContrast"
        @update:model-value="update('strongContrast', $event)"
      />
      <SettingField
        type="switch"
        :label="t('减少动态效果')"
        :description="t('系统开启减少动态效果时，始终遵从系统设置。')"
        :model-value="appearance.reduceMotion"
        @update:model-value="update('reduceMotion', $event)"
      />
    </SettingGroup>
    <MaterialIconSettings :is-current="isCurrent" />
  </div>
</template>
<style scoped>
.appearance-settings {
  display: grid;
  gap: 1.25rem;
  min-width: 0;
}
/* No box-in-box: the preview sits on the group surface between two inset hairlines. */
.appearance-reading-preview-wrap {
  position: relative;
  padding: 1rem;
  background: transparent;
}
.appearance-reading-preview-wrap::before,
.appearance-reading-preview-wrap::after {
  content: '';
  position: absolute;
  inset-inline: 1rem 0;
  height: 1px;
  background: var(--app-soft-line);
  pointer-events: none;
}
.appearance-reading-preview-wrap::before {
  inset-block-start: 0;
}
.appearance-reading-preview-wrap::after {
  inset-block-end: 0;
}
.appearance-reading-preview-wrap:first-child::before {
  display: none;
}
.appearance-reading-preview {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  font-size: var(--font-size-reading);
  max-width: min(100%, var(--reading-width));
  overflow-wrap: anywhere;
}
.appearance-reading-preview h3 {
  font-family: var(--font-heading);
  font-size: 1.1em;
  margin: 0 0 var(--reading-paragraph-spacing);
}
.appearance-reading-preview p:last-child {
  margin-bottom: 0;
}
.appearance-palette-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr));
  gap: 0.5rem 1.25rem;
}
.appearance-color-row {
  display: flex;
  gap: 0.625rem;
  align-items: center;
  min-width: 0;
}
.appearance-color-row > :last-child {
  flex: 1;
  min-width: 0;
}
.appearance-swatch {
  width: 1.5rem;
  height: 1.5rem;
  border: 1px solid var(--ui-border);
  box-shadow: none;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
}
.appearance-favorite-save,
.appearance-transfer-actions {
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: 0.625rem;
}
.appearance-favorite-save > :first-child {
  flex: 1;
  min-width: min(100%, 16rem);
}
.appearance-favorites {
  list-style: none;
  margin: 0;
  padding: 0;
}
.appearance-favorites li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  border-bottom: 1px solid var(--ui-border-muted);
}
.appearance-favorites li > span {
  flex: 1;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  padding: 0.5rem 0;
}
</style>
