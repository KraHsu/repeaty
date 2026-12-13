import { invoke } from '@tauri-apps/api/core'
export function handleExternalLinks() {
  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>('a[href]')
      if (!link || !/^https?:/.test(link.href)) return
      event.preventDefault()
      void invoke('open_external', { url: link.href }).catch(() => {
        /* Native opener reports failure without navigating the app. */
      })
    },
    true,
  )
}
