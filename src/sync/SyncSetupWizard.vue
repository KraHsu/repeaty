<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { ChevronDown, ClipboardPaste, Eye, EyeOff, Laptop, Link2 } from '@lucide/vue'
import {
  SettingField,
  SettingGroup,
  UiButton,
  UiCheckbox,
  UiCollapsible,
  UiNotice,
  UiStatus,
} from '../components/ui'
import { desktopEdition } from '../edition'
import { t } from '../i18n'
import { friendlySyncMessage, parseInvitePreview, parseRelayHost } from './conflict-display'
import { isValidRelayUrl, type SyncAction, type SyncUiState } from './ui'

interface Props {
  state: SyncUiState
  busy: boolean
  unavailable: boolean
  showStep3?: boolean
  pristineStarter?: boolean
  runAction: (action: SyncAction) => Promise<boolean>
  joinAndSync?: (invite: string, options?: { clearPristineStarter?: boolean }) => Promise<boolean>
}

interface Emits {
  started: []
  openInvite: []
  finishWizard: []
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const mode = shallowRef<'choose' | 'first-device' | 'join'>(
  props.showStep3 ? 'first-device' : 'choose',
)
const step = shallowRef<1 | 2 | 3>(props.showStep3 ? 3 : 1)
const serverVerified = shallowRef(Boolean(props.showStep3))
const verifiedHost = shallowRef(props.state.relayUrl ? parseRelayHost(props.state.relayUrl) : '')

const relayUrl = shallowRef(props.state.relayUrl ?? '')
const relayUrlError = shallowRef('')
const tokenOpen = shallowRef(false)
const accessToken = shallowRef('')
const clearAccessToken = shallowRef(false)

const inviteText = shallowRef('')
const inviteRevealed = shallowRef(false)
const clearStarter = shallowRef(true)
const pasteError = shallowRef('')
const stepError = shallowRef('')
const stepAction = shallowRef<'check' | 'start' | 'join' | null>(null)

const alreadyGrouped = computed(() => Boolean(props.state.groupId))
const invitePreview = computed(() => parseInvitePreview(inviteText.value))
const inviteFieldError = computed(() => {
  if (pasteError.value) return t(pasteError.value)
  if (!invitePreview.value.valid && invitePreview.value.reason === 'invalid') {
    return t('邀请格式无效，请确认已完整复制另一台设备的同步邀请。')
  }
  return undefined
})
const relayFieldError = computed(() => {
  if (relayUrlError.value) return t(relayUrlError.value)
  if (step.value === 1 && stepError.value) return stepError.value
  return undefined
})

let alive = true
let generation = 0

watch(
  () => `${props.state.available}/${props.state.deviceId}`,
  () => {
    generation++
    mode.value = props.showStep3 ? 'first-device' : 'choose'
    step.value = props.showStep3 ? 3 : 1
    serverVerified.value = Boolean(props.showStep3)
    verifiedHost.value = props.state.relayUrl ? parseRelayHost(props.state.relayUrl) : ''
    relayUrl.value = props.state.relayUrl ?? ''
    relayUrlError.value = ''
    tokenOpen.value = false
    accessToken.value = ''
    clearAccessToken.value = false
    inviteText.value = ''
    inviteRevealed.value = false
    clearStarter.value = true
    pasteError.value = ''
    stepError.value = ''
    stepAction.value = null
  },
)

watch(
  () => props.state.groupId,
  (next, previous) => {
    if (previous && next !== previous) {
      generation++
      accessToken.value = ''
      clearAccessToken.value = false
      inviteText.value = ''
      inviteRevealed.value = false
      pasteError.value = ''
      stepError.value = ''
    }
  },
)

watch(
  () => props.showStep3,
  (active) => {
    if (active) {
      mode.value = 'first-device'
      step.value = 3
      serverVerified.value = true
    }
  },
)

onUnmounted(() => {
  alive = false
  generation++
  accessToken.value = ''
  inviteText.value = ''
  inviteRevealed.value = false
})

function chooseFirstDevice() {
  mode.value = 'first-device'
  step.value = 1
  serverVerified.value = false
  stepError.value = ''
  relayUrlError.value = ''
  if (!relayUrl.value && props.state.relayUrl) relayUrl.value = props.state.relayUrl
}

function chooseJoin() {
  mode.value = 'join'
  stepError.value = ''
  pasteError.value = ''
  inviteRevealed.value = false
  clearStarter.value = true
}

function goBackToChoose() {
  mode.value = 'choose'
  step.value = 1
  serverVerified.value = false
  stepError.value = ''
  relayUrlError.value = ''
  pasteError.value = ''
  accessToken.value = ''
  inviteText.value = ''
  inviteRevealed.value = false
}

function updateRelayUrl(value: unknown) {
  relayUrl.value = String(value)
  relayUrlError.value = ''
  stepError.value = ''
  serverVerified.value = false
}

function updateAccessToken(value: unknown) {
  accessToken.value = String(value)
  stepError.value = ''
  if (accessToken.value) clearAccessToken.value = false
}

function updateClearAccessToken(value: unknown) {
  clearAccessToken.value = Boolean(value)
  stepError.value = ''
  if (clearAccessToken.value) accessToken.value = ''
}

function updateInvite(value: unknown) {
  inviteText.value = String(value)
  pasteError.value = ''
  stepError.value = ''
}

async function checkAndContinue() {
  const value = relayUrl.value.trim()
  if (!isValidRelayUrl(value)) {
    relayUrlError.value =
      '请输入有效的 HTTPS 服务器地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。'
    return
  }
  const current = generation
  stepError.value = ''
  relayUrlError.value = ''
  stepAction.value = 'check'
  const token = accessToken.value.trim()
  const tokenOpts = clearAccessToken.value
    ? { clearAccessToken: true }
    : token
      ? { accessToken: token }
      : {}

  try {
    const checkOk = await props.runAction({
      type: 'check',
      relayUrl: value,
      ...tokenOpts,
    })
    if (!alive || current !== generation) return
    if (!checkOk) {
      stepError.value = friendlySyncMessage(
        props.state.error || '无法连接同步服务器，请检查服务器地址和网络连接。',
      )
      return
    }

    const configureOk = await props.runAction({
      type: 'configure',
      relayUrl: value,
      ...tokenOpts,
    })
    if (!alive || current !== generation) return
    if (!configureOk) {
      stepError.value = friendlySyncMessage(props.state.error || '同步操作未完成，请重试。')
      return
    }

    accessToken.value = ''
    clearAccessToken.value = false
    serverVerified.value = true
    verifiedHost.value = parseRelayHost(value)
    step.value = 2
  } finally {
    if (alive && current === generation && stepAction.value === 'check') {
      stepAction.value = null
    }
  }
}

async function startSync() {
  if (!serverVerified.value || props.unavailable) return
  const current = generation
  stepError.value = ''
  stepAction.value = 'start'
  try {
    const ok = await props.runAction({ type: 'start' })
    if (!alive || current !== generation) return
    if (!ok) {
      stepError.value = friendlySyncMessage(props.state.error || '同步操作未完成，请重试。')
      return
    }
    step.value = 3
    emit('started')
  } finally {
    if (alive && current === generation && stepAction.value === 'start') {
      stepAction.value = null
    }
  }
}

async function pasteInvite() {
  if (props.unavailable || alreadyGrouped.value) return
  const current = generation
  pasteError.value = ''
  stepError.value = ''
  try {
    const text = await navigator.clipboard.readText()
    if (!alive || current !== generation) return
    inviteText.value = text.trim()
  } catch {
    if (alive && current === generation) {
      pasteError.value = '无法读取剪贴板，请手动粘贴邀请。'
    }
  }
}

async function joinAndSync() {
  if (props.unavailable || alreadyGrouped.value || !invitePreview.value.valid) return
  const trimmed = inviteText.value.trim()
  const shouldClearStarter = Boolean(props.pristineStarter && clearStarter.value)
  const current = generation
  stepError.value = ''
  pasteError.value = ''
  stepAction.value = 'join'
  try {
    if (props.joinAndSync) {
      const ok = await props.joinAndSync(
        trimmed,
        shouldClearStarter ? { clearPristineStarter: true } : undefined,
      )
      if (!alive || current !== generation) return
      if (!ok) {
        stepError.value = friendlySyncMessage(props.state.error || '同步操作未完成，请重试。')
        return
      }
      inviteText.value = ''
      inviteRevealed.value = false
      return
    }
    const joined = await props.runAction({
      type: 'join',
      invite: trimmed,
      ...(shouldClearStarter ? { clearPristineStarter: true } : {}),
    })
    if (!alive || current !== generation) return
    if (!joined) {
      stepError.value = friendlySyncMessage(props.state.error || '同步操作未完成，请重试。')
      return
    }
    inviteText.value = ''
    inviteRevealed.value = false
    await props.runAction({ type: 'exchange' })
  } finally {
    if (alive && current === generation && stepAction.value === 'join') {
      stepAction.value = null
    }
  }
}
</script>

<template>
  <SettingGroup
    v-if="mode === 'choose'"
    :title="t('在多台设备间同步学习库')"
    :description="t('同步内容在离开这台设备前已完成端到端加密，同步服务器无法读取你的卡片和记录。')"
  >
    <p v-if="!desktopEdition" class="sync-wizard-note">
      {{ t('网页版凭据保存在当前浏览器存储中，清理站点数据后需要重新加入同步。') }}
    </p>
    <div class="sync-choice-grid">
      <button
        type="button"
        class="sync-choice-card"
        :disabled="unavailable"
        @click="chooseFirstDevice"
      >
        <span class="sync-choice-icon" aria-hidden="true"><Laptop :size="18" /></span>
        <span class="sync-choice-copy">
          <span class="sync-choice-title">{{ t('这是我的第一台设备') }}</span>
          <span class="sync-choice-desc">{{ t('配置同步服务器并开启加密同步') }}</span>
        </span>
      </button>

