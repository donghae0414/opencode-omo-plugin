// omo packages/senpi-task/src/manager/run-pause.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
// `createTaskRunPause`는 senpi 자식 엔진에 기대므로 옮기지 않았다. opencode 노드 세션의 구현은 `src/workflow/adapter/run-pause.ts`이다.
import type { EngineHoldInputResult, EngineInheritReceipt, ObservedHold, RunPauseOwner } from "../pause/ports"
import type { ResumeCredential } from "../pause/admission-barrier"

// omo `resume-capacity.ts`의 `Pick<QueuedTaskAdmission, "model" | "laneKey" | "sequence">`이다.
export type ResumeAllocation = { readonly model: string; readonly laneKey: string; readonly sequence: number }

export type ResumeTaskRequest = RunPauseOwner & {
  readonly resumeCredential?: ResumeCredential
  readonly allocation?: ResumeAllocation
  readonly resumeId: string
  readonly childSeqCutoff: number
}

export class RunPauseAdmissionHeld extends Error {
  readonly code = "run_admission_held"
  constructor() {
    super("the run Resume was superseded by a hold")
  }
}
export type ResumeTaskResult =
  { readonly turnId: string } | { readonly otherHoldLive: true; readonly childSeq?: number }

export type LostResumeResult = ResumeTaskResult | { readonly notHeld: true }
// `childSeqCutoff` is the hold the run already observed; without it the engine is asked.
export type LostResumeRequest = RunPauseOwner & {
  readonly resumeId: string
  readonly resumeCredential?: ResumeCredential
  readonly childSeqCutoff?: number
}

export type TaskPauseMethods = {
  pauseTask(taskId: string, owner: RunPauseOwner): Promise<EngineInheritReceipt>
  resumePausedTask(taskId: string, request: ResumeTaskRequest): Promise<ResumeTaskResult>
  holdTaskInput(taskId: string, input: HeldTaskInput): Promise<EngineHoldInputResult>
  observeTaskHold(taskId: string, parentSessionId: string): Promise<ObservedHold | undefined>
  resumeLostTask(taskId: string, request: LostResumeRequest): Promise<LostResumeResult>
  endLostPausedTask(taskId: string, reason: string): boolean
}

export type HeldTaskInput = { readonly inputId: string; readonly revision: number; readonly text: string }
