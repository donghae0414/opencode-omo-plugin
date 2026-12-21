// omo packages/senpi-task/src/manager/manager.ts (oh-my-openagent 26b30fd7af)의 소유권 판정, 깊이 판정, 이름 등록, 시작 대기열을 opencode 세션에 맞췄다.
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { DagTaskOwner, DagTaskOwnerKey, OwnedStartResult } from "../engine/dag/owner"
import type { AdmissionTicket } from "../engine/pause/admission-barrier"
import type { TaskManager } from "../engine/manager/manager-contract"
import { decideDepthPolicy } from "../engine/manager/depth-policy"
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import type { NameRegistry } from "../engine/manager/names"
import { ownedStartResult } from "../engine/manager/owned-claims"
import type { ManagerStartSpec } from "../engine/manager/types"
import { createTaskRecord, type TaskRecord } from "../engine/state"
import { createTaskId } from "../engine/state/id"
import { withTaskRecordLockAsync } from "../engine/store/record-lock"
import { TaskRecordCollisionError } from "../engine/store/record-store"
import type { TaskRecordStore } from "../engine/store/types"
import type { OpencodeTaskManager, OpencodeTaskManagerDeps, TaskStartResult, WorkflowNodeRoute } from "./types"

function ownerLockPath(stateDir: string, owner: DagTaskOwnerKey): string {
  const ownerKey = `${owner.kind}\0${owner.runId}\0${owner.nodeId}`
  const digest = createHash("sha256").update(ownerKey).digest("hex")
  const ownerDir = join(stateDir, "owner-locks")
  mkdirSync(ownerDir, { recursive: true })
  return join(ownerDir, digest)
}

/** foreground 대기 동안 내놓은 slot이다(omo `ParkedLease`). `unpark`가 이 값으로 slot을 다시 잡는다. */
export type ParkedSlot = {
  readonly id: string
  readonly model: string
  readonly resumed: PromiseWithResolvers<void>
  resumable: boolean
}

/** 대기열의 한 자리이다. `grant`가 있으면 slot을 받은 뒤 시작하지 않고 `grant`를 부른다(Resume의 `acquire`). */
type Waiter = { readonly record: TaskRecord; readonly grant?: () => void }

// 모델별로 실행 중인 작업과 시작을 기다리는 작업을 나눈다. 대기 순서는 삽입 순서이다.
// omo packages/senpi-task/src/manager/concurrency.ts의 park/unpark처럼 foreground로 자식을 기다리는 작업은 slot을 내놓는다(`park`).
// 기다림이 끝나 다시 잡으려는 작업(`unpark`)은 대기열 머리보다 먼저 slot을 받는다.
export class ModelSlots {
  readonly #active = new Map<string, string>()
  readonly #waiting = new Map<string, Waiter>()
  readonly #parked = new Map<string, ParkedSlot>()
  readonly limit: number
  // omo packages/senpi-task/src/manager/concurrency-routing.ts `getTaskLimit`처럼 0은 제한 없음이다.
  constructor(limit: number) {
    this.limit = limit === 0 ? Number.POSITIVE_INFINITY : limit
  }

  #full(model: string): boolean {
    return [...this.#active.values()].filter((active) => active === model).length >= this.limit
  }

