/**
 * Window chrome platform detection. Pure browser APIs only, so the static web build can
 * share it without pulling in desktop runtime modules.
 */
export type WindowPlatform = 'macos' | 'windows' | 'linux' | 'other'

interface NavigatorLike {
  userAgent?: string
  platform?: string
  userAgentData?: { platform?: string }
}

export function detectWindowPlatform(
  source: NavigatorLike | undefined = typeof navigator === 'undefined'
    ? undefined
    : (navigator as NavigatorLike),
): WindowPlatform {
  const hint = `${source?.userAgentData?.platform ?? ''} ${source?.platform ?? ''} ${
    source?.userAgent ?? ''
  }`
  if (/mac/i.test(hint)) return 'macos'
  if (/win/i.test(hint)) return 'windows'
  if (/linux|x11|cros/i.test(hint)) return 'linux'
  return 'other'
}

/** macOS draws real traffic lights; Windows and Linux use Repeaty's own window buttons. */
export function usesNativeWindowControls(platform: WindowPlatform): boolean {
  return platform === 'macos'
}

/**
 * Exposes the chrome mode to CSS on the document root (`data-window-controls` and
 * `data-window-platform`). Returns a cleanup that only removes values it still owns.
 */
export function applyWindowChrome(root: HTMLElement, platform: WindowPlatform): () => void {
  const controls = usesNativeWindowControls(platform) ? 'native' : 'custom'
  root.dataset.windowControls = controls
  root.dataset.windowPlatform = platform
  return () => {
    if (root.dataset.windowControls === controls) delete root.dataset.windowControls
    if (root.dataset.windowPlatform === platform) delete root.dataset.windowPlatform
  }
}
