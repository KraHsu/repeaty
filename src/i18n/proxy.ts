export const proxyMessages = {
  网络代理: 'Network proxy',
  '控制 Repeaty 桌面端对外网络请求的代理方式（设备同步、应用更新、插件网络、AI 模型与材料下载）。本地 MCP 连接始终直连，设置仅保存在当前设备。':
    'Control how the Repeaty desktop client routes outbound network requests (device sync, updates, plugin HTTP, AI models, and material downloads). Local MCP always connects directly; settings stay on this device.',
  '网络代理配置读取失败，已回退为系统代理；保存新设置前不会覆盖原文件。':
    'Could not read network proxy settings. Falling back to system proxy; the original file will remain until you save new settings.',
  代理模式: 'Proxy mode',
  使用系统代理: 'Use system proxy',
  '自动遵循操作系统代理设置及环境变量（HTTP_PROXY / HTTPS_PROXY / ALL_PROXY）。':
    'Follow OS proxy settings and environment variables (HTTP_PROXY / HTTPS_PROXY / ALL_PROXY).',
  使用自定义代理: 'Use custom proxy',
  '仅为 Repeaty 指定独立代理服务器，支持 HTTP、HTTPS、SOCKS5 与 SOCKS5H。':
    'Configure a dedicated proxy server for Repeaty (supports HTTP, HTTPS, SOCKS5, and SOCKS5H).',
  '不使用代理（直连）': 'No proxy (direct)',
  '忽略系统代理与环境变量，所有外部网络请求直接连接。':
    'Ignore OS proxy settings and environment variables; connect directly for all outbound requests.',
  '已检测到环境变量代理：{url}（系统图形代理配置也会自动生效）。':
    'Detected environment proxy: {url} (OS GUI proxy settings also apply automatically).',
  '将自动遵循操作系统代理设置与环境变量；若系统未启用代理则直接连接。':
    'Follows OS proxy settings and environment variables automatically; connects directly when no system proxy is configured.',
  代理服务器地址: 'Proxy server URL',
  '支持 http://、https://、socks5://、socks5h://（例如 http://127.0.0.1:7890 或 socks5h://127.0.0.1:7891）。':
    'Supports http://, https://, socks5://, and socks5h:// (for example http://127.0.0.1:7890 or socks5h://127.0.0.1:7891).',
  '代理用户名（可选）': 'Proxy username (optional)',
  '代理密码（可选）': 'Proxy password (optional)',
  '已保存代理密码，留空则保持不变': 'Proxy password saved; leave blank to keep unchanged',
  '代理凭据仅保存在当前设备，不会随学习库同步或出现在诊断信息中。':
    'Proxy credentials stay on this device and are never synced or included in diagnostics.',
  清除已保存的代理密码: 'Clear saved proxy password',
  '绕过代理列表（可选）': 'Bypass proxy list (optional)',
  '不经代理直连的主机、域名后缀或网段，用逗号或换行分隔。默认跳过本机回环地址。':
    'Comma- or newline-separated hosts, domain suffixes, or CIDRs to connect directly. Loopback addresses are bypassed by default.',
  '正在保存…': 'Saving…',
  保存代理设置: 'Save proxy settings',
  '正在测试…': 'Testing…',
  测试代理连接: 'Test proxy connection',
  有未保存更改: 'Unsaved changes',
  网络代理异常: 'Network proxy error',
  '网络代理设置已保存并立即生效。': 'Network proxy settings saved and applied immediately.',
  '代理连接正常（HTTP {status} · {latencyMs} ms）。':
    'Proxy connection succeeded (HTTP {status} · {latencyMs} ms).',
  '已收到远端响应（HTTP {status} · {latencyMs} ms），请核对代理规则。':
    'Received remote response (HTTP {status} · {latencyMs} ms); verify your proxy rules.',
  '测试通过：{targetUrl}（HTTP {status} · {latencyMs} ms）':
    'Test passed: {targetUrl} (HTTP {status} · {latencyMs} ms)',
  '远端返回异常状态：{targetUrl}（HTTP {status} · {latencyMs} ms）':
    'Remote returned unexpected status: {targetUrl} (HTTP {status} · {latencyMs} ms)',
  '请填写代理服务器地址。': 'Enter a proxy server URL.',
  '无法读取或更新网络代理配置，请重试。':
    'Could not load or update network proxy settings. Try again.',
  '网络代理设置未能保存，请检查应用数据目录权限后重试。':
    'Could not save network proxy settings. Check permissions on the app data directory and try again.',
  '代理地址格式无效，请检查协议、主机与端口。':
    'Invalid proxy URL format. Check the scheme, host, and port.',
  '仅支持 http://、https://、socks5:// 或 socks5h:// 代理协议。':
    'Only http://, https://, socks5://, and socks5h:// proxy schemes are supported.',
  '请勿在代理地址中内嵌用户名或密码，请使用下方的身份验证字段。':
    'Do not embed a username or password in the proxy URL. Use the authentication fields below.',
  '代理用户名或密码格式无效，请检查是否包含控制字符。':
    'Invalid proxy username or password format. Check for control characters.',
  '填写代理密码时，请同时填写代理用户名。': 'Enter a proxy username when setting a proxy password.',
  '绕过代理列表格式无效或超过长度限制。':
    'Bypass proxy list is invalid or exceeds the length limit.',
  '测试目标地址无效，请使用有效的 HTTPS 地址。': 'Invalid test target URL. Use a valid HTTPS URL.',
  '代理身份验证失败（HTTP 407），请检查用户名和密码。':
    'Proxy authentication failed (HTTP 407). Check your username and password.',
  '代理连接测试超时，请检查代理服务状态或网络后重试。':
    'Proxy connection test timed out. Check your proxy service or network and try again.',
  '无法连接代理服务器，请检查代理地址、端口及运行状态。':
    'Cannot connect to the proxy server. Check the address, port, and whether the proxy is running.',
  '代理连接测试失败，请检查代理配置后重试。':
    'Proxy connection test failed. Check your proxy configuration and try again.',
  '网络代理操作未完成，请重试。': 'The network proxy action did not finish. Try again.',
} as const
