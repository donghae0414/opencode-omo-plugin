// omo packages/senpi-task/src/manager/manager-outcome.ts (oh-my-openagent 26b30fd7af)의 시작과 결과 처리을 opencode 세션에 맞췄다.
import { internalSessionMetadata } from "../../internal-session"
import { ownerProcessViewFor, type OwnerProcessView } from "../engine/lifecycle/owner-process"
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import { NameRegistry } from "../engine/manager/names"
import type { AdmissionTicket } from "../engine/pause/admission-barrier"
import type { TaskRecord } from "../engine/state"
import { ModelSlots, type ParkedSlot } from "./admission"
import { TaskRecords } from "./task-records"
import type { OpencodeTaskManagerDeps, WorkflowSessionInfo, WorkflowSessionPort } from "./types"

/** 결과 문장의 주어이다. workflow 노드는 노드 세션, `task` 자식은 task 세션이다. */
export const sessionKind = (record: TaskRecord) => record.owner ? "Node session" : "Task session"

type Terminal = {
  readonly status: "completed" | "error" | "cancelled" | "interrupted" | "lost"
  readonly error_message?: string
  readonly final_response?: string
}

export class Executions {
  readonly slots
  readonly records
  readonly port: WorkflowSessionPort
  readonly stopping = new Set<string>()
  /** `task` 자식의 부모별 이름이다(omo manager `#names`). */
  readonly names = new NameRegistry()
  readonly starting = new Map<string, Promise<string | undefined>>()
  /** 사용자 Stop 동안 첫 프롬프트를 미룬 노드이다. 모델 슬롯은 그대로 갖고, run의 Resume이 다시 시작한다(`run-pause.ts`). */
  readonly held = new Set<string>()
  /** 재시작 복구와 Resume의 claim이 같이 쓰는 이전 호스트의 시작 도장 view이다(omo manager `ownerProcessViewFor`). */
  readonly ownerProcesses: OwnerProcessView
  readonly #admissionHeld: (record: TaskRecord) => boolean

  constructor(deps: OpencodeTaskManagerDeps) {
    this.records = new TaskRecords(deps)
    this.port = deps.sessions
    this.slots = new ModelSlots(deps.defaultConcurrency)
    this.ownerProcesses = ownerProcessViewFor(undefined, deps.ownerProcesses)
    this.#admissionHeld = (record) => deps.barrier.state(record.root_session_id).kind !== "open"
  }

  release(id: string) {
    this.#launchNext(this.slots.release(id))
  }

  /** foreground로 자식을 기다리는 작업의 slot을 내놓는다. 그 slot을 받은 대기 작업을 시작한다. */
  park(id: string): ParkedSlot | undefined {
    const parked = this.slots.park(id)
    this.#launchNext(parked?.next)
    return parked?.slot
  }