      <button type="button" class="sync-choice-card" :disabled="unavailable" @click="chooseJoin">
        <span class="sync-choice-icon" aria-hidden="true"><Link2 :size="18" /></span>
        <span class="sync-choice-copy">
          <span class="sync-choice-title">{{ t('加入我的其他设备') }}</span>
          <span class="sync-choice-desc">{{ t('粘贴来自另一台设备的同步邀请') }}</span>
        </span>
      </button>
    </div>
  </SettingGroup>

  <SettingGroup
    v-else-if="mode === 'first-device'"
    :title="t('这是我的第一台设备')"
    :description="
      step === 1
        ? t('当前尚未提供默认官方同步服务器，请填写自建或可信的 HTTPS 服务器地址。')
        : step === 2
          ? t('创建加密同步')
          : t('添加另一台设备')
    "
  >
    <ol class="sync-stepper" :aria-label="t('这是我的第一台设备')">
      <li
        class="sync-step-pill"
        :class="{ 'sync-step-pill--active': step === 1, 'sync-step-pill--done': step > 1 }"
        :aria-current="step === 1 ? 'step' : undefined"
      >
        {{ t('1 连接') }}
      </li>
      <li class="sync-step-sep" aria-hidden="true">·</li>
      <li
        class="sync-step-pill"
        :class="{ 'sync-step-pill--active': step === 2, 'sync-step-pill--done': step > 2 }"
        :aria-current="step === 2 ? 'step' : undefined"
      >
        {{ t('2 加密') }}
      </li>
      <li class="sync-step-sep" aria-hidden="true">·</li>
      <li
        class="sync-step-pill"
        :class="{ 'sync-step-pill--active': step === 3 }"
        :aria-current="step === 3 ? 'step' : undefined"
      >
        {{ t('3 邀请') }}
      </li>
    </ol>

