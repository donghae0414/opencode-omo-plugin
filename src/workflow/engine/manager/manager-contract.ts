// omo packages/senpi-task/src/manager/manager-contract.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { DagTaskOwner, DagTaskOwnerKey, DagTaskOwnerScope, OwnedStartResult } from "../dag/owner"
import type { TaskRecord } from "../state"
import type { CancelOptions, CancelOutcome, SendInput, SendOutcome } from "../steering"
import type { ManagedChildHandle, ManagedChildListener } from "./child-handle"
import type { ForgetOptions, ListScope, ListedTask, ManagerStartSpec } from "./types"

export type TaskManager = {
  withdrawAdmissions?(taskIds: readonly string[]): void
  startOwned(spec: ManagerStartSpec, owner: DagTaskOwner): Promise<OwnedStartResult>
  findOwnedTask(owner: DagTaskOwnerKey): TaskRecord | undefined
  /**
   * Every record the owner key ever claimed, oldest first; without a nodeId, every record of the run,
   * nodes an amendment removed included.
   */
  findOwnedTasks(owner: DagTaskOwnerScope): readonly TaskRecord[]
  /** A refused self-started turn of this task is not confirmed stopped yet: the task still counts as live. */
  selfResumeStopPending?(taskId: string): boolean
  sendToTask(input: SendInput): Promise<SendOutcome>
  cancelTask(idOrName: string, reason?: string, options?: CancelOptions): Promise<CancelOutcome>
  get(taskId: string): TaskRecord | undefined
  list(scope: ListScope): readonly ListedTask[]
  waitFor(taskId: string, options?: { readonly signal?: AbortSignal }): Promise<TaskRecord>
  // W1-V F3: prune a live handle (and its per-epoch release/background bookkeeping) so the lifecycle
  // destruction port and eviction path never leave a stale handle behind or grow #live unbounded.
  forget(taskId: string, options: ForgetOptions): void
  // Live-handle read seam for the wiring's ResidencyRegistry (W1-V F7: registry and #live share one
  // forget path). Returns the ManagedChildHandle for a task this process still owns, if any.
  getResidentHandle(taskId: string): ManagedChildHandle | undefined
  // Subscribe at the runner-agnostic handle seam now or when a queued task is promoted.
  subscribeChild(taskId: string, listener: ManagedChildListener): () => void
  // omo#10487: told when a settled task reopens itself (task_self_resumed), after its record is
  // back to running, so an owner that already folded its outcome can wait for the resumed run's end.
  subscribeSelfResumed?(taskId: string, listener: () => void): () => void
  // #8396: session-scoped residency wake. Resolves the next time the parent session's residency
  // picture changes - a resident child reaches a terminal status, is forgotten (evicted, suspended,
  // destroyed), or has its last pending send drained - so a caller denied for residency can park
  // and re-probe instead of judging the SESSION by its own bookkeeping. Repeatable: each call arms
  // the NEXT change, so arm it BEFORE the probe whose denial you intend to wait out.
  residencyChanged(parentSessionId: string): Promise<void>
}
