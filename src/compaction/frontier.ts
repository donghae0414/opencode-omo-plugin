// senpi builtin/compaction/context-reduction-frontier.ts와 context-reduction-state.ts(c9c559e711)에서 옮겼다. 줄이는 앞부분을
// 고정하고 그 지문(sha256)으로 다음 요청에서 같은 결과를 만드는 규칙, 경계를 옮기는 조건과 값은 원본과 같다.
// 수정: senpi는 줄인 앞부분 끝의 assistant 메시지에 Anthropic cache breakpoint 표시(`promptCacheBreakpoint`)를 단다. opencode 훅
// 메시지에는 그 표시가 없고 opencode가 cache 지점을 정한다. 그래서 표시만 옮기지 않았다(`checkpointCut`은 상태 모양을 위해 둔다).
import { createHash } from "node:crypto"
import { estimateTotalTokens, type HookMessage } from "./messages.ts"
import { reducePrefix, shouldApplyContextReduction } from "./reduction.ts"

export interface ContextReductionState {
  engaged: boolean
  cutIndex: number
  prefixHash: string
  checkpointCut?: number
  anchorCount?: number
  anchorCut?: number
  anchorHash?: string
  anchorTokens?: number
  compactionRequired?: boolean
}

export interface ContextReductionRequest {
  readonly count: number
  readonly cut: number
  readonly hash: string
}

export function createContextReductionState(): ContextReductionState {
  return { engaged: false, cutIndex: 0, prefixHash: "" }
}

/** 저장하는 모양이다. `compactionRequired`는 요청 하나의 값이므로 저장하지 않는다. */
export function snapshotReductionState(state: ContextReductionState): ContextReductionState {
  const saved = { ...state }
  delete saved.compactionRequired
  return saved
}

export function clearReductionAnchor(state: ContextReductionState): void {
  delete state.anchorCount
  delete state.anchorCut
  delete state.anchorHash
  delete state.anchorTokens
}

/** 응답의 실제 사용량을 그 요청의 앞부분에 묶는다. 다음 요청의 추정이 이 값 아래로 내려가지 않게 한다. */
export function recordReductionUsage(state: ContextReductionState, request: ContextReductionRequest, tokens: number): void {
  if (!state.engaged || !Number.isFinite(tokens) || tokens <= 0 || state.compactionRequired ||
    request.cut !== state.cutIndex || request.hash !== state.prefixHash) return
  state.anchorCount = request.count
  state.anchorCut = request.cut
  state.anchorHash = request.hash
  state.anchorTokens = tokens
}

/** 저장된 값을 검사해 읽는다. 모양이 맞지 않으면 undefined이다(senpi `readContextReductionState`). */
export function readContextReductionState(data: unknown): ContextReductionState | undefined {
  if (typeof data !== "object" || data === null) return undefined
  const value = data as Record<string, unknown>
  if (typeof value.engaged !== "boolean" || !isIndex(value.cutIndex) || typeof value.prefixHash !== "string") return undefined
  const state: ContextReductionState = { engaged: value.engaged, cutIndex: value.cutIndex, prefixHash: value.prefixHash }
  if ("checkpointCut" in value) {
    if (!isIndex(value.checkpointCut) || value.checkpointCut >= value.cutIndex) return undefined
    state.checkpointCut = value.checkpointCut
  }
  if ("anchorCount" in value || "anchorCut" in value || "anchorHash" in value || "anchorTokens" in value) {
    if (!isIndex(value.anchorCount) || !isIndex(value.anchorCut) || value.anchorCut > value.anchorCount ||
      typeof value.anchorHash !== "string" || typeof value.anchorTokens !== "number" || !Number.isFinite(value.anchorTokens) || value.anchorTokens < 0) return undefined
    state.anchorCount = value.anchorCount
    state.anchorCut = value.anchorCut
    state.anchorHash = value.anchorHash
    state.anchorTokens = value.anchorTokens
  }
  return state
}

