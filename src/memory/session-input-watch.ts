// omo `dream-trigger.ts`의 `hasPendingMessages`와 `agent_start`·`session_abort` 초기화에 대응하는 opencode 이벤트 감시이다.
// 연결 코드는 이 패키지의 MIT 코드이다.
// - opencode 플러그인 API에는 세션 inbox를 읽는 메서드가 없다(`session.inbox.list`는 HTTP API에만 있음). 그래서 inbox 이벤트로 대기
//   입력을 센다. `session.inbox.enqueued`에서 더하고 `delivered`·`cancelled`에서 뺀다(opencode `core/src/session/inbox.ts:193-205`).
// - 이 방법이 충분한 이유: idle 타이머는 이 프로세스에서 본 `experimental.idle` 뒤에만 건다. opencode는 inbox가 비었을 때만 그 훅을
//   부른다(`core/src/session/runner/llm.ts:201-212`). 그래서 그 뒤에 들어온 입력(예: `resume: false` 알림, `execution/restart.ts:1127`)은
//   모두 이 구독이 본다.
// - 구독이 끝나거나 실패하면 대기 입력을 알 수 없다. 그때부터 모든 세션에 대기 입력이 있는 것으로 본다(fail closed).
// - 실행 시작(`session.execution.started`, senpi `agent_start`)과 중단(`session.execution.interrupted`, senpi `session_abort`)도 이
//   구독으로 알린다. synthetic 입력이 깨운 실행은 `prompt` 훅을 지나지 않는다(`core/src/session/synthetic.ts:45`).
// - 상태 저장(AGENTS.md 규칙 3): 대기 입력 id는 메모리에 둔다. 세션을 지울 때 같이 지운다.
import type { Plugin } from "@opencode/plugin"

export const SESSION_INPUT_EVENT_TYPES = [
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.execution.started",
  "session.execution.interrupted",
] as const

export interface SessionInputWatch {
  /** 세션에 아직 전달하지 않은 입력이 있거나, 구독이 살아 있지 않아서 알 수 없으면 true이다. */
  hasPendingInput(sessionID: string): boolean
  forget(sessionID: string): void
}

/**
 * omo `isIdleNow`(`isIdle` && !`hasPendingMessages`)이다. 세션은 실행을 시작할 때 `time.busy`를 기록하고 끝날 때 `time.idle`을 기록한다
 * (opencode `core/src/session/projector.ts:1121-1129`, `:865-883`). 실행 중은 busy가 idle보다 늦은 때이다
 * (`core/src/session/compaction-subagents.ts:99-102`). 대기 입력이 있거나 알 수 없으면 idle이 아니다. 세션을 읽지 못하면 오류를
 * 던지고, dream 쪽이 idle이 아닌 것으로 본다.
 */
export function idleProbe(
  session: Pick<Plugin.Context["session"], "get">,
  inputs: Pick<SessionInputWatch, "hasPendingInput">,
): (sessionID: string) => Promise<boolean> {
  return async (sessionID) => {
    if (inputs.hasPendingInput(sessionID)) return false
    const time: { readonly busy?: number; readonly idle?: number } = (await session.get({ sessionID })).time
    return !(time.busy !== undefined && (time.idle === undefined || time.busy > time.idle))
  }
}

export function createSessionInputWatch(
  event: Pick<Plugin.Context["event"], "subscribe">,
  handlers: {
    /** 실행이 시작되거나 중단되었다. */
    readonly runChanged: (sessionID: string) => void
    readonly warn: (error: unknown) => void
  },
): SessionInputWatch {
  const pending = new Map<string, Set<string>>()
  let live = true
  const events = event.subscribe({ types: [...SESSION_INPUT_EVENT_TYPES] })
  void (async () => {
    try {
      for await (const item of events) {
        const sessionID = item.data.sessionID
        switch (item.type) {
          case "session.inbox.enqueued": {
            const ids = pending.get(sessionID) ?? new Set<string>()
            ids.add(item.data.inboxID)
            pending.set(sessionID, ids)
            break
          }
          case "session.inbox.delivered":
          case "session.inbox.cancelled": {
            const ids = pending.get(sessionID)
            ids?.delete(item.data.inboxID)
            if (ids?.size === 0) pending.delete(sessionID)
            break
          }
          case "session.execution.started":
          case "session.execution.interrupted":
            handlers.runChanged(sessionID)
            break
        }
      }
      handlers.warn(new Error("omo-senpi memory session input watch ended; idle dreams stay off"))
    } catch (error) {
      handlers.warn(error)
    } finally {
      live = false
    }
  })()
  return {
    hasPendingInput: (sessionID) => !live || (pending.get(sessionID)?.size ?? 0) > 0,
    forget: (sessionID) => void pending.delete(sessionID),
  }
}
