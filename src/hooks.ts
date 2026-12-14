import type { Plugin } from "@opencode/plugin"

export type Warn = (error: unknown) => void | Promise<void>
/** 정보 로그 한 줄을 받는다. 서버는 이 줄을 opencode 서버 로그에 쓴다. */
export type Log = (message: string) => void

type Hooked = {
  readonly session: Pick<Plugin.Context["session"], "hook">
  readonly tool: Pick<Plugin.Context["tool"], "hook">
}

/**
 * `ctx`와 같은 context를 돌려준다. 다른 점은 `skip`이 참인 세션에서 이 context로 등록한 세션 훅과 도구 훅을 실행하지 않는 것이다.
 * 모든 세션 훅과 도구 훅의 입력에는 `sessionID`가 있다.
 */
export function skipSessionHooks<Context extends Hooked>(ctx: Context, skip: (sessionID: string) => boolean): Context {
  const sessionHook: Hooked["session"]["hook"] = (name, callback, options) =>
    ctx.session.hook(name, (input) => (skip(input.sessionID) ? undefined : callback(input)), options as never)
  const toolHook: Hooked["tool"]["hook"] = (name, callback) =>
    ctx.tool.hook(name, (input) => (skip(input.sessionID) ? undefined : callback(input)))
  return { ...ctx, session: { ...ctx.session, hook: sessionHook }, tool: { ...ctx.tool, hook: toolHook } }
}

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