    <form v-if="step === 1" class="sync-wizard-form" @submit.prevent="checkAndContinue">
      <SettingField
        id="sync-relay-url"
        :label="t('同步服务器地址')"
        :model-value="relayUrl"
        :error="relayFieldError"
        :disabled="unavailable"
        placeholder="https://relay.example.com"
        autocomplete="off"
        :spellcheck="false"
        :description="
          t(
            '请填写自建或可信的 HTTPS 同步服务器地址，例如 https://relay.example.com。本机调试仅允许 http://localhost、127.0.0.1 或 [::1]。',
          )
        "
        @update:model-value="updateRelayUrl"
      />

      <UiCollapsible v-model:open="tokenOpen" class="sync-token-disclosure">
        <template #default="{ open }">
          <UiButton variant="ghost" :aria-expanded="open">
            {{ t('服务器需要访问令牌？') }}
            <ChevronDown :size="15" :class="{ 'sync-chevron-open': open }" aria-hidden="true" />
          </UiButton>
        </template>
        <template #content>
          <div class="sync-token-fields">
            <SettingField
              id="sync-access-token"
              type="password"
              :label="t('访问令牌（服务器要求时填写）')"
              :model-value="accessToken"
              :disabled="unavailable || clearAccessToken"
              :placeholder="state.hasAccessToken ? t('已保存访问令牌，留空则保持不变') : ''"
              autocomplete="off"
              :spellcheck="false"
              :description="
                t('如果同步服务器启用了访问控制，请填写访问令牌。令牌仅保存在这台设备。')
              "
              @update:model-value="updateAccessToken"
            />
            <SettingField
              v-if="state.hasAccessToken"
              id="sync-clear-token"
              type="checkbox"
              :label="t('清除已保存的访问令牌')"
              :model-value="clearAccessToken"
              :disabled="unavailable"
              @update:model-value="updateClearAccessToken"
            />
          </div>
        </template>
      </UiCollapsible>

