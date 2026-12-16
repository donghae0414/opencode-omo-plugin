// senpi builtin/compaction/circuit-breaker.ts(c9c559e711)에서 옮겼다. 값(실패 3번, 60초)과 규칙은 원본과 같다.
// 수정: senpi는 압축 확장 상태 전체를 넘긴다. 이 플러그인은 차단에 쓰는 두 필드만 세션별 메모리에 둔다. 차단 알림 콜백은
// 원본의 로그 용도뿐이어서 뺐다. 원본 `shouldBypass`(수동 압축은 통과)는 호출하는 곳에서 수동 여부를 바로 본다.

export const FAILURE_TRIP_THRESHOLD = 3
export const COOLDOWN_MS = 60_000

export interface BreakerState {
  readonly consecutiveFailures: number
  readonly trippedAt: number | null
}

export const CLOSED: BreakerState = { consecutiveFailures: 0, trippedAt: null }

export function recordSuccess(): BreakerState {
  return CLOSED
}

export function recordFailure(state: BreakerState, now: number): BreakerState {
  const working = state.trippedAt !== null && now >= state.trippedAt + COOLDOWN_MS ? CLOSED : state
  const consecutiveFailures = working.consecutiveFailures + 1
  return {
    consecutiveFailures,
    trippedAt: consecutiveFailures >= FAILURE_TRIP_THRESHOLD && working.trippedAt === null ? now : working.trippedAt,
  }
}

export function isTripped(state: BreakerState, now: number): boolean {
  return state.trippedAt !== null && now < state.trippedAt + COOLDOWN_MS
}
