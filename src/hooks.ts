export type Warn = (error: unknown) => void | Promise<void>
/** 정보 로그 한 줄을 받는다. 서버는 이 줄을 opencode 서버 로그에 쓴다. */
export type Log = (message: string) => void

export function safeHook<Args extends unknown[]>(
  warn: Warn,
  fn: (...args: Args) => void | Promise<void>,
): (...args: Args) => Promise<void> {
  return async (...args) => {
    try {
      await fn(...args)
    } catch (error) { // no-excuse-ok: catch -- the hook is the host error boundary
      await Promise.resolve().then(() => warn(error)).catch(() => {
        // A broken warning sink cannot reject the host's hook.
      })
    }
  }
}