      <div class="sync-wizard-actions">
        <UiButton variant="ghost" :disabled="busy" @click="goBackToChoose">{{
          t('返回')
        }}</UiButton>
        <UiButton
          type="submit"
          variant="primary"
          :busy="stepAction === 'check'"
          :disabled="unavailable || !relayUrl.trim()"
        >
          {{ t('检查并继续') }}
        </UiButton>
      </div>
    </form>

    <div v-else-if="step === 2 && serverVerified" class="sync-wizard-step">
      <div class="sync-verified-row">
        <UiStatus tone="success">{{ t('已连接服务器：{host}', { host: verifiedHost }) }}</UiStatus>
      </div>
      <p class="sync-wizard-note">
        {{ t('将在这台设备生成专属端到端加密密钥，仅保存在本机。同步服务器无法读取明文内容。') }}
      </p>
      <UiNotice v-if="stepError" tone="error">{{ stepError }}</UiNotice>
      <div class="sync-wizard-actions">
        <UiButton variant="ghost" :disabled="busy" @click="step = 1">{{ t('返回') }}</UiButton>
        <UiButton
          variant="primary"
          :busy="stepAction === 'start'"
          :disabled="unavailable"
          @click="startSync"
        >
          {{ t('开始同步') }}
        </UiButton>
      </div>
    </div>

    <div v-else-if="step === 3" class="sync-wizard-step">
      <div class="sync-verified-row">
        <UiStatus tone="success">{{ t('同步组已创建。') }}</UiStatus>
      </div>
      <p class="sync-wizard-note">
        {{ t('已在这台设备开启加密同步。你可以立即邀请另一台设备加入，或稍后在同步设置中添加。') }}
      </p>
      <div class="sync-wizard-actions">
        <UiButton variant="primary" :disabled="unavailable" @click="emit('openInvite')">
          {{ t('添加另一台设备') }}
        </UiButton>
        <UiButton variant="ghost" :disabled="busy" @click="emit('finishWizard')">
          {{ t('稍后添加') }}
        </UiButton>
      </div>
    </div>
  </SettingGroup>

  <SettingGroup
    v-else
    :title="t('加入我的其他设备')"
    :description="t('粘贴来自另一台设备的同步邀请，无需对方同时在线。')"
  >
    <UiNotice v-if="alreadyGrouped" tone="warning">{{
      t('这个学习库已在另一组同步中，请先在「高级 → 退出同步」中退出当前同步。')
    }}</UiNotice>

    <UiNotice v-if="stepError" tone="error">{{ stepError }}</UiNotice>

    <form class="sync-wizard-form" @submit.prevent="joinAndSync">
      <SettingField
        id="sync-join-invite"
        :type="inviteRevealed ? 'textarea' : 'password'"
        :rows="3"
        :monospace="inviteRevealed"
        :label="t('另一台设备的同步邀请')"
        :model-value="inviteText"
        :error="inviteFieldError"
        :disabled="unavailable || alreadyGrouped"
        autocomplete="off"
        :spellcheck="false"
        @update:model-value="updateInvite"
      />

