// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-wake.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: `max_items_reached`는 정상 종료이다.
// 바꾼 점: seed와 followUp의 envelope는 소비되지 않은 상태로 시작한다. 실패하면 소비되지 않은 envelope만 다음으로 넘긴다.
// 바꾼 점: 종료 뒤에 만들어진 자식은 턴 없이 지운다. 자식 생성 중에는 `core.starting`을 정한다.
//
// wake 하나의 전이이다. 모든 전이는 세션별 뮤텍스 아래에서 실행된다. `seed`는 넘겨 받은 이벤트와 버퍼의
// 이벤트로 새 자식을 시작한다. `followUp`은 idle 자식을 깨운다. `steer`는 실행 중인 턴에 합류한다.
// `settle`은 턴을 닫는다. nudge를 다시 검증하고 전달하며, 읽지 않은 envelope를 다음으로 넘기고, sidecar의
// 다음 상태(idle, reseeding, backoff, 또는 종료 뒤 disposed)를 고른다.

import type { RecallCandidate } from "../core/recall/select"
import type { RecallNudge } from "../core/recall/gate"
import type { ChildHandle, RunnerOutcome } from "./child-port"

import type { SidecarAdmission } from "./sidecar-admission"
import type { KibitzerOfferResult } from "./sidecar-contract"
import { describe, type Child, type Envelope, type Payload, type SidecarCore, type Turn } from "./sidecar-core"
import { envelopeInput, merge, payloadOf } from "./sidecar-envelope"
import { kibitzerConfigurationFailure } from "./sidecar-model"
import { classifyWakeEnd, startFailureEnd } from "./sidecar-outcome"
import { renderKibitzerReseedPrompt, renderKibitzerSeedPrompt, renderKibitzerWakePrompt } from "./sidecar-prompt"
import type { SidecarRecovery } from "./sidecar-recovery"
import type { TurnLifecycle } from "./sidecar-turn"

