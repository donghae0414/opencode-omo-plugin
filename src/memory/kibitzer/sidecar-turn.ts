// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-turn.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: `tool_execution_end`에 `terminate`가 있으면 턴을 `max_items`로 중단한다. 이 중단은 도구 예산과 따로이다.
// 바꾼 점: `observe`는 `unknown` 이벤트를 받고, 레코드가 아닌 이벤트는 무시한다.
//
// wake 하나를 추적 턴으로 다룬다. 그 레코드, sidecar의 계측 도구로 읽는 자식 자신의 이벤트 스트림(예산에
// 대한 도구 호출, 대화 기록에 닿은 steer, 컨텍스트 추정을 위한 프로바이더 사용량), 마감 타이머, sidecar
// 자신의 중단, 결과 보고를 포함한다. 턴의 시작과 정리는 `sidecar-wake`의 일이다. 이 모듈은 `state`를
// 바꾸지 않는다.

import type { RecallCandidate } from "../core/recall/select"
import type { RecallNudge } from "../core/recall/gate"
import type { ChildHandle } from "./child-port"

import { KIBITZER_WAKE_MAX_TOTAL_MS } from "./sidecar-contract"
import { describe, isRecord, numberOf, textOf, type Child, type SidecarCore, type Turn } from "./sidecar-core"
import {
  isDiagnosticWakeEnd,
  type KibitzerWakeAbort,
  type KibitzerWakeEnd,
  type KibitzerWakeOutcome,
} from "./sidecar-outcome"
import { createWakeToolBudget } from "./tools"

import { validateNudges } from "../core/recall/gate"

export interface TurnLifecycle {
  /** 새 accepted/budget 슬롯을 가진 다음 wake 번호이다. 아직 활성 턴이 아니다. */
  newTurn(generation: number, maxItems: number, candidateCount: number): Turn
  /** 후보를 주어진 wake에서 이 sidecar 수명에 제시한 것으로 표시한다. */
  offerPaths(candidates: readonly RecallCandidate[], wake: number): void
  /** 자식의 구독이다: 예산, 소비, 사용량. */
  observe(event: unknown): void
  /** 가장 새 assistant 메시지의 `usage.input + usage.cacheRead`이다. 없으면 char/4로 추정한다. */
  contextEstimate(current: Child): number
  /**
   * wake 마감 시간을 `min(now + wakeDeadlineMs, turn.totalDeadlineAt)`에 무장한다. 이것은 모든 steer가
   * 다시 무장하는 조용한 기간이고, admission에서 정한 wake 자신의 상한으로 제한된다. `onExpire`는
   * 마감 시간이 지났을 때 하는 일을 바꾼다. `seed`와 `followUp`은 자신이 제한하는 자식 I/O
   * 주위에 이것을 무장한다. 그 시점에는 중단할 실행 중인 턴이 아직 없다.
   */
  armDeadline(turn: Turn, onExpire?: () => void): void
  clearDeadline(turn: Turn): void
  /** sidecar 자신의 중단이다. 원인을 먼저 기록한다. 그래서 정리는 엔진의 `cancelled`가 아니라 원인을 읽는다. */
  abortTurn(turn: Turn, cause: KibitzerWakeAbort): Promise<void>
  abortHandle(handle: ChildHandle, cause: string): Promise<void>
  /** 클로저의 호출 시점 검사 위에 더한 이중 방어이다: 수명 동안 허용된 집합에서 원장을 뺀다. */
  validated(turn: Turn, current: Child): RecallNudge[]
  /** 정리된 wake의 닫힌 `KibitzerWakeOutcome`이다. `onWake`에 넘긴다. */
  report(
    turn: Turn,
    end: KibitzerWakeEnd,
    nudges: readonly RecallNudge[],
    current: Child | undefined,
    model?: string,
  ): void
}

