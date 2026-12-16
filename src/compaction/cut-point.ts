// senpi `core/compaction/compaction.ts`(c9c559e711)의 `findCutPoint`(`:673-735`)와 `prepareCompaction`(`:1340-1430`)의
// 남길 꼬리 계산, `agent-session.ts:13773-13786`의 "꼬리 0으로 다시 계산"(자동 압축만)을 opencode `compaction` 훅 메시지에 맞게
// 옮겼다. senpi 수동 압축은 요약할 메시지가 없으면 "Nothing to compact"로 실패한다(`agent-session.ts:12112-12125`).
// 수정:
// - senpi는 세션 항목을 걷는다. 여기는 훅이 받은 요청 메시지를 걷는다. 앞 압축의 checkpoint 메시지(첫 메시지)는 경계 앞이다.
// - 자를 수 있는 곳은 `id`가 있는 user·assistant 메시지이다(senpi도 도구 결과에서 자르지 않는다). opencode는 남긴 꼬리를
//   메시지마다 도구 호출과 결과를 함께 텍스트로 넣으므로 도구 쌍이 갈라지지 않는다.
// - senpi는 실패한 assistant 턴을 무게에서 뺀다. 훅 메시지에는 실패 표시가 없으므로 모두 센다.
import { estimateWireTokens, messageText, type HookMessage } from "./messages.ts"

const CHECKPOINT_OPEN = "<conversation-checkpoint>"

export interface CutPoint {
  /** 남기는 첫 메시지의 위치이다. 이 앞(checkpoint 뒤)이 요약할 메시지이다. */
  readonly index: number
  readonly keepID: string
  /** 턴 중간에서 자른다(자른 메시지가 user가 아니고 그 앞에 턴을 시작한 user 메시지가 있다). senpi `compaction.ts:727-733`. */
  readonly splitTurn: boolean
  /** 나뉜 턴을 시작한 user 메시지의 위치이다. 나눠지지 않았으면 `index`와 같다. */
  readonly turnStart: number
}

/** 첫 메시지가 앞 압축의 checkpoint이면 그 메시지이다. */
export function previousCheckpoint(messages: readonly HookMessage[]): HookMessage | undefined {
  const first = messages[0]
  return first?.role === "user" && messageText(first).startsWith(CHECKPOINT_OPEN) ? first : undefined
}

/**
 * senpi 규칙으로 남길 꼬리의 시작을 정한다. 요약할 메시지가 없으면 자동 압축은 꼬리 0으로 한 번 더 계산한다.
 * 그래도 없거나 수동 압축이면 undefined이다.
 */
export function findKeepPoint(messages: readonly HookMessage[], keepRecentTokens: number, splitTurn: boolean): CutPoint | undefined {
  const start = previousCheckpoint(messages) ? 1 : 0
  const first = findCutPoint(messages, start, keepRecentTokens)
  if (first && first.index > start) return first
  if (!splitTurn) return undefined
  const split = findCutPoint(messages, start, 0)
  return split && split.index > start ? split : undefined
}

function findCutPoint(messages: readonly HookMessage[], start: number, keepRecentTokens: number): CutPoint | undefined {
  const cutPoints = messages.flatMap((message, index) =>
    index >= start && (message.role === "user" || message.role === "assistant") && message.id !== undefined ? [index] : [])
  if (cutPoints.length === 0) return undefined
  let cut = cutPoints[0]!
  let accumulated = 0
  for (let index = messages.length - 1; index >= start; index--) {
    const tokens = estimateWireTokens(messages[index]!)
    if (tokens === 0) continue
    accumulated += tokens
    if (accumulated >= keepRecentTokens) {
      cut = cutPoints.find((candidate) => candidate >= index) ?? cutPoints.at(-1)!
      break
    }
  }
  const startsTurn = messages[cut]!.role === "user"
  const turnStart = messages.findLastIndex((message, index) => index >= start && index <= cut && message.role === "user")
  const splitTurn = !startsTurn && turnStart !== -1
  return { index: cut, keepID: messages[cut]!.id!, splitTurn, turnStart: splitTurn ? turnStart : cut }
}
