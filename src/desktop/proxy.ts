import { invoke } from '@tauri-apps/api/core'

export type ProxyMode = 'system' | 'custom' | 'direct'

export interface ProxyConfigurationView {
  mode: ProxyMode
  url: string
  username: string
  hasPassword: boolean
  noProxy: string
}

export interface ProxyStatus {
  configuration: ProxyConfigurationView
  detectedEnvProxy: string | null
  configurationError: boolean
}

export interface ProxyConfigurationInput {
  mode: ProxyMode
  url: string
  username: string
  password?: string
  clearPassword?: boolean
  noProxy: string
}

export interface ProxyTestInput {
  configuration?: ProxyConfigurationInput
  targetUrl?: string
}

export interface ProxyTestResult {
  ok: boolean
  status: number
  latencyMs: number
  targetUrl: string
  mode: ProxyMode
}

export const DEFAULT_NO_PROXY = 'localhost, 127.0.0.1, ::1'
const MAX_URL_LEN = 2048

export const proxyStatus = () => invoke<ProxyStatus>('desktop_proxy_status')
export const configureProxy = (configuration: ProxyConfigurationInput) =>
  invoke<ProxyStatus>('desktop_proxy_configure', { configuration })
export const testProxy = (input?: ProxyTestInput) =>
  invoke<ProxyTestResult>('desktop_proxy_test', { input })

/** Client-side input feedback only. Rust independently enforces the exact same URL policy. */
export function validateProxyUrlInput(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return '请填写代理服务器地址。'
  if (trimmed.length > MAX_URL_LEN || /[\u0000-\u0020\u007f]/.test(trimmed)) {
    return '代理地址格式无效，请检查协议、主机与端口。'
  }
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//)
  if (!schemeMatch) return '代理地址格式无效，请检查协议、主机与端口。'
  const scheme = schemeMatch[1]!.toLowerCase()
  if (!['http', 'https', 'socks5', 'socks5h'].includes(scheme)) {
    return '仅支持 http://、https://、socks5:// 或 socks5h:// 代理协议。'
  }
  const rest = trimmed.slice(schemeMatch[0].length)
  if (!rest || rest.includes('?') || rest.includes('#')) {
    return '代理地址格式无效，请检查协议、主机与端口。'
  }
  const slashIndex = rest.indexOf('/')
  if (slashIndex !== -1 && slashIndex !== rest.length - 1) {
    return '代理地址格式无效，请检查协议、主机与端口。'
  }
  const authority = slashIndex === -1 ? rest : rest.slice(0, slashIndex)
  if (!authority) return '代理地址格式无效，请检查协议、主机与端口。'
  if (authority.includes('@')) {
    return '请勿在代理地址中内嵌用户名或密码，请使用下方的身份验证字段。'
  }
  try {
    const normalized = new URL(`http://${authority}`)
    if (!normalized.hostname) return '代理地址格式无效，请检查协议、主机与端口。'
  } catch {
    return '代理地址格式无效，请检查协议、主机与端口。'
  }
  return null
}

export function proxyError(error: unknown): string {
  const code = error instanceof Error ? error.message : String(error)
  return (
    (
      {
        'desktop-proxy-unavailable': '无法读取或更新网络代理配置，请重试。',
        'desktop-proxy-save-failed': '网络代理设置未能保存，请检查应用数据目录权限后重试。',
        'desktop-proxy-invalid-url': '代理地址格式无效，请检查协议、主机与端口。',
        'desktop-proxy-invalid-scheme':
          '仅支持 http://、https://、socks5:// 或 socks5h:// 代理协议。',
        'desktop-proxy-embedded-credentials':
          '请勿在代理地址中内嵌用户名或密码，请使用下方的身份验证字段。',
        'desktop-proxy-invalid-credentials': '代理用户名或密码格式无效，请检查是否包含控制字符。',
        'desktop-proxy-username-required': '填写代理密码时，请同时填写代理用户名。',
        'desktop-proxy-invalid-no-proxy': '绕过代理列表格式无效或超过长度限制。',
        'desktop-proxy-invalid-test-url': '测试目标地址无效，请使用有效的 HTTPS 地址。',
        'desktop-proxy-auth-required': '代理身份验证失败（HTTP 407），请检查用户名和密码。',
        'desktop-proxy-test-timeout': '代理连接测试超时，请检查代理服务状态或网络后重试。',
        'desktop-proxy-test-connect-failed': '无法连接代理服务器，请检查代理地址、端口及运行状态。',
        'desktop-proxy-test-failed': '代理连接测试失败，请检查代理配置后重试。',
      } as Record<string, string>
    )[code] ?? '网络代理操作未完成，请重试。'
  )
}
