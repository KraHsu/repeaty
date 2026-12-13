<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { SettingField, SettingGroup, UiButton, UiNotice } from '../components/ui'
import { t } from '../i18n'
import { useOptionalNotifications } from '../notifications'
import {
  DEFAULT_NO_PROXY,
  configureProxy,
  proxyError,
  proxyStatus,
  testProxy,
  validateProxyUrlInput,
  type ProxyConfigurationInput,
  type ProxyMode,
  type ProxyStatus,
  type ProxyTestResult,
} from './proxy'

const notifications = useOptionalNotifications()
const status = shallowRef<ProxyStatus>()
const mode = ref<ProxyMode>('system')
const url = ref('')
const username = ref('')
const password = ref('')
const clearPassword = ref(false)
const noProxy = ref(DEFAULT_NO_PROXY)
const urlError = ref('')
const busy = ref<'' | 'load' | 'save' | 'test'>('')
const error = ref('')
const feedback = ref('')
const testResult = shallowRef<ProxyTestResult | null>(null)

let alive = true

const modeOptions = computed(() => [
  {
    value: 'system',
    label: t('使用系统代理'),
    description: t('自动遵循操作系统代理设置及环境变量（HTTP_PROXY / HTTPS_PROXY / ALL_PROXY）。'),
  },
  {
    value: 'custom',
    label: t('使用自定义代理'),
    description: t('仅为 Repeaty 指定独立代理服务器，支持 HTTP、HTTPS、SOCKS5 与 SOCKS5H。'),
  },
  {
    value: 'direct',
    label: t('不使用代理（直连）'),
    description: t('忽略系统代理与环境变量，所有外部网络请求直接连接。'),
  },
])

const savedPasswordApplies = computed(() => {
  const saved = status.value?.configuration
  if (!saved?.hasPassword) return false
  return url.value.trim() === saved.url && username.value.trim() === saved.username
})

const dirty = computed(() => {
  const saved = status.value?.configuration
  if (!saved) return false
  return (
    mode.value !== saved.mode ||
    url.value.trim() !== saved.url ||
    username.value.trim() !== saved.username ||
    noProxy.value.trim() !== saved.noProxy ||
    Boolean(password.value) ||
    clearPassword.value
  )
})

function syncFormFromStatus(next: ProxyStatus) {
  status.value = next
  mode.value = next.configuration.mode
  url.value = next.configuration.url
  username.value = next.configuration.username
  password.value = ''
  clearPassword.value = false
  noProxy.value = next.configuration.noProxy
  urlError.value = ''
}

function buildDraftInput(): ProxyConfigurationInput | null {
  urlError.value = ''
  const trimmedUrl = url.value.trim()
  if (mode.value === 'custom' || trimmedUrl) {
    const issue = validateProxyUrlInput(trimmedUrl)
    if (issue) {
      urlError.value = issue
      return null
    }
  }
  if (password.value && !username.value.trim()) {
    error.value = '填写代理密码时，请同时填写代理用户名。'
    return null
  }
  return {
    mode: mode.value,
    url: trimmedUrl,
    username: username.value.trim(),
    ...(savedPasswordApplies.value && clearPassword.value
      ? { clearPassword: true }
      : password.value
        ? { password: password.value }
        : {}),
    noProxy: noProxy.value.trim(),
  }
}

function updateMode(value: unknown) {
  const next = String(value)
  if (next === 'system' || next === 'custom' || next === 'direct') {
    mode.value = next
    urlError.value = ''
    error.value = ''
    testResult.value = null
  }
}

function updateUrl(value: unknown) {
  url.value = String(value)
  urlError.value = ''
  if (!savedPasswordApplies.value) clearPassword.value = false
}

function updateUsername(value: unknown) {
  username.value = String(value)
  if (!savedPasswordApplies.value) clearPassword.value = false
}

function updatePassword(value: unknown) {
  password.value = String(value)
  if (password.value) clearPassword.value = false
}

function updateClearPassword(value: unknown) {
  clearPassword.value = Boolean(value)
  if (clearPassword.value) password.value = ''
}

function updateNoProxy(value: unknown) {
  noProxy.value = String(value)
}

async function runAction(kind: 'load' | 'save' | 'test', work: () => Promise<void>) {
  if (busy.value) return
  busy.value = kind
  error.value = ''
  feedback.value = ''
  try {
    await work()
  } catch (reason) {
    if (alive) error.value = proxyError(reason)
  } finally {
    if (alive) busy.value = ''
  }
}

async function saveSettings() {
  const draft = buildDraftInput()
  if (!draft) return
  await runAction('save', async () => {
    const next = await configureProxy(draft)
    if (alive) {
      syncFormFromStatus(next)
      testResult.value = null
      feedback.value = '网络代理设置已保存并立即生效。'
    }
  })
}

async function runConnectionTest() {
  const draft = buildDraftInput()
  if (!draft) return
  testResult.value = null
  await runAction('test', async () => {
    const result = await testProxy({ configuration: draft })
    if (alive) {
      testResult.value = result
      feedback.value = result.ok
        ? t('代理连接正常（HTTP {status} · {latencyMs} ms）。', {
            status: result.status,
            latencyMs: result.latencyMs,
          })
        : t('已收到远端响应（HTTP {status} · {latencyMs} ms），请核对代理规则。', {
            status: result.status,
            latencyMs: result.latencyMs,
          })
    }
  })
}

async function reloadStatus() {
  await runAction('load', async () => {
    const next = await proxyStatus()
    if (alive) syncFormFromStatus(next)
  })
}

onMounted(() => {
  void reloadStatus()
})

onUnmounted(() => {
  alive = false
  password.value = ''
})

