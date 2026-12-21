// workflow 엔진의 TaskManager 포트를 opencode 세션으로 구현하는 어댑터의 경계 타입이다(결정 Q1).
// 노드 세션은 parentID 없이 만든다(결정 Q3). `task` 도구의 자식 세션은 부모를 parentID로 둔다. 그래서 opencode가 부모를 깨운다. 세션 동작은 실제 `opencode serve`에서 본 것을 따른다(qa/workflow-observe.ts):
// - prompt는 큐에 넣으면 바로 돌아온다. 기본 delivery는 steer이다.
// - wait는 실행이 끝날 때 돌아오고, 그 뒤 세션의 outcome과 time.idle이 정해진다. 쉬는 세션의 wait는 바로 돌아온다.
// - interrupt는 실행 중이면 true, 쉬고 있으면 false이다.
// - 서버가 다시 시작하면 플러그인이 시작한 실행은 이어지지 않는다. 세션은 time.busy만 있고 그 뒤의 idle과 outcome이 없다.
// - 지운 세션의 get과 prompt는 404이다.
import type { Warn } from "../../hooks"
import type { TaskManager } from "../engine/manager/manager-contract"
import type { ManagerStartSpec, PlanResolutionError, StartResult } from "../engine/manager/types"
import type { HeldStart } from "../engine/manager/start-admission"
import type { AgentTaskSettings } from "../../options"
import type { OwnerResumeFence } from "../engine/manager/owner-resume"
import type { AdmissionBarrier } from "../engine/pause/admission-barrier"
import type { SessionHolds } from "../runtime/session-holds"
import type { NodeRunPause } from "./run-pause"
import type { TaskRecord } from "../engine/state"
import type { OwnerProcessView } from "../engine/lifecycle/owner-process"
import type { ParkedSlot } from "./admission"
import type { TaskLookup } from "../engine/steering/scope-resolver"

export type WorkflowSessionOutcome = "succeeded" | "failed" | "interrupted"

export type WorkflowSessionInfo = {
  readonly id: string
  readonly outcome?: WorkflowSessionOutcome
  readonly time: { readonly busy?: number; readonly idle?: number }
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly parentID?: string
}

export type WorkflowSessionEvent =
  | { readonly type: "session.execution.started"; readonly sessionID: string }
  | { readonly type: "session.step.started"; readonly sessionID: string }
  | { readonly type: "session.execution.succeeded"; readonly sessionID: string }
  | { readonly type: "session.execution.failed"; readonly sessionID: string }
  | { readonly type: "session.execution.interrupted"; readonly sessionID: string }
  | { readonly type: "session.deleted"; readonly sessionID: string }

/** 어댑터가 쓰는 opencode 세션 API이다. 운영 코드는 플러그인의 `ctx.session`과 `ctx.event`로 만든다. */
export interface WorkflowSessionPort {
  create(input: {
    readonly agent: string
    readonly title: string
    readonly model?: { readonly providerID: string; readonly id: string }
    readonly metadata: Readonly<Record<string, string>>
    /** `task` 자식만 둔다. workflow 노드 세션에는 없다. */
    readonly parentID?: string
  }): Promise<{ readonly id: string }>
  prompt(input: { readonly sessionID: string; readonly text: string; readonly delivery?: "steer" | "queue" }): Promise<void>
  /** 실행 중인 실행을 멈추었으면 true이다. */
  interrupt(sessionID: string): Promise<boolean>
  /** 이 세션의 다음 `interrupted` 사건이 플러그인이 보낸 interrupt의 것이면 true이다. 한 번 물으면 잊는다. */
  ownInterrupt(sessionID: string): boolean
  wait(sessionID: string): Promise<void>
  /** 지운 세션이면 undefined이다. */
  get(sessionID: string): Promise<WorkflowSessionInfo | undefined>
  lastAssistantText(sessionID: string): Promise<string | undefined>
  subscribe(listener: (event: WorkflowSessionEvent) => void): () => void
}

/** 노드 하나를 실행할 opencode 에이전트, 모델, 첫 프롬프트이다. */
export type WorkflowNodeRoute = {
  readonly agent: string
  readonly model?: { readonly providerID: string; readonly id: string }
  readonly prompt: string
}

