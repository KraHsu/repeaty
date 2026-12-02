/**
 * Checks whether reduced motion is active via either the application's own
 * `data-reduce-motion` preference or the operating system media query.
 * All JS / Web Animations API motion should gate on this helper so app-level
 * reduced motion is honored alongside CSS rules.
 */
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-reduce-motion')
    if (attr !== null && attr !== 'false') return true
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  return false
}