      <div class="sync-invite-tools">
        <UiButton
          variant="secondary"
          :disabled="unavailable || alreadyGrouped"
          @click="pasteInvite"
        >
          <ClipboardPaste :size="15" aria-hidden="true" />
          {{ t('从剪贴板粘贴') }}
        </UiButton>
        <UiButton
          variant="ghost"
          :disabled="unavailable || alreadyGrouped"
          :aria-pressed="inviteRevealed"
          @click="inviteRevealed = !inviteRevealed"
        >
          <EyeOff v-if="inviteRevealed" :size="15" aria-hidden="true" />
          <Eye v-else :size="15" aria-hidden="true" />
          {{ t(inviteRevealed ? '隐藏' : '显示') }}
        </UiButton>
      </div>

      <div v-if="invitePreview.valid" class="sync-host-preview" role="status">
        <UiStatus tone="success">
          {{
            invitePreview.hasAccessToken
              ? t('将连接到 {host} · 含访问令牌', { host: invitePreview.host })
              : t('将连接到 {host}', { host: invitePreview.host })
          }}
        </UiStatus>
      </div>

      <div v-if="pristineStarter" class="sync-starter-option">
        <label class="sync-starter-checkbox">
          <UiCheckbox v-model="clearStarter" :disabled="unavailable || alreadyGrouped" />
          <span>{{ t('加入前清空本机未修改的默认入门卡组（推荐）') }}</span>
        </label>
        <p class="sync-starter-note">
          {{
            t(
              '检测到当前学习库仅含未学习的默认入门卡组。清空后再加入，可避免与已有设备的入门卡组重复。',
            )
          }}
        </p>
      </div>

      <div class="sync-wizard-actions">
        <UiButton variant="ghost" :disabled="busy" @click="goBackToChoose">{{
          t('返回')
        }}</UiButton>
        <UiButton
          type="submit"
          variant="primary"
          :busy="stepAction === 'join'"
          :disabled="unavailable || alreadyGrouped || !invitePreview.valid"
        >
          {{ t('加入并同步') }}
        </UiButton>
      </div>
    </form>
  </SettingGroup>
</template>

<style scoped>
.sync-wizard-note {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  line-height: 1.6;
}
.sync-choice-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.sync-choice-card {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  width: 100%;
  padding: 1rem;
  text-align: left;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--app-fill-subtle);
  color: var(--ui-text);
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--ease-standard),
    border-color var(--motion-fast) var(--ease-standard);
}
.sync-choice-card:hover:not(:disabled) {
  background: var(--app-fill-hover);
  border-color: var(--ui-border-accented);
}
.sync-choice-card:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
}
.sync-choice-card:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.sync-choice-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  border: 1px solid var(--ui-border-muted);
  background: var(--ui-bg);
  color: var(--ui-primary);
}
.sync-choice-copy {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
}
.sync-choice-title {
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
}
.sync-choice-desc {
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
  line-height: 1.5;
}
.sync-stepper {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin: 0;
  padding: 0 0 0.75rem;
  list-style: none;
  border-bottom: 1px solid var(--ui-border-muted);
  font-size: var(--font-size-meta);
}
.sync-step-pill {
  color: var(--ui-text-muted);
}
.sync-step-pill--active {
  color: var(--ui-primary);
  font-weight: var(--font-weight-semibold);
}
.sync-step-pill--done {
  color: var(--ui-text);
}
.sync-step-sep {
  color: var(--ui-text-dimmed);
}
.sync-wizard-form,
.sync-wizard-step {
  display: grid;
  gap: 1rem;
}
.sync-wizard-form :deep(.ui-setting-field) {
  padding-inline: 0;
}
.sync-wizard-form :deep(.ui-setting-field:not(:last-child)::after) {
  inset-inline-start: 0;
}
.sync-token-fields {
  display: grid;
  gap: 0.75rem;
  padding-top: 0.5rem;
}
.sync-chevron-open {
  transform: rotate(180deg);
}
.sync-invite-tools,
.sync-wizard-actions,
.sync-verified-row,
.sync-host-preview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.625rem;
}
.sync-wizard-actions {
  justify-content: flex-end;
  padding-top: 0.25rem;
}
.sync-starter-option {
  display: grid;
  gap: 0.35rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.sync-starter-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
  cursor: pointer;
}
.sync-starter-note {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  line-height: 1.5;
}
@media (max-width: 640px) {
  .sync-choice-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
