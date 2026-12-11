import type { DisplayMessage } from '../i18n'
export interface ScopedActionOptions {
  presentation?: 'auto' | 'toast' | 'modal'
  context?: string
}
export interface ScopedActionEnvironment {
  scope(): string
  alive(): boolean
  start(): void
  success(message?: DisplayMessage, options?: ScopedActionOptions): void
  failure(error: unknown, options?: ScopedActionOptions): void
}
/** Delayed work may finish for its repository, but cannot update another view's feedback. */
export function createScopedActionRunner(environment: ScopedActionEnvironment) {
  return async (
    action: () => Promise<void>,
    message?: DisplayMessage,
    options?: ScopedActionOptions,
  ) => {
    const scope = environment.scope()
    const ownsScope = () => environment.alive() && scope === environment.scope()
    environment.start()
    try {
      await action()
      if (!ownsScope()) return false
      if (options !== undefined) environment.success(message, options)
      else environment.success(message)
      return true
    } catch (error) {
      if (ownsScope()) {
        if (options !== undefined) environment.failure(error, options)
        else environment.failure(error)
      }
      return false
    }
  }
}
