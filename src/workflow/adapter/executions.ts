// omo packages/senpi-task/src/manager/manager-outcome.ts (oh-my-openagent 26b30fd7af)의 시작과 결과 처리을 opencode 세션에 맞췄다.
import { internalSessionMetadata } from "../../internal-session"
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import type { TaskRecord } from "../engine/state"
import { ModelSlots } from "./admission"
import { TaskRecords } from "./task-records"
import type { OpencodeTaskManagerDeps, WorkflowSessionInfo, WorkflowSessionPort } from "./types"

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
  readonly starting = new Map<string, Promise<string | undefined>>()

  constructor(deps: OpencodeTaskManagerDeps) {
    this.records = new TaskRecords(deps)
    this.port = deps.sessions
    this.slots = new ModelSlots(deps.defaultConcurrency)
  }

  release(id: string) {
    const next = this.slots.release(id)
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
    this.records.settled.emit(id, result)
    this.records.residency.emit(result.parent_session_id)
    this.release(id)
  }

  async fold(record: TaskRecord, info?: WorkflowSessionInfo) {
    if (this.stopping.has(record.task_id)) return
    if (!info) {
      this.finish(record, { status: "lost", error_message: "Node session no longer exists" })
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
      case "failed": return this.finish(record, { status: "error", error_message: "Node session execution failed: " + record.owner?.nodeId })
      case "interrupted": return this.finish(record, { status: "interrupted", error_message: "Node session interrupted" })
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

  launch = (record: TaskRecord) => {
    const pending = this.start(record).finally(() => this.starting.delete(record.task_id))
    this.starting.set(record.task_id, pending)
    return pending
  }

  private async start(record: TaskRecord) {
    const { owner, task_id: id, resolved_model: model, spawn_spec: spec } = record
    try {
      if (!owner || !spec || !record.agent_type) throw new Error("Missing workflow start spec")
      const sessionID = record.child_session_id ?? (await this.port.create({
        agent: record.agent_type,
        title: record.description ?? record.name ?? owner.nodeId,
        ...(model?.provider && model.model_id ? { model: { providerID: model.provider, id: model.model_id } } : {}),
        metadata: { ...internalSessionMetadata("workflow"), runId: owner.runId, nodeId: owner.nodeId, taskId: id },
      })).id
      if (this.records.disposed.signal.aborted || this.stopping.has(id)) return
      const at = this.records.timestamp()
      const started = this.records.store.mutate(id, (task) => task.status !== "pending" ? task : {
        ...task, child_session_id: sessionID, updated_at: at, started_at: at, status: "running",
      })
      if (started?.status !== "running") return
      this.records.attach(id, sessionID)
      await this.port.prompt({ sessionID, text: spec.prompt })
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
