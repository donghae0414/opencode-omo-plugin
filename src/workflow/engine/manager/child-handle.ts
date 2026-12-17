// omo packages/senpi-task/src/manager/child-handle.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { RunnerOutcome } from "../runners/in-process/child-handle"
import type { InputIdentity } from "../runners/types"
import type { SuspensionReason } from "../state"
import type { EffectiveModel } from "../runners/pinned-model-equivalence"

// The child-event seam the manager subscribes to for transcript logging. `type` is the discriminator;
// the transcript-bearing fields are OPTIONAL so both runners' concrete events (in-process
// ChildSessionEvent and rpc AgentSessionEvent) remain assignable to this widened shape.
export type ManagedChildEvent = {
  readonly type: string
}

export type ManagedChildListener = (event: ManagedChildEvent) => void

// The ONE handle seam the TaskManager (and todos 10-12) program against. Both runners' divergent
// handle surfaces are normalized here: a promise-returning dispose, an optional pid/sessionId, and a
// single waitForOutcome() that yields the unified RunnerOutcome for either runner.
export type ManagedChildHandle = {
  readonly task_id: string
  readonly sessionId: string | undefined
  readonly pid: number | undefined
  /** The model the child actually runs on: in-process reads the live session; a host child carries
   *  its open-session state read. Absent where the runner cannot observe one (#9722). */
  effectiveModel?(): EffectiveModel | undefined
  // A daemon-session child whose session parked - itself (its recorded endpoint refused a reattach) or
  // by its host (idle sweep, generation handoff): the record parks with that reason either way.
  // `settledTurn`: the park itself ended the run's turn, whose outcome is persisted before the record parks.
  onParked?(listener: (event: { readonly reason: SuspensionReason; readonly settledTurn?: true }) => void): () => void
  // `identity` names the input by the caller's own durable id (a queued steer's entry id), which the
  // child then holds it under (#2838 step 4); without it the runner mints one.
  steer(text: string, identity?: InputIdentity): Promise<void>
  followUp(text: string, identity?: InputIdentity): Promise<void>
  abort(): Promise<void>
  subscribe(listener: ManagedChildListener): () => void
  waitForOutcome(): Promise<RunnerOutcome>
  // Present on process children: fires when the child starts a run on its own after its turn
  // settled (a monitor or background job woke it), so the manager can reopen the record.
  onSelfResumed?(listener: () => void): () => void
  // Partial assistant text captured so far (used by interrupt to preserve work-in-progress).
  lastAssistantText(): string | undefined
  dispose(): Promise<void>
}
