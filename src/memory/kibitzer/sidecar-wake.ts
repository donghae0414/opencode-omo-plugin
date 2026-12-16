// senpi omo-senpi components/memory/kibitzer/sidecar-wake.ts(3be31222a0)를 이식했다.
// 바꾼 점: 개수 제한은 정상 종료이다. 실패해도 실행이 확인된 봉투를 다시 보내지 않는다.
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

  seed(fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult>

  followUp(current: Child, fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult>

  steer(current: Child, turn: Turn, fresh: readonly RecallCandidate[], maxItems: number): Promise<KibitzerOfferResult>

  settle(turn: Turn, outcome: RunnerOutcome): Promise<void>
}

export function createWakeTransitions(
  core: SidecarCore,
  turns: TurnLifecycle,
  admission: SidecarAdmission,
  recovery: SidecarRecovery,
): WakeTransitions {

  async function abandonPendingStart(turn: Turn): Promise<void> {
    if (turn.abort !== undefined) return
    turn.abort = "deadline"
    turns.clearDeadline(turn)
    await admission.releaseLease(turn)
    turns.report(turn, { status: "deadline" }, [], undefined)
  }

  function abandoned(payload: Payload): KibitzerOfferResult {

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

      core.warn("omo-senpi kibitzer sidecar steer failed", { wake: turn.wake, error: describe(error) })
    }
    return { action: "steered", wake: turn.wake }
  }

  async function settle(turn: Turn, outcome: RunnerOutcome): Promise<void> {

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