export type OpencodeTaskManagerDeps = {
  readonly sessions: WorkflowSessionPort
  /** task record를 둘 상태 디렉터리이다. workflow 저장소와 같은 `resolveStateDir` 결과이다. */
  readonly stateDir: string
  readonly route: (spec: ManagerStartSpec) => Promise<WorkflowNodeRoute | PlanResolutionError>
  /** 모델별 동시 실행 작업 수이다(결정 Q4, omo `task.default_concurrency` 기본 5). 0은 제한 없음이다. workflow 노드와 `task` 자식이 같이 쓴다. */
  readonly defaultConcurrency: number
  /** omo `task.max_depth`이다. `task` 자식과 workflow 노드의 깊이 판정에 쓴다. */
  readonly maxDepth: number
  /** omo `task.resume_children`이다(기본 true, 오너 결정 Q3). 서버가 다시 시작한 뒤 끊긴 `task` 자식을 같은 세션에서 이어 간다. */
  readonly resumeChildren: boolean
  /** omo `agents.<이름>`의 `allowed_subagents`와 `max_depth`이다. */
  readonly agents: Readonly<Record<string, AgentTaskSettings>>
  /** 사건 처리에서 실패한 것을 보고한다. 처리는 멈추지 않는다. */
  readonly warn: Warn
  /** 사용자 Stop이 연 동안 노드 시작을 막는 부모 세션별 admission barrier이다. run-pause와 같은 것을 쓴다. */
  readonly barrier: AdmissionBarrier
  /** 노드 세션의 hold 기록이다(`session-holds.ts`). */
  readonly holds: SessionHolds
  readonly hostPid?: number
  readonly now?: () => number
  /** task 기록을 쓰거나 지운 뒤 그 기록의 부모 세션으로 부른다. TUI의 task 기록 칸이 이것으로 다시 읽는다(`src/task/surfaces.ts`). */
  readonly recordChanged?: (parentSessionId: string) => void
  /** omo manager 옵션 `ownerProcesses`이다. 이전 호스트의 시작 도장을 읽는 view이다. 없으면 OS(`/proc`)에서 읽는다. */
  readonly ownerProcesses?: OwnerProcessView
}

/** omo `StartResult` 중 이 어댑터가 돌려주는 것이다. admission barrier(`held`)와 residency 판정은 `task` 시작에 없다. */
export type TaskStartResult = Exclude<StartResult, HeldStart | { readonly kind: "residency_denied" }>

export type OpencodeTaskManager = TaskManager & NodeRunPause & {
  /** `task` 도구의 자식을 시작한다. 자식 세션의 부모는 `spec.parent_session_id`이다. */
  start(spec: ManagerStartSpec): Promise<TaskStartResult>
  /**
   * 세션의 task 깊이와 루트 세션이다(omo `resolveAncestry`). 이 어댑터가 만든 자식 세션은 그 기록의 값이다. 다른 세션은
   * parentID 사슬을 따라 올라가며 센다. 사용자의 최상위 세션은 깊이 0이다.
   */
  ancestry(sessionID: string): Promise<{ readonly depth: number; readonly rootSessionId: string }>
  /** task_send·task_cancel·task_output이 부르는 세션의 범위에서 대상을 찾는 기록 조회이다(omo steering/scope-resolver.ts). */
  readonly lookup: TaskLookup
  /** 세션이 이 어댑터가 만든 자식(`task` 자식이나 workflow 노드)이면 그 기록이다(omo `findTaskByChildSession`). */
  findTaskByChildSession(sessionID: string): TaskRecord | undefined
  /** omo `manager.concurrency`의 park/unpark이다. foreground로 자식을 기다리는 작업이 그동안 모델 slot을 내놓는다. */
  readonly concurrency: {
    park(taskId: string): ParkedSlot | undefined
    unpark(slot: ParkedSlot | undefined, signal: AbortSignal): Promise<void>
  }
  registerOwnerResumeFence(fence: OwnerResumeFence): () => void
  /** 서버가 다시 시작한 뒤 이 프로세스가 끊긴 노드 세션과 `task` 자식 세션을 다시 프롬프트한다(결정 Q6, Q3). */
  recoverDropped(): Promise<void>
  dispose(): void
}
