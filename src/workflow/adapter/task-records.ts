// omo packages/senpi-task/src/manager/manager-outcome.ts (oh-my-openagent 26b30fd7af)의 실행 세대별 결과 처리와 구독을 opencode 세션에 맞췄다.
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import type { ManagedChildHandle, ManagedChildListener } from "../engine/manager/child-handle"
import { ownedClaims } from "../engine/manager/owned-claims"
import type { TaskManager } from "../engine/manager/manager-contract"
import { parseTaskId, syncTaskIdFloor, type TaskRecord } from "../engine/state"
import { createTaskRecordStore } from "../engine/store/record-store"
import type { OpencodeTaskManagerDeps } from "./types"

function subscriptions<T>() {
  const groups = new Map<string, Set<(value: T) => void>>()
  function subscribe(key: string, listener: (value: T) => void) {
    const listeners = groups.get(key) ?? new Set()
    groups.set(key, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) groups.delete(key)
    }
  }
  function emit(key: string, value: T) {
    const listeners = groups.get(key)
    if (listeners) for (const notify of [...listeners]) notify(value)
  }
  return { subscribe, emit, clear: () => groups.clear() }
}

export class TaskRecords {
  readonly store
  readonly hostPid
  readonly children = subscriptions<Parameters<ManagedChildListener>[0]>()
  readonly resumed = subscriptions<void>()
  readonly residency = subscriptions<void>()
  readonly settled = subscriptions<TaskRecord>()
  readonly disposed = new AbortController()
  readonly resident = new Map<string, string>()
  readonly sessions = new Map<string, string>()
  readonly now: () => number

  constructor(deps: OpencodeTaskManagerDeps) {
    this.store = createTaskRecordStore({ project_dir: deps.stateDir, task: { state_dir: deps.stateDir } })
    this.hostPid = deps.hostPid ?? process.pid
    this.now = deps.now ?? Date.now
    const last = this.store.list().records.at(-1)
    if (last) syncTaskIdFloor(parseTaskId(last.task_id))
  }

  timestamp() { return new Date(this.now()).toISOString() }
  get = (id: string) => /^st_[0-9a-f]{8}$/.test(id) ? this.store.load(id) ?? undefined : undefined
  findOwnedTasks: TaskManager["findOwnedTasks"] = (scope) => ownedClaims(this.store.list().records, scope)
  resolve(idOrName: string, caller?: string) {
    const record = this.get(idOrName) ?? this.store.list().records.findLast((task) =>
      task.name === idOrName && (caller === undefined || task.parent_session_id === caller))
    return record && (caller === undefined || record.parent_session_id === caller) ? record : undefined
  }

  attach(id: string, sessionID: string) {
    this.resident.set(id, sessionID)
    this.sessions.set(sessionID, id)
  }

  forget(id: string) {
    const session = this.resident.get(id)
    if (session !== undefined) this.sessions.delete(session)
    this.resident.delete(id)
    const record = this.get(id)
    if (record) this.residency.emit(record.parent_session_id)
  }

  waitFor: TaskManager["waitFor"] = async (id, options) => {
    const signal = options?.signal ? AbortSignal.any([options.signal, this.disposed.signal]) : this.disposed.signal
    signal.throwIfAborted()
    const record = this.get(id)
    if (!record) throw new RangeError("Task record not found: " + id)
    if (isTerminalRecord(record)) return record
    return new Promise<TaskRecord>((resolve, reject) => {
      const cancel = () => { unsubscribe(); reject(signal.reason) }
      const unsubscribe = this.settled.subscribe(id, (task) => {
        signal.removeEventListener("abort", cancel)
        unsubscribe()
        resolve(task)
      })
      signal.addEventListener("abort", cancel, { once: true })
    })
  }

  handle(id: string, manager: TaskManager): ManagedChildHandle | undefined {
    const sessionId = this.resident.get(id)
    if (sessionId === undefined) return undefined
    const steer = async (message: string) => {
      const answer = await manager.sendToTask({ idOrName: id, message })
      if (answer.kind !== "revived" && answer.kind !== "steered" && answer.kind !== "queued")
        throw new Error("Task message failed: " + answer.kind)
    }
    return {
      task_id: id, sessionId, pid: undefined, steer, followUp: steer,
      abort: async () => { await manager.cancelTask(id) },
      dispose: async () => { manager.forget(id, { path: "end" }) },
      subscribe: (listener) => this.children.subscribe(id, listener),
      onSelfResumed: (listener) => this.resumed.subscribe(id, listener),
      lastAssistantText: () => this.get(id)?.final_response,
      waitForOutcome: async () => {
        const result = await this.waitFor(id)
        switch (result.status) {
          case "completed": return { status: "completed", finalResponse: result.final_response ?? "" }
          case "cancelled": return { status: "cancelled" }
          case "interrupted": return { status: "interrupted", message: result.error_message }
          case "error": case "lost": return { status: "error", failure: { message: result.error_message } }
          case "pending": case "running": case "paused": throw new Error("Task did not settle: " + id)
          default: throw new Error(result.status satisfies never)
        }
      },
    }
  }

  dispose() {
    this.disposed.abort()
    this.resident.clear()
    this.sessions.clear()
    this.residency.clear()
    this.children.clear()
    this.resumed.clear()
    this.settled.clear()
  }
}