watch(error, (value) => {
  if (value && notifications) {
    notifications.notify(value, 'error', 'system', {
      title: '网络代理异常',
      presentation: 'toast',
    })
  }
})

watch(feedback, (value) => {
  if (value && notifications) {
    notifications.notify(value, 'info', 'system', {
      title: '网络代理',
      skipLog: true,
    })
  }
})
</script>

<template>
  <div class="proxy-settings" :aria-busy="!!busy" :aria-label="t('网络代理')">
    <UiNotice v-if="!notifications && error" tone="error">{{ t(error) }}</UiNotice>
    <UiNotice v-if="!notifications && feedback" tone="info" role="status">{{
      t(feedback)
    }}</UiNotice>

    <SettingGroup
      :title="t('网络代理')"
      :description="
        t(
          '控制 Repeaty 桌面端对外网络请求的代理方式（设备同步、应用更新、插件网络、AI 模型与材料下载）。本地 MCP 连接始终直连，设置仅保存在当前设备。',
        )
      "
    >
      <UiNotice v-if="status?.configurationError" tone="warning">{{
        t('网络代理配置读取失败，已回退为系统代理；保存新设置前不会覆盖原文件。')
      }}</UiNotice>

      <form class="proxy-form" @submit.prevent="saveSettings">
        <SettingField
          id="proxy-mode"
          type="radio"
          :label="t('代理模式')"
          :model-value="mode"
          :options="modeOptions"
          :disabled="!!busy"
          @update:model-value="updateMode"
        />

        <UiNotice v-if="mode === 'system'" tone="info">
          {{
            status?.detectedEnvProxy
              ? t('已检测到环境变量代理：{url}（系统图形代理配置也会自动生效）。', {
                  url: status.detectedEnvProxy,
                })
              : t('将自动遵循操作系统代理设置与环境变量；若系统未启用代理则直接连接。')
          }}
        </UiNotice>

        <div v-if="mode === 'custom'" class="proxy-custom-fields">
          <SettingField
            id="proxy-url"
            :label="t('代理服务器地址')"
            :model-value="url"
            :error="urlError ? t(urlError) : undefined"
            :disabled="!!busy"
            :monospace="true"
            placeholder="http://127.0.0.1:7890"
            autocomplete="off"
            :spellcheck="false"
            :description="
              t(
                '支持 http://、https://、socks5://、socks5h://（例如 http://127.0.0.1:7890 或 socks5h://127.0.0.1:7891）。',
              )
            "
            @update:model-value="updateUrl"
          />

          <SettingField
            id="proxy-username"
            :label="t('代理用户名（可选）')"
            :model-value="username"
            :disabled="!!busy"
            autocomplete="off"
            :spellcheck="false"
            @update:model-value="updateUsername"
          />

          <SettingField
            id="proxy-password"
            type="password"
            :label="t('代理密码（可选）')"
            :model-value="password"
            :disabled="!!busy || (savedPasswordApplies && clearPassword)"
            :placeholder="savedPasswordApplies ? t('已保存代理密码，留空则保持不变') : ''"
            autocomplete="off"
            :spellcheck="false"
            :description="t('代理凭据仅保存在当前设备，不会随学习库同步或出现在诊断信息中。')"
            @update:model-value="updatePassword"
          />

          <SettingField
            v-if="savedPasswordApplies"
            id="proxy-clear-password"
            type="checkbox"
            :label="t('清除已保存的代理密码')"
            :model-value="clearPassword"
            :disabled="!!busy"
            @update:model-value="updateClearPassword"
          />

          <SettingField
            id="proxy-no-proxy"
            type="textarea"
            :rows="2"
            :monospace="true"
            :label="t('绕过代理列表（可选）')"
            :model-value="noProxy"
            :disabled="!!busy"
            :placeholder="DEFAULT_NO_PROXY"
            autocomplete="off"
            :spellcheck="false"
            :description="
              t('不经代理直连的主机、域名后缀或网段，用逗号或换行分隔。默认跳过本机回环地址。')
            "
            @update:model-value="updateNoProxy"
          />
        </div>

        <p v-if="testResult" class="proxy-test-summary" role="status">
          {{
            testResult.ok
              ? t('测试通过：{targetUrl}（HTTP {status} · {latencyMs} ms）', {
                  targetUrl: testResult.targetUrl,
                  status: testResult.status,
                  latencyMs: testResult.latencyMs,
                })
              : t('远端返回异常状态：{targetUrl}（HTTP {status} · {latencyMs} ms）', {
                  targetUrl: testResult.targetUrl,
                  status: testResult.status,
                  latencyMs: testResult.latencyMs,
                })
          }}
        </p>

        <div class="proxy-actions">
          <UiButton type="submit" variant="primary" :disabled="!!busy">
            {{ t(busy === 'save' ? '正在保存…' : '保存代理设置') }}
          </UiButton>
          <UiButton type="button" variant="secondary" :disabled="!!busy" @click="runConnectionTest">
            {{ t(busy === 'test' ? '正在测试…' : '测试代理连接') }}
          </UiButton>
          <span v-if="dirty" class="proxy-dirty-hint">{{ t('有未保存更改') }}</span>
        </div>
      </form>
    </SettingGroup>
  </div>
</template>

<style scoped>
.proxy-settings {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.proxy-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.proxy-custom-fields {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
  padding-top: 0.25rem;
}

.proxy-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.625rem;
  padding-top: 0.25rem;
}

.proxy-dirty-hint {
  font-size: var(--font-size-meta);
  color: var(--muted);
}

.proxy-test-summary {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--muted);
  font-family: var(--font-mono);
}
</style>
