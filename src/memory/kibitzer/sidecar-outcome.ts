// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-outcome.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점:
// - `RunnerOutcome`은 senpi-task 대신 `./child-port`에서 가져온다.
// - senpi nudge 도구는 `max_items`에 닿으면 결과에 `terminate: true`를 붙이고, 에이전트 루프가 그 turn을 정상으로 끝낸다. opencode
//   도구 결과에는 그런 표시가 없다. 그래서 sidecar가 turn을 중단한다(precedent: `../extractor.ts`의 cap 중단). 그 중단은 실패도
//   취소도 아닌 고유한 정상 끝 이유 `max_items_reached`이다(오너 결정 Q5). 받아들인 nudge는 유지하고, 실패 연속에 세지 않는다.
//   `tool_budget_exceeded`와는 다른 끝 이유이다.
//
// How one resident wake ended. A wake is one child turn: the seed or followUp that started it plus
// every steer the turn absorbed. The sidecar aborts a turn itself for three reasons (the tool
// budget, the wake deadline, session shutdown), and none of them is a child failure: only a turn
// the engine settled as an error, or a child that could not be started, counts toward the
// diagnostic streak that eventually raises the `omo-kibitzer:gate` notice - with one exception: a
// start refused because the pinned recall category cannot serve a model (`category_unavailable`,
// or a resolution that only exists beyond the category, which the advisor refuses) is a permanent
// CONFIGURATION state, not a transient failure. It is reported non-diagnostically and answered with
// one actionable `omo-kibitzer:unavailable` notice per session instead of the streak.

import type { RecallNudge } from "../core/recall/gate"
import type { RunnerOutcome } from "./child-port"

import { classifyJudgeTurn, normalizeGateReason } from "./judge-outcome"

/** The sidecar's own reasons for aborting a running turn. */
export type KibitzerWakeAbort = "tool_budget" | "max_items" | "deadline" | "shutdown"

export type KibitzerWakeFailureCause = "child_failed" | "child_failed_upstream" | "start_failed"

/** Why the pinned recall category cannot serve a model, and which providers a connection would fix. */
export interface KibitzerWakeConfiguration {
  readonly category: string
  readonly cause: "category_unavailable" | "beyond_category"
  readonly missingProviders?: readonly string[]
}

export type KibitzerWakeEnd =
  /** The engine settled the turn on its own; `nudges` on the outcome says whether it spoke. */
  | { readonly status: "completed" }
  /** The sidecar aborted at the per-wake tool budget. Accepted nudges are kept. */
  | { readonly status: "tool_budget_exceeded" }
  /** 받아들인 nudge가 `max_items`에 닿아 sidecar가 turn을 중단했다. 정상 끝이다. 받아들인 nudge는 유지한다. */
  | { readonly status: "max_items_reached" }
  /** The sidecar aborted at the wake deadline. Accepted nudges are kept. */
  | { readonly status: "deadline" }
  /** The child turn failed or the child could not be started; the sidecar backs off. */
  | {
      readonly status: "failed"
      readonly cause: KibitzerWakeFailureCause
      readonly reason?: string
      /** Present when the start refusal is a configuration state, never a transient failure. */
      readonly configuration?: KibitzerWakeConfiguration
    }
  /** The main session shut down under the turn. Nothing is delivered. */
  | { readonly status: "cancelled"; readonly cause: "shutdown" }

export type KibitzerWakeStatus = KibitzerWakeEnd["status"]

/** Provider usage the wake's assistant messages reported, summed over the turn. */
export interface KibitzerWakeUsage {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** What `observe.ts` writes as one line of the sidecar's `wakes.ndjson`; every field is a closed value. */
export interface KibitzerWakeOutcome {
  readonly sessionId: string
  /** 1-based turn number across the whole sidecar lifetime, regardless of child generation. */
  readonly wake: number
  /** Which child answered: 1 for the first, +1 per backoff or reseed recreation. */
  readonly generation: number
  readonly status: KibitzerWakeStatus
  readonly cause?: KibitzerWakeFailureCause | "shutdown"
  readonly reason?: string
  /** The configuration state a start refusal resolved to; such failures are never diagnostic. */
  readonly configuration?: KibitzerWakeConfiguration
  readonly model?: string
  /** Nudges the parent re-validated and handed to delivery. */
  readonly nudges: readonly RecallNudge[]
  /** Candidate paths this wake put in front of the child (seed/followUp plus every steer). */
  readonly candidateCount: number
  /** Steer envelopes the turn absorbed after it started. */
  readonly steered: number
  /** Child tool calls counted through the session subscription. */
  readonly toolCalls: number
  readonly durationMs: number
  /** Time the wake waited for its machine-wide lease before the turn could start. */
  readonly slotWaitMs: number
  /** Parent cursor span of the events the wake carried. */
  readonly cursors?: { readonly first: number; readonly last: number }
  /** Context estimate of the child after this wake (provider usage, or char/4 when usage is absent). */
  readonly contextTokens?: number
  /** Tokens the wake's assistant messages reported; absent when the provider reported none. */
  readonly usage?: KibitzerWakeUsage
  /** True only for a `failed` wake that is not a configuration state: budget, deadline, shutdown and category refusals never feed the failure streak. */
  readonly diagnostic: boolean
}

/**
 * Reads how a turn ended. A sidecar-initiated abort wins over whatever the engine reports for the
 * aborted turn (it settles as `cancelled`); otherwise the settled outcome is classified the way
 * the one-shot judge classified it, with the "empty response twice" rule keeping a silent child
 * out of the failure streak.
 */
export function classifyWakeEnd(
  outcome: RunnerOutcome,
  abort: KibitzerWakeAbort | undefined,
  accepted: readonly RecallNudge[],
): KibitzerWakeEnd {
  switch (abort) {
    case "tool_budget":
      return { status: "tool_budget_exceeded" }
    case "max_items":
      return { status: "max_items_reached" }
    case "deadline":
      return { status: "deadline" }
    case "shutdown":
      return { status: "cancelled", cause: "shutdown" }
    case undefined:
      break
    default:
      abort satisfies never
  }
  const classification = classifyJudgeTurn(outcome, accepted)
  switch (classification.status) {
    case "completed":
    case "empty":
      return { status: "completed" }
    case "failed":
      return {
        status: "failed",
        cause: classification.cause,
        ...(classification.reason === undefined ? {} : { reason: classification.reason }),
      }
    case "dropped":
      // The engine cancelled a turn the sidecar did not abort: the child is gone from under us.
      return { status: "failed", cause: "child_failed", reason: "child turn was cancelled outside the sidecar" }
    default:
      return classification satisfies never
  }
}

/** A child that never started: the same shape as a failed turn so the streak and backoff treat both alike - unless the refusal is a configuration state, which never feeds the streak. */
export function startFailureEnd(
  error: unknown,
  configuration?: KibitzerWakeConfiguration,
): Extract<KibitzerWakeEnd, { readonly status: "failed" }> {
  const reason = normalizeGateReason(error instanceof Error ? error.message : String(error))
  return {
    status: "failed",
    cause: "start_failed",
    ...(reason === undefined ? {} : { reason }),
    ...(configuration === undefined ? {} : { configuration }),
  }
}

export function isDiagnosticWakeEnd(end: KibitzerWakeEnd): boolean {
  return end.status === "failed" && end.configuration === undefined
}