  #launchNext(next: TaskRecord | undefined) {
    if (next) void this.launch(this.records.get(next.task_id) ?? next)
  }

  finish(record: TaskRecord, outcome: Terminal) {
    const { store, hostPid, disposed } = this.records
    if (disposed.signal.aborted) return
    const id = record.task_id
    const timestamp = this.records.timestamp()
    let applied = false
    const result = store.mutate(id, (task) => {
      if (task.host_pid !== hostPid || isTerminalRecord(task) || task.notification.run_epoch !== record.notification.run_epoch) return task
      applied = true
      return { ...task, ...outcome, spawn_spec: undefined, updated_at: timestamp, terminal_at: timestamp }
    })
    if (!applied || !result) return
    // omo manager.ts `settleWaiters`: 끝난 자식의 이름을 푼다. 시작 실패도 여기로 온다. 이름을 등록하지 않는 workflow 노드는 `releaseTask`가 건너뛴다.
    this.names.releaseTask(result)
    this.records.settled.emit(id, result)
    this.records.residency.emit(result.parent_session_id)
    this.release(id)
  }

  async fold(record: TaskRecord, info?: WorkflowSessionInfo) {
    // 멈춘 노드는 세션 결과로 끝나지 않는다: 사용자 Stop이 끊은 실행의 `interrupted`는 멈춤의 일부이다. 취소는 `finish`로 끝낸다.
    if (this.stopping.has(record.task_id) || this.records.get(record.task_id)?.status === "paused") return
    if (!info) {
      this.finish(record, { status: "lost", error_message: `${sessionKind(record)} no longer exists` })
      this.records.forget(record.task_id)
      return
    }
    switch (info.outcome) {
      case "succeeded": {
        const text = await this.port.lastAssistantText(info.id)
        if (this.stopping.has(record.task_id)) return
        this.finish(record, text ? { status: "completed", final_response: text }
          : { status: "error", error_message: "child turn produced no assistant output" })
        return
      }
      case "failed": return this.finish(record, {
        status: "error", error_message: `${sessionKind(record)} execution failed: ${record.owner?.nodeId ?? record.task_id}`,
      })
      case "interrupted": return this.finish(record, { status: "interrupted", error_message: `${sessionKind(record)} interrupted` })
      // 실측(qa/workflow-observe.ts): 같은 프로세스에서는 wait가 끝나면 outcome이 정해져 있다. outcome이 없는 경우는 서버가
      // 실행 중에 꺼질 때뿐이다. 그 기록은 running으로 두고, 다시 시작한 뒤 `recoverDropped`가 다시 프롬프트한다.
      case undefined: return
      default: throw new Error(info.outcome satisfies never)
    }
  }

  async watch(record: TaskRecord, sessionID: string) {
    try {
      await this.port.wait(sessionID)
      if (!this.records.disposed.signal.aborted) await this.fold(record, await this.port.get(sessionID))
    } catch (error) {
      if (!(error instanceof Error)) throw error
      if (!this.stopping.has(record.task_id)) this.finish(record, { status: "error", error_message: error.message })
    }
  }

  /** `ticket`은 시작을 허락한 admission이다(`ownedStarter`). 그 ticket이 Resume의 credential로 들어왔으면 Resume 중에도 시작한다. */
  launch = (record: TaskRecord, ticket?: AdmissionTicket) => {
    const pending = this.start(record, ticket).finally(() => this.starting.delete(record.task_id))
    this.starting.set(record.task_id, pending)
    return pending
  }

  private async start(record: TaskRecord, ticket: AdmissionTicket | undefined) {
    const { owner, task_id: id, resolved_model: model, spawn_spec: spec } = record
    try {
      if (!spec || !record.agent_type) throw new Error("Missing task start spec")
      // workflow 노드는 parentID 없는 내부 세션이다. `task` 자식은 부모의 자식 세션이다(오너 결정 Q2).
      // 세션 제목: workflow 노드는 노드 이름이고, `task` 자식은 `task_summary`도 쓴다(omo에는 세션 제목이 없다).
      const placement = owner
        ? { title: record.description ?? record.name ?? id,
          metadata: { ...internalSessionMetadata("workflow"), runId: owner.runId, nodeId: owner.nodeId, taskId: id } }
        : { title: record.description ?? record.task_summary ?? record.name ?? id, parentID: record.parent_session_id, metadata: { taskId: id } }
      const sessionID = record.child_session_id ?? (await this.port.create({
        agent: record.agent_type,
        ...(model?.provider && model.model_id ? { model: { providerID: model.provider, id: model.model_id } } : {}),
        ...placement,
      })).id
      if (this.records.disposed.signal.aborted) return
      // 시작 중에 취소했다. `cancelTask`가 만든 세션을 알고 interrupt하도록, 프롬프트를 보내지 않고 세션 id만 기록한다.
      if (this.stopping.has(id)) {
        this.records.store.mutate(id, (task) => task.status !== "pending" ? task : { ...task, child_session_id: sessionID })
        return
      }
      // 사용자 Stop의 admission barrier는 workflow run만 막는다. run의 Resume이 다시 시작하는 노드와 달리 `task` 자식은 다시 시작할 곳이 없다.
      if (owner && (ticket === undefined ? this.#admissionHeld(record) : ticket.check().kind === "held")) {
        this.records.store.mutate(id, (task) => task.status !== "pending" ? task : { ...task, child_session_id: sessionID })
        this.held.add(id)
        return
      }
      const at = this.records.timestamp()
      const started = this.records.store.mutate(id, (task) => task.status !== "pending" ? task : {
        ...task, child_session_id: sessionID, updated_at: at, started_at: at, status: "running",
      })
      if (started?.status !== "running") return
      this.records.attach(id, sessionID)
      // 세션을 만드는 동안 `task_send`가 대기열에 넣은 메시지는 저장한 첫 프롬프트에 있다.
      await this.port.prompt({ sessionID, text: started.spawn_spec?.prompt ?? spec.prompt })
      if (this.records.disposed.signal.aborted) return
      this.records.children.emit(id, { type: "session.execution.started" })
      void this.watch(started, sessionID)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      this.finish(record, { status: "error", error_message: error.message })
      return error.message
    }
  }

  reopen(record: TaskRecord, self: boolean) {
    const at = this.records.timestamp()
    const epoch = record.notification.run_epoch + 1
    return this.records.store.mutate(record.task_id, (task) => {
      if (!isTerminalRecord(task) || task.notification.run_epoch !== record.notification.run_epoch) return task
      return {
        ...task, host_pid: this.records.hostPid, status: "running", started_at: at, updated_at: at,
        terminal_at: undefined, final_response: undefined, error_message: undefined,
        notification: { ...task.notification, run_epoch: epoch }, run_start_epoch: epoch,
        resumed_run_epoch: self ? epoch : undefined,
      }
    })
  }
}