  reserve(record: TaskRecord): boolean {
    if (this.#full(record.model)) return false
    this.#active.set(record.task_id, record.model)
    return true
  }

  enqueue(record: TaskRecord): number {
    this.#waiting.set(record.task_id, { record })
    return this.position(record) ?? 1
  }

  position(record: TaskRecord): number | undefined {
    if (!this.#waiting.has(record.task_id)) return undefined
    return [...this.#waiting.values()].filter((waiter) => waiter.record.model === record.model)
      .findIndex((waiter) => waiter.record.task_id === record.task_id) + 1
  }

  /**
   * 멈춘 작업이 Resume에서 slot을 다시 받는다(omo `ResumeCapacity.acquire`). slot이 있으면 바로 true이다. 없으면 대기열 끝에서
   * 차례를 기다린다. 신호가 중단되거나 작업이 끝나면(`release`) 대기열에서 빠지고 false이다.
   */
  async acquire(record: TaskRecord, signal: AbortSignal): Promise<boolean> {
    const id = record.task_id
    if (signal.aborted) return false
    if (this.#active.has(id)) return true
    const granted = Promise.withResolvers<void>()
    const withdraw = () => {
      if (this.#waiting.get(id)?.grant !== granted.resolve) return
      this.#waiting.delete(id)
      granted.resolve()
    }
    signal.addEventListener("abort", withdraw, { once: true })
    this.#waiting.set(id, { record, grant: granted.resolve })
    this.#drain(record.model)
    try {
      await granted.promise
      return this.#active.has(id)
    } finally {
      signal.removeEventListener("abort", withdraw)
    }
  }

  /** 작업이 끝났다. 내놓은 slot이 있으면 버린다(omo `releaseTask`). 빈 slot을 받은 대기 작업을 돌려준다. */
  release(id: string): TaskRecord | undefined {
    const waiter = this.#waiting.get(id)
    this.#waiting.delete(id)
    waiter?.grant?.()
    const parked = this.#parked.get(id)
    if (parked !== undefined) {
      this.#parked.delete(id)
      parked.resumed.resolve()
    }
    const model = this.#active.get(id)
    this.#active.delete(id)
    return model === undefined ? undefined : this.#drain(model)
  }

  /** 실행 중인 작업의 slot을 내놓는다. slot이 없으면 undefined이다. `next`는 그 slot을 받은 대기 작업이다. */
  park(id: string): { readonly slot: ParkedSlot; readonly next?: TaskRecord } | undefined {
    const model = this.#active.get(id)
    if (model === undefined) return undefined
    this.#active.delete(id)
    const slot: ParkedSlot = { id, model, resumed: Promise.withResolvers<void>(), resumable: false }
    this.#parked.set(id, slot)
    const next = this.#drain(model)
    return next === undefined ? { slot } : { slot, next }
  }

  /**
   * 내놓은 slot을 다시 잡는다. 빈 slot이 생길 때까지 기다린다. 신호가 중단되면 slot을 버린다(omo `unpark`). 지난 값이나 이미
   * 버린 slot이면 바로 끝난다.
   */
  unpark(slot: ParkedSlot | undefined, signal: AbortSignal): Promise<void> {
    if (slot === undefined || this.#parked.get(slot.id) !== slot) return Promise.resolve()
    const abort = () => this.release(slot.id)
    if (signal.aborted) {
      abort()
      return Promise.resolve()
    }
    signal.addEventListener("abort", abort, { once: true })
    slot.resumable = true
    this.#drain(slot.model)
    return slot.resumed.promise.finally(() => signal.removeEventListener("abort", abort))
  }

  // 빈 slot을 먼저 다시 잡으려는 작업에 주고, 그 다음에 대기열 머리에 준다(omo `#drainEligible`).
  #drain(model: string): TaskRecord | undefined {
    for (;;) {
      if (this.#full(model)) return undefined
      const resumable = [...this.#parked.values()].find((slot) => slot.model === model && slot.resumable)
      if (resumable !== undefined) {
        this.#parked.delete(resumable.id)
        this.#active.set(resumable.id, model)
        resumable.resumed.resolve()
        continue
      }
      const next = [...this.#waiting.values()].find((waiter) => waiter.record.model === model)
      if (next === undefined) return undefined
      this.#waiting.delete(next.record.task_id)
      this.#active.set(next.record.task_id, model)
      if (next.grant === undefined) return next.record
      next.grant()
    }
  }
}

type Admission = Pick<TaskManager, "findOwnedTasks" | "selfResumeStopPending"> & Pick<OpencodeTaskManager, "ancestry"> & {
  readonly store: TaskRecordStore
  readonly slots: ModelSlots
  readonly launch: (record: TaskRecord, ticket?: AdmissionTicket) => Promise<string | undefined>
}

/** 라우트가 모델을 정하지 않은(부모 세션 모델을 쓰는) 자식의 기록 `model`이자 모델 slot 키이다. 실제 모델 이름이 아니다. */
export const DEFAULT_MODEL_KEY = "default"

const modelKey = (route: WorkflowNodeRoute) => route.model === undefined ? DEFAULT_MODEL_KEY : route.model.providerID + "/" + route.model.id

/** 라우트가 정한 자식의 task record를 만들어 저장한다. task id가 부딪히면 새 id로 다시 만든다. */
function saveTaskRecord(deps: OpencodeTaskManagerDeps, store: TaskRecordStore, spec: ManagerStartSpec, route: WorkflowNodeRoute,
  name: (taskId: string) => string, owner?: DagTaskOwner): TaskRecord {
  const model = modelKey(route)
  const input = {
    name: "", ...(owner === undefined ? {} : { owner }), model, category: spec.category, description: spec.description,
    task_summary: spec.task_summary, parent_session_id: spec.parent_session_id, root_session_id: spec.root_session_id ?? spec.parent_session_id,
    agent_type: route.agent, depth: spec.depth, execution_mode: "opencode", notify_on_terminal: false,
    resolved_model: route.model && {
      provider: route.model.providerID, model_id: route.model.id, display: model,
      source: spec.category ? "category" as const : spec.model ? "explicit" as const : "agent" as const,
    },
  }
  for (;;) {
    const draft = createTaskRecord(input, deps.now?.())
    const record: TaskRecord = {
      ...draft, name: name(draft.task_id), host_pid: deps.hostPid ?? process.pid,
      spawn_spec: { version: 1, cwd: store.stateDir, prompt: route.prompt },
    }
    try {
      store.save(record)
      return record
    } catch (error) {
      if (!(error instanceof TaskRecordCollisionError)) throw error
    }
  }
}

/** 모델 슬롯을 받으면 바로 시작하고, 못 받으면 같은 모델의 대기열에 넣는다. */
async function admit(tasks: Admission, spec: ManagerStartSpec, record: TaskRecord, ticket?: AdmissionTicket) {
  const { task_id, name, resolved_model } = record
  const started = { kind: "started", task_id, name: name ?? task_id, reused: false, run_epoch: 0, resolved_model } as const
  if (!tasks.slots.reserve(record)) return { ...started, status: "pending", queue_position: tasks.slots.enqueue(record) } as const
  const error = await tasks.launch(record, ticket)
  if (error !== undefined) return {
    kind: "start_failed", task_id, name: started.name, category: spec.category, subagent_type: spec.subagent_type,
    model: record.model, execution_mode: spec.execution_mode ?? "in-process", run_in_background: spec.run_in_background === true,
    error_message: error,
  } as const
  return { ...started, status: "running" } as const
}

// omo `startOwned`처럼 admission barrier에 들어간 뒤에 시작한다(`createStartAdmissions`의 `run`, `assertOpen`). 사용자 Stop이 barrier를
// 닫았으면 기록을 만들지 않고 `held`를 돌려준다. 엔진은 run을 멈춘 것으로 적고, run의 Resume이 그 노드를 다시 시작한다.
export function ownedStarter(deps: OpencodeTaskManagerDeps, tasks: Admission): TaskManager["startOwned"] {
  const { store } = tasks
  return async (spec, owner) => {
    const runRef = { kind: "dag", id: owner.runId } as const
    const provisional = createTaskId(deps.now?.())
    const held = (pauseSeq: number): OwnedStartResult => ({ kind: "held", pauseSeq, task_id: provisional })
    const entered = deps.barrier.enter(spec.root_session_id ?? spec.parent_session_id, { key: provisional, runRef },
      spec.resumeCredential)
    if (entered.kind === "held") return held(entered.pauseSeq)
    const { ticket } = entered
    try {
      return await withTaskRecordLockAsync(ownerLockPath(store.stateDir, owner), async (): Promise<OwnedStartResult> => {
        const raced = ownedStartResult(tasks.findOwnedTasks(owner), owner,
          (claim) => !isTerminalRecord(claim) || tasks.selfResumeStopPending?.(claim.task_id) === true)
        if (raced !== undefined) return raced
        const route = await deps.route(spec)
        if ("code" in route) return { kind: "plan_unresolved", error: route }
        // omo는 DAG scheduler에 부르는 세션의 ancestry를 넘기고(dag-runtime.ts:160) `startOwned`도 `#startResolved`의 깊이 판정을
        // 지난다. 이 플러그인의 scheduler 옵션은 여러 세션의 run이 같이 쓴다. 그래서 run의 부모 세션 깊이를 여기서 구한다.
        const located = { ...spec, depth: (await tasks.ancestry(spec.parent_session_id)).depth + 1 }
        const denied = depthDenied(deps, located, route)
        if (denied !== undefined) return denied
        const admission = ticket.check()
        if (admission.kind === "held") return held(admission.pauseSeq)
        const record = saveTaskRecord(deps, store, located, route, () => spec.name ?? owner.nodeId, owner)
        ticket.update({ key: record.task_id, runRef })
        return admit(tasks, { ...spec, run_in_background: true }, record, ticket)
      })
    } finally {
      ticket.leave()
    }
  }
}

/** omo manager.ts:585-596 `#startResolved`의 깊이 판정이다. `max_depth`와 `allowed_subagents`는 시작할 자식 에이전트의 설정이다. */
function depthDenied(deps: OpencodeTaskManagerDeps, spec: ManagerStartSpec, route: WorkflowNodeRoute) {
  const agent = spec.subagent_type === undefined ? undefined : deps.agents[route.agent]
  const maxDepth = agent?.maxDepth ?? deps.maxDepth
  const decision = decideDepthPolicy({
    childDepth: spec.depth, maxDepth, targetAgentType: route.agent, allowedSubagents: agent?.allowedSubagents ?? [],
  })
  return decision.allowed ? undefined : { kind: "depth_denied", reason: decision.reason, child_depth: spec.depth, max_depth: maxDepth } as const
}

// omo `TaskManager.start`의 `#startResolved` 순서이다: 라우트(plan) 다음에 깊이, 그 다음에 이름과 기록, 모델 슬롯이다. admission barrier는 보지 않는다.
// opencode의 사용자 Stop은 workflow run만 멈추고, 멈춘 `task` 시작을 다시 시작할 Resume이 없다.
export function taskStarter(deps: OpencodeTaskManagerDeps, tasks: Admission & { readonly names: NameRegistry }) {
  return async (spec: ManagerStartSpec): Promise<TaskStartResult> => {
    const route = await deps.route(spec)
    if ("code" in route) return { kind: "plan_unresolved", error: route }
    const denied = depthDenied(deps, spec, route)
    if (denied !== undefined) return denied
    const requested = spec.name?.trim() ? tasks.names.register(spec.parent_session_id, spec.name) : undefined
    const record = saveTaskRecord(deps, tasks.store, spec, route,
      (taskId) => requested?.name ?? tasks.names.register(spec.parent_session_id, undefined, taskId).name)
    // omo manager.ts:660. P2 `task_send(to=<이름>)`가 이 연결로 자식을 찾고, 끝난 자식의 이름은 `releaseTask`가 푼다.
    tasks.names.bind(spec.parent_session_id, record.name ?? record.task_id, record.task_id)
    const started = await admit(tasks, spec, record)
    return started.kind === "started" && requested?.warning !== undefined ? { ...started, name_warning: requested.warning } : started
  }
}
