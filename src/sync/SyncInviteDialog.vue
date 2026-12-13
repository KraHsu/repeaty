<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { Check, Copy, Eye, EyeOff } from '@lucide/vue'
import AppModal from '../components/AppModal.vue'
import { SettingField, UiButton, UiNotice } from '../components/ui'
import { t } from '../i18n'
import type { SyncAction, SyncUiState } from './ui'

interface Props {
  open: boolean
  state: SyncUiState
  busy: boolean
  unavailable: boolean
  runAction: (action: SyncAction) => Promise<boolean>
}

interface Emits {
  close: []
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const revealed = shallowRef(false)
const copied = shallowRef(false)
const copyError = shallowRef('')

const canGenerate = computed(
  () =>
    props.state.available &&
    Boolean(props.state.groupId) &&
    props.state.enabled &&
    !props.state.paused &&
    Boolean(props.state.relayUrl),
)

const scope = computed(
  () => `${props.state.available}/${props.state.deviceId}/${props.state.groupId ?? ''}`,
)

let alive = true
let generation = 0

watch(scope, () => {
  generation++
  revealed.value = false
  copied.value = false
  copyError.value = ''
})

watch(
  () => props.state.invite,
  () => {
    revealed.value = false
    copied.value = false
    copyError.value = ''
  },
)

watch(
  () => props.open,
  (isOpen) => {
    revealed.value = false
    copied.value = false
    copyError.value = ''
    if (isOpen && !props.state.invite && canGenerate.value && !props.unavailable) {
      void props.runAction({ type: 'invite' })
    }
  },
)

onUnmounted(() => {
  alive = false
  generation++
  revealed.value = false
  copied.value = false
})

async function generateInvite() {
  if (!canGenerate.value || props.unavailable) return
  copyError.value = ''
  await props.runAction({ type: 'invite' })
}

async function copyInvite() {
  const value = props.state.invite
  if (!value || props.unavailable) return
  const current = generation
  copyError.value = ''
  try {
    await navigator.clipboard.writeText(value)
    if (alive && current === generation && props.state.invite === value) {
      copied.value = true
    }
  } catch {
    if (alive && current === generation) {
      copyError.value = '无法复制邀请，请显示后手动复制。'
    }
  }
}

function handleClose() {
  revealed.value = false
  copied.value = false
  copyError.value = ''
  if (props.state.invite) {
    void props.runAction({ type: 'clearInvite' })
  }
  emit('close')
}
</script>

<template>
  <AppModal v-if="open" :title="t('添加另一台设备')" :busy="busy" @close="handleClose">
    <div class="sync-invite-dialog">
      <ol class="sync-invite-steps" :aria-label="t('同步邀请步骤说明')">
        <li>
          {{
            t(
              '1. 在另一台设备打开 Repeaty → 设置 → 工作目录 → 设备同步 → 选择「加入我的其他设备」。',
            )
          }}
        </li>
        <li>{{ t('2. 复制下方的加密同步邀请，通过可信方式传到另一台设备。') }}</li>
        <li>{{ t('3. 在另一台设备粘贴邀请并点击「加入并同步」。') }}</li>
      </ol>

      <UiNotice tone="warning">{{
        t('邀请等同于你的同步钥匙，请仅通过可信方式发送给自己的其他设备。')
      }}</UiNotice>

      <UiNotice v-if="copyError" tone="error">{{ t(copyError) }}</UiNotice>

      <div v-if="state.invite" class="sync-invite-secret">
        <div v-if="!revealed" class="sync-invite-masked" aria-label="••••••••">
          ••••••••••••••••••••••••••••
        </div>
        <SettingField
          v-else
          id="sync-invite-preview"
          type="textarea"
          :label="t('同步邀请')"
          :model-value="state.invite"
          readonly
          monospace
          :rows="3"
          autocomplete="off"
          :spellcheck="false"
        />
        <div class="sync-invite-actions">
          <UiButton variant="primary" :disabled="unavailable" @click="copyInvite">
            <Check v-if="copied" :size="15" aria-hidden="true" />
            <Copy v-else :size="15" aria-hidden="true" />
            {{ t('复制邀请') }}
          </UiButton>
          <UiButton
            variant="ghost"
            :disabled="unavailable"
            :aria-expanded="revealed"
            @click="revealed = !revealed"
          >
            <EyeOff v-if="revealed" :size="15" aria-hidden="true" />
            <Eye v-else :size="15" aria-hidden="true" />
            {{ t(revealed ? '隐藏邀请' : '显示邀请') }}
          </UiButton>
          <span v-if="copied" class="sync-invite-copied" role="status">{{
            t('邀请已复制。')
          }}</span>
        </div>
      </div>

      <div v-else class="sync-invite-empty">
        <p class="sync-invite-hint">
          {{ t('点击「生成同步邀请」创建供其他设备加入的加密邀请。') }}
        </p>
        <UiButton
          variant="primary"
          :busy="busy"
          :disabled="unavailable || !canGenerate"
          @click="generateInvite"
        >
          {{ t('生成同步邀请') }}
        </UiButton>
      </div>
    </div>

    <template #footer>
      <div class="sync-invite-footer">
        <UiButton variant="ghost" :disabled="busy" @click="handleClose">{{ t('关闭') }}</UiButton>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.sync-invite-dialog {
  display: grid;
  gap: 1rem;
}
.sync-invite-steps {
  margin: 0;
  padding-left: 0;
  list-style: none;
  display: grid;
  gap: 0.45rem;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  line-height: 1.6;
}
.sync-invite-secret {
  display: grid;
  gap: 0.75rem;
}
.sync-invite-masked {
  padding: 0.75rem 1rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-sm);
  background: var(--app-fill-subtle);
  font-family: var(--font-mono);
  font-size: var(--font-size-control);
  letter-spacing: 0.12em;
  color: var(--ui-text-muted);
  user-select: none;
}
.sync-invite-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.sync-invite-copied {
  font-size: var(--font-size-meta);
  color: var(--ui-success);
}
.sync-invite-empty {
  display: grid;
  justify-items: start;
  gap: 0.75rem;
}
.sync-invite-hint {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
.sync-invite-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
