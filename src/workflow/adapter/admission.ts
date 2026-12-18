// omo packages/senpi-task/src/manager/manager.ts (oh-my-openagent 26b30fd7af)의 소유권 판정과 시작 대기열을 opencode 세션에 맞췄다.
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { DagTaskOwnerKey, OwnedStartResult } from "../engine/dag/owner"
import type { AdmissionTicket } from "../engine/pause/admission-barrier"
import type { TaskManager } from "../engine/manager/manager-contract"
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import { ownedStartResult } from "../engine/manager/owned-claims"
import { createTaskRecord, type TaskRecord } from "../engine/state"
import { createTaskId } from "../engine/state/id"
import { withTaskRecordLockAsync } from "../engine/store/record-lock"
import { TaskRecordCollisionError } from "../engine/store/record-store"
import type { TaskRecordStore } from "../engine/store/types"
import type { OpencodeTaskManagerDeps } from "./types"

function ownerLockPath(stateDir: string, owner: DagTaskOwnerKey): string {
  const ownerKey = `${owner.kind}\0${owner.runId}\0${owner.nodeId}`
  const digest = createHash("sha256").update(ownerKey).digest("hex")
  const ownerDir = join(stateDir, "owner-locks")
  mkdirSync(ownerDir, { recursive: true })
  return join(ownerDir, digest)
}

// 모델별로 실행 중인 작업과 시작을 기다리는 작업을 나눈다. 대기 순서는 삽입 순서이다.
export class ModelSlots {
  readonly #active = new Map<string, string>()
  readonly #waiting = new Map<string, TaskRecord>()
  readonly limit: number
  // omo packages/senpi-task/src/manager/concurrency-routing.ts `getTaskLimit`처럼 0은 제한 없음이다.
  constructor(limit: number) {
    this.limit = limit === 0 ? Number.POSITIVE_INFINITY : limit
  }

  reserve(record: TaskRecord): boolean {
    if ([...this.#active.values()].filter((model) => model === record.model).length >= this.limit) return false
    this.#active.set(record.task_id, record.model)
    return true
  }

  enqueue(record: TaskRecord): number {
    this.#waiting.set(record.task_id, record)
    return this.position(record) ?? 1
  }

  position(record: TaskRecord): number | undefined {
    if (!this.#waiting.has(record.task_id)) return undefined
    return [...this.#waiting.values()].filter((task) => task.model === record.model)
      .findIndex((task) => task.task_id === record.task_id) + 1
  }

  release(id: string): TaskRecord | undefined {
    this.#waiting.delete(id)
    const model = this.#active.get(id)
    this.#active.delete(id)
    const next = [...this.#waiting.values()].find((task) => task.model === model)
    if (next !== undefined) {
      this.#waiting.delete(next.task_id)
      this.#active.set(next.task_id, next.model)
    }
    return next
  }
}

type Admission = Pick<TaskManager, "findOwnedTasks" | "selfResumeStopPending"> & {
  readonly store: TaskRecordStore
  readonly slots: ModelSlots
  readonly launch: (record: TaskRecord, ticket?: AdmissionTicket) => Promise<string | undefined>
}

// omo `startOwned`처럼 admission barrier에 들어간 뒤에 시작한다(`createStartAdmissions`의 `run`, `assertOpen`). 사용자 Stop이 barrier를
// 닫았으면 기록을 만들지 않고 `held`를 돌려준다. 엔진은 run을 멈춘 것으로 적고, run의 Resume이 그 노드를 다시 시작한다.
export function ownedStarter(deps: OpencodeTaskManagerDeps, tasks: Admission): TaskManager["startOwned"] {
  const { store, slots } = tasks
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
        const admission = ticket.check()
        if (admission.kind === "held") return held(admission.pauseSeq)
        const model = route.model === undefined ? "default" : route.model.providerID + "/" + route.model.id
        const name = spec.name ?? owner.nodeId
        const input = {
          name, owner, model, category: spec.category, description: spec.description, task_summary: spec.task_summary,
          parent_session_id: spec.parent_session_id, root_session_id: spec.root_session_id ?? spec.parent_session_id,
          agent_type: route.agent, depth: spec.depth, execution_mode: "opencode", notify_on_terminal: false,
          resolved_model: route.model && {
            provider: route.model.providerID, model_id: route.model.id, display: model,
            source: spec.category ? "category" as const : spec.model ? "explicit" as const : "agent" as const,
          },
        }
        let record: TaskRecord
        for (;;) {
          record = {
            ...createTaskRecord(input, deps.now?.()), host_pid: deps.hostPid ?? process.pid,
            spawn_spec: { version: 1, cwd: store.stateDir, prompt: route.prompt },
          }
          try {
            store.save(record)
            break
          } catch (error) {
            if (!(error instanceof TaskRecordCollisionError)) throw error
          }
        }
        const task_id = record.task_id
        ticket.update({ key: task_id, runRef })
        const started = { kind: "started", task_id, name, reused: false, run_epoch: 0, resolved_model: input.resolved_model } as const
        if (!slots.reserve(record)) return { ...started, status: "pending", queue_position: slots.enqueue(record) }
        const error = await tasks.launch(record, ticket)
        if (error !== undefined) return {
          kind: "start_failed", task_id, name, category: spec.category, subagent_type: spec.subagent_type,
          model, execution_mode: spec.execution_mode ?? "in-process", run_in_background: true, error_message: error,
        }
        return { ...started, status: "running" }
      })
    } finally {
      ticket.leave()
    }
  }
}