export function createTurnLifecycle(core: SidecarCore): TurnLifecycle {
  function newTurn(generation: number, maxItems: number, candidateCount: number): Turn {
    core.wakeSeq += 1
    core.accepted = []
    core.budget = createWakeToolBudget(core.toolBudget)
    const startedAt = core.now()
    return {
      wake: core.wakeSeq,
      generation,
      maxItems,
      startedAt,
      totalDeadlineAt: startedAt + KIBITZER_WAKE_MAX_TOTAL_MS,
      accepted: core.accepted,
      budget: core.budget,
      envelopes: [],
      lease: undefined,
      slotWaitMs: 0,
      candidateCount,
      toolStarts: 0,
      toolEnds: 0,
      abort: undefined,
      deadline: undefined,
      model: undefined,
      usage: undefined,
      settled: Promise.resolve(),
    }
  }

  function offerPaths(candidates: readonly RecallCandidate[], wake: number): void {
    for (const candidate of candidates) {
      core.offered.add(candidate.path)
      core.offeredAtWake.set(candidate.path, wake)
    }
  }

  // ---- 자식의 이벤트 스트림: 예산, 소비, 사용량 ------------------------------------
  function observe(event: unknown): void {
    const turn = core.activeTurn
    if (turn === undefined || !isRecord(event)) return
    switch (event.type) {
      case "tool_execution_start":
        turn.toolStarts += 1
        // 병렬 묶음은 여덟 번째 호출이 끝나기 전에 예산을 넘는 호출을 시작할 수 있다.
        if (turn.toolStarts > core.toolBudget) void abortTurn(turn, "tool_budget")
        return
      case "tool_execution_end":
        turn.toolEnds += 1
        if (event.terminate === true) void abortTurn(turn, "max_items")
        else if (turn.toolEnds >= core.toolBudget) void abortTurn(turn, "tool_budget")
        return
      case "message_end":
        observeMessage(turn, event.message)
        return
      default:
        return
    }
  }

  function observeMessage(turn: Turn, message: unknown): void {
    if (!isRecord(message)) return
    if (message.role === "user") {
      const text = textOf(message.content)
      const envelope = turn.envelopes.find((candidate) => !candidate.consumed && candidate.text === text)
      if (envelope !== undefined) envelope.consumed = true
      return
    }
    if (message.role !== "assistant") return
    if (typeof message.provider === "string" && typeof message.model === "string")
      turn.model = `${message.provider}/${message.model}`
    if (!isRecord(message.usage)) return
    const input = numberOf(message.usage.input)
    const output = numberOf(message.usage.output)
    const cacheRead = numberOf(message.usage.cacheRead)
    const cacheWrite = numberOf(message.usage.cacheWrite)
    if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return
    const previous = turn.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    turn.usage = {
      input: previous.input + (input ?? 0),
      output: previous.output + (output ?? 0),
      cacheRead: previous.cacheRead + (cacheRead ?? 0),
      cacheWrite: previous.cacheWrite + (cacheWrite ?? 0),
    }
    if (core.child === undefined || (input === undefined && cacheRead === undefined)) return
    core.child.usageTokens = (input ?? 0) + (cacheRead ?? 0)
  }

  function contextEstimate(current: Child): number {
    return current.usageTokens ?? Math.ceil(current.charsSent / 4)
  }

  // ---- 타이머와 sidecar 자신의 중단 --------------------------------------------------------
  function armDeadline(turn: Turn, onExpire?: () => void): void {
    clearDeadline(turn)
    const quietMs = Math.min(core.wakeDeadlineMs, Math.max(0, turn.totalDeadlineAt - core.now()))
    turn.deadline = core.timers.set(
      onExpire ??
        (() => {
          void abortTurn(turn, "deadline")
        }),
      quietMs,
    )
  }

  function clearDeadline(turn: Turn): void {
    if (turn.deadline === undefined) return
    core.timers.clear(turn.deadline)
    turn.deadline = undefined
  }

  function abortTurn(turn: Turn, cause: KibitzerWakeAbort): Promise<void> {
    return core.serialized(async () => {
      if (core.activeTurn !== turn || turn.abort !== undefined || core.child === undefined) return
      turn.abort = cause
      clearDeadline(turn)
      await abortHandle(core.child.handle, cause)
    })
  }

  async function abortHandle(handle: ChildHandle, cause: string): Promise<void> {
    try {
      await handle.abort()
    } catch (error) {
      core.warn("omo-senpi kibitzer sidecar abort failed", { cause, error: describe(error) })
    }
  }

  // ---- 결과 ---------------------------------------------------------------------------------
  function validated(turn: Turn, current: Child): RecallNudge[] {
    const allowed = new Set<string>([...core.offered, ...current.tools.searchedPaths])
    return validateNudges(turn.accepted, { candidates: allowed, surfaced: core.surfaced, maxItems: turn.maxItems })
  }

  function report(
    turn: Turn,
    end: KibitzerWakeEnd,
    nudges: readonly RecallNudge[],
    current: Child | undefined,
    model?: string,
  ): void {
    const cursors = turn.envelopes.reduce<{ first: number; last: number } | undefined>((span, envelope) => {
      const range = envelope.payload.cursors
      if (range === undefined) return span
      return span === undefined
        ? { ...range }
        : { first: Math.min(span.first, range.first), last: Math.max(span.last, range.last) }
    }, undefined)
    const provenance = model ?? turn.model
    const outcome: KibitzerWakeOutcome = {
      sessionId: core.sessionId,
      wake: turn.wake,
      generation: turn.generation,
      status: end.status,
      ...("cause" in end ? { cause: end.cause } : {}),
      ...("reason" in end && end.reason !== undefined ? { reason: end.reason } : {}),
      ...("configuration" in end && end.configuration !== undefined ? { configuration: end.configuration } : {}),
      ...(provenance === undefined ? {} : { model: provenance }),
      nudges,
      candidateCount: turn.candidateCount,
      steered: turn.envelopes.filter((envelope) => envelope.steered).length,
      toolCalls: turn.toolStarts,
      durationMs: Math.max(0, core.now() - turn.startedAt),
      slotWaitMs: turn.slotWaitMs,
      ...(cursors === undefined ? {} : { cursors }),
      ...(current === undefined ? {} : { contextTokens: contextEstimate(current) }),
      ...(turn.usage === undefined ? {} : { usage: turn.usage }),
      diagnostic: isDiagnosticWakeEnd(end),
    }
    try {
      core.options.onWake?.(outcome)
    } catch (error) {
      core.warn("omo-senpi kibitzer sidecar wake report failed", { wake: turn.wake, error: describe(error) })
    }
  }

  return {
    newTurn,
    offerPaths,
    observe,
    contextEstimate,
    armDeadline,
    clearDeadline,
    abortTurn,
    abortHandle,
    validated,
    report,
  }
}
