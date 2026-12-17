<script setup lang="ts">
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, FileDown, FileUp } from '@lucide/vue'
import { UiButton, UiCollapsible } from '../../../components/ui'
import { t } from '../../../i18n'
import { desktopEdition } from '../../../edition'
import { useApplication } from '../../context'

defineProps<{ primaryExport: boolean }>()
const { library, busy, transfer, filePicker, upload, exportData } = useApplication()
</script>

<template>
  <div class="bk-columns">
    <section class="bk-card" aria-labelledby="bk-export-title">
      <h2 id="bk-export-title" class="bk-card-title">
        <FileDown :size="18" aria-hidden="true" />{{ t('导出数据包') }}
      </h2>
      <p class="bk-card-text">
        {{
          t(
            desktopEdition
              ? '导出卡组、卡片、复习记录、学习材料、图片和音频（.repeaty 数据包），适合迁移设备或分享。'
              : '导出全部学习数据、学习材料、图片和音频（.repeaty 数据包），适合备份、迁移或分享。',
          )
        }}
      </p>
      <p class="bk-meta-line">
        {{
          t('{p0} 个卡组 · {p1} 张卡片 · {p2} 次复习', {
            p0: library.decks.length,
            p1: library.cards.length,
            p2: library.reviews.length,
          })
        }}
      </p>
      <div class="bk-card-actions">
        <UiButton
          :variant="primaryExport ? 'primary' : 'secondary'"
          :disabled="busy || !!transfer"
          @click="exportData()"
        >
          <ArrowDownToLine :size="16" aria-hidden="true" />{{ t('导出数据包') }}
        </UiButton>
        <UiButton
          v-if="filePicker"
          variant="secondary"
          :disabled="busy || !!transfer"
          :title="t('大备份可直接写入文件，减少内存占用。')"
          @click="exportData('file')"
        >
          {{ t('直接保存到文件') }}
        </UiButton>
      </div>
      <UiCollapsible class="bk-other-formats" :default-open="false" :unmount-on-hide="false">
        <template #default="{ open }">
          <UiButton variant="ghost" class="bk-disclosure-trigger">
            <ChevronDown
              :size="14"
              class="bk-chevron"
              :class="{ 'is-open': open }"
              aria-hidden="true"
            />
            <span>{{ t('其他格式') }}</span>
          </UiButton>
        </template>
        <template #content>
          <div class="bk-legacy-row">
            <div>
              <p class="bk-legacy-title">{{ t('兼容格式（旧版 JSON）') }}</p>
              <p class="bk-card-text">
                {{
                  t(
                    '单个 .json 文件，图片和音频以内嵌方式保存，体积较大（最大 100 MB）。仅用于兼容旧版导入，日常请使用 .repeaty 数据包。',
                  )
                }}
              </p>
            </div>
            <UiButton
              variant="secondary"
              :disabled="busy || !!transfer"
              @click="exportData('json')"
            >
              {{ t('导出兼容格式') }}
            </UiButton>
          </div>
        </template>
      </UiCollapsible>
    </section>

    <section class="bk-card" aria-labelledby="bk-import-title">
      <h2 id="bk-import-title" class="bk-card-title">
        <FileUp :size="18" aria-hidden="true" />{{ t('导入学习库') }}
      </h2>
      <p class="bk-card-text">
        {{
          t(
            '支持数据包（.repeaty）和兼容格式（.json）。检查并确认后，导入文件会替换当前学习库中的卡组、卡片和复习进度。',
          )
        }}
      </p>
      <p class="bk-meta-line">{{ t('.repeaty 最大 2 GB · 旧版 JSON 最大 100 MB') }}</p>
      <div class="bk-card-actions">
        <UiButton variant="secondary" :disabled="busy || !!transfer" @click="upload?.click()">
          <ArrowUpFromLine :size="16" aria-hidden="true" />{{ t('替换当前学习库') }}
        </UiButton>
      </div>
      <p class="bk-card-text">
        {{ t('确认前会显示文件内容摘要；替换前会自动创建一份当前数据的快照。') }}
      </p>
    </section>
  </div>
</template>

<style scoped>
.bk-other-formats {
  padding-top: 0.25rem;
  border-top: 1px solid var(--ui-border-muted);
}
.bk-legacy-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.25rem 0.25rem 0;
}
.bk-legacy-row > div {
  display: grid;
  gap: 0.2rem;
  min-width: 0;
}
.bk-legacy-title {
  margin: 0;
  color: var(--ui-text);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-medium);
}
@media (max-width: 720px) {
  .bk-legacy-row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