/** 고정된 앞부분만 줄인다. 상한 압박으로 경계를 옮길 때는 히스테리시스 띠 전체를 사야 한다. */
export function reduceContextWithFrontier(
  messages: HookMessage[],
  state: ContextReductionState,
  input: {
    readonly unreducedMessages: HookMessage[]
    readonly contextWindow: number
    readonly ceilingTokens: number
    readonly overheadTokens: number
    readonly force: boolean
  },
): HookMessage[] {
  const fingerprint = (cut: number) => createHash("sha256").update(JSON.stringify(input.unreducedMessages.slice(0, cut))).digest("hex")
  if (state.cutIndex > messages.length || (state.cutIndex > 0 && fingerprint(state.cutIndex) !== state.prefixHash)) {
    Object.assign(state, createContextReductionState())
    clearReductionAnchor(state)
    delete state.checkpointCut
    delete state.compactionRequired
  }
  const reduceAt = (cut: number) => [...reducePrefix(messages.slice(0, cut)), ...messages.slice(cut)]
  const reduced = state.engaged ? reduceAt(state.cutIndex) : messages
  const projected = projectedReductionTokens(reduced, state, input.unreducedMessages, input.overheadTokens)
  const ceilingPressure = projected >= Math.max(0, input.ceilingTokens * 0.95)
  const wasEngaged = state.engaged
  if (!state.engaged && !input.force && !ceilingPressure &&
    !shouldApplyContextReduction(estimateTotalTokens(input.unreducedMessages) + input.overheadTokens, input.contextWindow)) return messages
  state.engaged = true
  if (state.compactionRequired) return reduced
  const tailTokens = estimateTotalTokens(input.unreducedMessages.slice(state.cutIndex))
  if (wasEngaged && !ceilingPressure && tailTokens <= input.contextWindow * 0.1) return reduced

  let cut = Math.max(0, messages.length - 5)
  let recentTokens = 0
  for (let index = messages.length - 1; index >= 0 && recentTokens < 3_000; index--) {
    recentTokens += estimateTotalTokens([input.unreducedMessages[index]!])
    cut = Math.min(cut, index)
  }
  if (cut <= state.cutIndex) {
    if (!wasEngaged) state.engaged = false
    else if (ceilingPressure) state.compactionRequired = true
    return reduced
  }
  if (ceilingPressure && estimateTotalTokens(input.unreducedMessages.slice(state.cutIndex, cut)) < input.contextWindow * 0.1) {
    if (!wasEngaged) state.engaged = false
    else state.compactionRequired = true
    return reduced
  }
  const candidate = reduceAt(cut)
  const savings = estimateTotalTokens(reduced) - estimateTotalTokens(candidate)
  const candidateProjected = Math.max(estimateTotalTokens(candidate) + input.overheadTokens, projected - savings)
  if (savings < input.contextWindow * 0.02 || (ceilingPressure && candidateProjected > input.ceilingTokens * 0.85)) {
    if (ceilingPressure) state.compactionRequired = true
    return reduced
  }
  if (state.cutIndex > 0) state.checkpointCut = state.cutIndex
  else delete state.checkpointCut
  state.cutIndex = cut
  state.prefixHash = fingerprint(cut)
  clearReductionAnchor(state)
  return candidate
}

function projectedReductionTokens(messages: HookMessage[], state: ContextReductionState, unreduced: HookMessage[], overheadTokens: number): number {
  const estimate = estimateTotalTokens(messages) + overheadTokens
  if (state.anchorCount === undefined || state.anchorTokens === undefined || state.anchorCount > unreduced.length ||
    state.anchorCut !== state.cutIndex || state.anchorHash !== state.prefixHash) return estimate
  return Math.max(estimate, state.anchorTokens + estimateTotalTokens(unreduced.slice(state.anchorCount)))
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}