export interface WakeTransitions {
  /** 새 자식이다. 넘겨 받은 이벤트, 버퍼의 이벤트, 새 후보가 자식의 첫 메시지가 된다. */
  seed(fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult>
  /** idle 자식을 깨운다. 넘겨 받은 페이로드(늦은 steer)와 버퍼의 묶음을 followUp 하나로 보낸다. */
  followUp(current: Child, fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult>
  /** 실행 중인 턴에 steer를 보낸다. 묶음이 턴에 합류하고, 새 작업을 위해 마감 시간을 다시 무장한다. */
  steer(current: Child, turn: Turn, fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult>
  /** 턴이 끝났다. lease를 돌려주고, nudge를 검증하고 전달하고, 읽지 않은 envelope를 넘기고, 다음 상태를 고른다. */
  settle(turn: Turn, outcome: RunnerOutcome): Promise<void>
}

export function createWakeTransitions(
  core: SidecarCore,
  turns: TurnLifecycle,
  admission: SidecarAdmission,
  recovery: SidecarRecovery,
): WakeTransitions {
  /**
   * 자식이 아직 시작하거나 깨어나는 중에 마감 시간이 지났다. 세션별 뮤텍스를 잡은 전이가 바로 이 마감이
   * 제한하는 I/O이다. 그래서 중단은 그 뒤에 줄을 설 수 없다. 턴을 여기서 바로 정리한다(lease를 돌려주고
   * wake를 `deadline`으로 보고한다). 전이는 나중에 도착하는 핸들을 지운다.
   */
  async function abandonPendingStart(turn: Turn): Promise<void> {
    if (turn.abort !== undefined) return
    turn.abort = "deadline"
    turns.clearDeadline(turn)
    await admission.releaseLease(turn)
    turns.report(turn, { status: "deadline" }, [], undefined)
  }

  /** 포기된 마감 시간 뒤에 자식 I/O가 끝났을 때 전이가 돌려주는 값이다. */
  function abandoned(payload: Payload): KibitzerOfferResult {
    // 어떤 자식도 envelope를 읽지 않았다. 시작 실패와 같이 그 이벤트와 후보는 재시도에 실린다.
    core.carry = [payload]
    recovery.enterBackoff()
    return { action: "buffered", reason: "backoff" }
  }

  function disposeHandle(handle: ChildHandle, generation: number): void {
    try {
      handle.dispose()
    } catch (error) {
      core.warn("omo-senpi kibitzer sidecar dispose failed", { generation, error: describe(error) })
    }
  }

  function beginTurn(current: Child, turn: Turn, envelope: Envelope): void {
    turn.envelopes.push(envelope)
    current.charsSent += envelope.text.length
    core.activeTurn = turn
    core.state = "turn_running"
    turns.armDeadline(turn)
    turn.settled = current.handle
      .waitForIdle()
      .then(
        (outcome) => core.serialized(() => settle(turn, outcome)),
        (error: unknown) =>
          core.serialized(() =>
            settle(turn, {
              status: "error",
              failure: { kind: "child-turn-failed", message: describe(error), cause: error },
            }),
          ),
      )
      .catch((error: unknown) =>
        core.warn("omo-senpi kibitzer sidecar settlement failed", { wake: turn.wake, error: describe(error) }),
      )
  }

  async function seed(fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult> {
    const admitted = await admission.admit()
    if (admitted.status !== "acquired") return admission.refused(admitted, core.generations + 1, maxItems, fresh.length)
    // followUp과 같이 페이로드를 여기서 자른다. 자식이 시작하는 동안 잡힌 훅은 다음 묶음을 연다. 자식이 생긴
    // 뒤에 읽히지 않은 채로 비워지지 않는다.
    const payload = merge([...core.carry, payloadOf(core.stream.drain(), fresh)])
    core.carry = []
    const wakeText =
      core.pendingReseed === undefined
        ? renderKibitzerSeedPrompt(envelopeInput(core, payload, maxItems, true))
        : renderKibitzerWakePrompt(envelopeInput(core, payload, maxItems, false))
    const prompt =
      core.pendingReseed === undefined
        ? wakeText
        : `${renderKibitzerReseedPrompt({ ...core.pendingReseed, maxItems, toolBudget: core.toolBudget })}${wakeText}`
    const generation = core.generations + 1
    const turn = turns.newTurn(generation, maxItems, payload.candidates.length)
    turn.lease = admitted.lease
    turn.slotWaitMs = admitted.waitedMs
    const tools = core.options.createTools({
      nudge: { offered: core.offered, surfaced: core.surfaced, maxItems, accepted: () => core.accepted },
      budget: () => core.budget,
    })
    // 자신이 제한하는 I/O 전에 무장한다. 돌아오지 않는 `startChild`는 머신 전체 wake lease와 이 세션의
    // 뮤텍스를 잡는다. 그러면 그 뒤의 어떤 것도 그것을 끊을 수 없다.
    turns.armDeadline(turn, () => {
      void abandonPendingStart(turn)
    })
    let handle: ChildHandle
    core.starting = turn
    try {
      handle = await core.options.startChild({
        sessionId: core.sessionId,
        generation,
        prompt,
        tools: tools.tools,
        maxItems,
      })
    } catch (error) {
      if (turn.abort === "shutdown") return { action: "buffered", reason: "disposed" }
      if (turn.abort === "deadline") return abandoned(payload)
      // 어떤 자식도 envelope를 읽지 않았고 아무것도 제시하지 않았다. 그 이벤트와 후보는 재시도에 실린다.
      // 설정 거부(고정된 카테고리의 체인이 죽었다)는 진단이 아닌 것으로 보고한다. backoff와 넘겨 받은
      // 페이로드는 그대로 적용된다. 그래서 세션 중간에 프로바이더가 연결되면 다음 wake가 살아 있는 레지스트리에서
      // 다시 해석하고, 재시작 없이 복구한다.
      turns.clearDeadline(turn)
      core.carry = [payload]
      await admission.releaseLease(turn)
      turns.report(turn, startFailureEnd(error, kibitzerConfigurationFailure(error)), [], undefined)
      recovery.enterBackoff()
      return { action: "buffered", reason: "backoff" }
    } finally {
      core.starting = undefined
    }
    // 종료 뒤에 만들어진 자식은 첫 요청 없이 지운다. 슬롯은 종료가 이미 돌려주었다.
    if (turn.abort === "shutdown") {
      disposeHandle(handle, generation)
      return { action: "buffered", reason: "disposed" }
    }
    if (turn.abort === "deadline") {
      // wake는 이미 정리되고 보고되었다. 늦게 도착한 자식은 턴을 시작하지 않는다.
      await turns.abortHandle(handle, "deadline")
      disposeHandle(handle, generation)
      return abandoned(payload)
    }
    core.generations = generation
    core.pendingReseed = undefined
    turns.offerPaths(fresh, turn.wake)
    const created: Child = {
      handle,
      generation,
      tools,
      unsubscribe: handle.subscribe(turns.observe),
      usageTokens: undefined,
      charsSent: 0,
    }
    core.child = created
    beginTurn(created, turn, { text: prompt, payload, steered: false, consumed: false })
    return { action: "seeded", wake: turn.wake }
  }

  async function followUp(
    current: Child,
    fresh: readonly RecallCandidate[],
    maxItems: number,
  ): Promise<KibitzerOfferResult> {
    const admitted = await admission.admit()
    if (admitted.status !== "acquired") return admission.refused(admitted, current.generation, maxItems, fresh.length)
    const payload = merge([...core.carry, payloadOf(core.stream.drain(), fresh)])
    core.carry = []
    const text = renderKibitzerWakePrompt(envelopeInput(core, payload, maxItems, false))
    const turn = turns.newTurn(current.generation, maxItems, payload.candidates.length)
    turn.lease = admitted.lease
    turn.slotWaitMs = admitted.waitedMs
    turns.offerPaths(fresh, turn.wake)
    turns.armDeadline(turn, () => {
      void abandonPendingStart(turn)
    })
    try {
      await current.handle.followUp(text)
    } catch (error) {
      if (turn.abort === "deadline") {
        recovery.disposeChild()
        return abandoned(payload)
      }
      turns.clearDeadline(turn)
      core.carry = [payload]
      await admission.releaseLease(turn)
      turns.report(turn, { status: "failed", cause: "child_failed", reason: describe(error) }, [], current)
      recovery.disposeChild()
      recovery.enterBackoff()
      return { action: "buffered", reason: "backoff" }
    }
    if (turn.abort === "deadline") {
      // 마감 시간보다 오래 간 깨우기는 아무도 보지 않는 턴을 실행하는 자식을 남긴다.
      await turns.abortHandle(current.handle, "deadline")
      recovery.disposeChild()
      return abandoned(payload)
    }
    beginTurn(current, turn, { text, payload, steered: false, consumed: false })
    return { action: "followed_up", wake: turn.wake }
  }

  async function steer(
    current: Child,
    turn: Turn,
    fresh: readonly RecallCandidate[],
    maxItems: number,
  ): Promise<KibitzerOfferResult> {
    const payload = payloadOf(core.stream.drain(), fresh)
    const text = renderKibitzerWakePrompt(envelopeInput(core, payload, maxItems, false))
    turns.offerPaths(fresh, turn.wake)
    turn.candidateCount += fresh.length
    turn.envelopes.push({ text, payload, steered: true, consumed: false })
    current.charsSent += text.length
    turns.armDeadline(turn)
    try {
      await current.handle.steer(text)
    } catch (error) {
      // 일부러 소비되지 않은 상태로 둔다. 정리가 followUp으로 이것을 다시 보낸다.
      core.warn("omo-senpi kibitzer sidecar steer failed", { wake: turn.wake, error: describe(error) })
    }
    return { action: "steered", wake: turn.wake }
  }

  async function settle(turn: Turn, outcome: RunnerOutcome): Promise<void> {
    // 다음에 무엇이 일어나든 프로바이더 턴은 끝났다. 머신 슬롯을 먼저 돌려준다.
    await admission.releaseLease(turn)
    if (core.activeTurn !== turn || core.child === undefined) return
    const current = core.child
    turns.clearDeadline(turn)
    const end = classifyWakeEnd(outcome, turn.abort, turn.accepted)
    const nudges: RecallNudge[] = end.status === "cancelled" ? [] : turns.validated(turn, current)
    if (nudges.length > 0) {
      try {
        await core.options.deliver(nudges, { wake: turn.wake, generation: turn.generation })
      } catch (error) {
        core.warn("omo-senpi kibitzer sidecar delivery failed", { wake: turn.wake, error: describe(error) })
      }
      for (const nudge of nudges) {
        core.delivered.add(nudge.path)
        core.surfaced.add(nudge.path)
      }
      core.cooldown.charge()
    }
    // 죽은 자식은 받은 것을 하나도 판단하지 않았다. 살아 있는 자식은 늦게 닿은 steer를 놓쳤을 수 있다.
    const unread = turn.envelopes.filter((envelope) => !envelope.consumed && (envelope.steered || end.status === "failed"))
    core.carry.push(...unread.map((envelope) => envelope.payload))
    if (end.status === "failed") {
      for (const path of unread.flatMap((envelope) =>
        envelope.payload.candidates.map((candidate) => candidate.path),
      )) {
        if (core.delivered.has(path)) continue
        core.offered.delete(path)
        core.offeredAtWake.delete(path)
      }
    }
    core.activeTurn = undefined
    turns.report(
      turn,
      end,
      nudges,
      current,
      outcome.status === "cancelled" || outcome.status === "interrupted" ? undefined : outcome.model,
    )
    switch (end.status) {
      case "cancelled":
        recovery.disposeChild()
        core.state = "disposed"
        return
      case "failed":
        recovery.disposeChild()
        recovery.enterBackoff()
        return
      case "completed":
      case "max_items_reached":
      case "tool_budget_exceeded":
      case "deadline":
        core.consecutiveFailures = 0
        if (turns.contextEstimate(current) >= core.reseedAtTokens) {
          recovery.prepareReseed(turn.wake)
          recovery.disposeChild()
          core.state = "reseeding"
          return
        }
        if (core.carry.length > 0) {
          await followUp(current, [], turn.maxItems)
          return
        }
        core.state = "idle"
        return
      default:
        end satisfies never
    }
  }

  return { seed, followUp, steer, settle }
}
