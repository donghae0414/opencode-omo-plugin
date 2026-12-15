// senpi omo-senpi `components/memory/launch-facts.ts`(oh-my-openagent ceec5ecc4b)의 launch 범위를 이식했다.
// launch는 trigger 핸들러가 끝난 뒤 비동기로 부모 세션의 사실(모델, context token, cache, fork 대상)을 읽는다. 그때 다른 세션이
// 현재 세션일 수 있다. 프로세스 전체에서 하나인 "현재 세션"을 읽으면 세션 사이 누출이다(omo #10339). 그래서 launch마다 그 run에 묶인
// 범위 안에서 실행한다.
// - trigger launch는 trigger 세션을 범위에 넣고, 그 세션만 읽는다(omo의 trigger 스냅샷).
// - 그 밖의 launch(bind 때와 turn마다의 reconcile, queued follow-up, /reflect)는 run의 conversationIds를 범위에 넣는다. 부르는 세션이
//   그 conversationIds 안에 있을 때만 그 세션을 부모로 쓴다(omo `factsForScope`). 아니면 부모 사실이 없다(quick 경로, `unknown_context`).
// 바꾼 점: opencode 세션 정보는 세션 id로 언제나 API에서 읽을 수 있다. 그래서 omo의 사실 스냅샷 대신 부모 세션 id만 범위에 둔다.
// 부르는 세션은 omo의 공유된 현재 ctx 대신 호출자가 명시적으로 넘긴다.
import { AsyncLocalStorage } from "node:async_hooks"

export interface LaunchScope {
  readonly conversationIds: readonly string[]
  /** launch가 사실을 읽을 부모 세션이다. 없으면 부모 사실이 없다. */
  readonly sessionId?: string
}

const launchScope = new AsyncLocalStorage<LaunchScope>()

export function withLaunchScope<T>(scope: LaunchScope, launch: () => T): T {
  return launchScope.run(
    { conversationIds: [...scope.conversationIds], ...(scope.sessionId === undefined ? {} : { sessionId: scope.sessionId }) },
    launch,
  )
}

export function currentLaunchScope(): LaunchScope | undefined {
  return launchScope.getStore()
}

/** trigger가 아닌 launch의 범위이다. 부르는 세션이 run의 대화에 들어 있을 때만 그 세션을 부모로 쓴다(omo `factsForScope`). */
export function scopeForRun(conversationIds: readonly string[], callerSessionId: string | undefined): LaunchScope {
  return {
    conversationIds,
    ...(callerSessionId !== undefined && conversationIds.includes(callerSessionId) ? { sessionId: callerSessionId } : {}),
  }
}
