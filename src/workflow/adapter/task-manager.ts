// omo packages/senpi-task/src/manager/manager.ts (oh-my-openagent 26b30fd7af)의 TaskManager 계약을 opencode 세션에 맞췄다.
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import type { OwnerResumeFence } from "../engine/manager/owner-resume"
import type { CancelOutcome, SendOutcome } from "../engine/steering"
import { notContinuableReason, oneShotPolicyDenial, sendNotFound, TASK_OUTPUT_SUGGESTION } from "../engine/steering/engine-policy"
import { resolveSendTarget, resolveTask } from "../engine/steering/scope-resolver"
import { ownedStarter, taskStarter } from "./admission"
import { Executions } from "./executions"
import { recoverDropped } from "./recovery"
import { createNodeRunPause } from "./run-pause"
import type { OpencodeTaskManager, OpencodeTaskManagerDeps } from "./types"

export function createOpencodeTaskManager(deps: OpencodeTaskManagerDeps): OpencodeTaskManager {
  const runs = new Executions(deps)
  const { records, slots, port } = runs
  const { findOwnedTasks, get, store } = records
  const refused = new Map<string, Promise<void>>()
  const cancelling = new Map<string, Promise<CancelOutcome>>()
  let fence: OwnerResumeFence | undefined
  const selfResumeStopPending = (id: string) => refused.has(id)

  const findTaskByChildSession = (sessionID: string) => store.list().records.findLast((record) => record.child_session_id === sessionID)

  async function ancestry(sessionID: string): Promise<{ readonly depth: number; readonly rootSessionId: string }> {
    const caller = findTaskByChildSession(sessionID)
    if (caller) return { depth: caller.depth, rootSessionId: caller.root_session_id }
    const parentID = (await port.get(sessionID))?.parentID
    if (parentID === undefined) return { depth: 0, rootSessionId: sessionID }
    const parent = await ancestry(parentID)
    return { depth: parent.depth + 1, rootSessionId: parent.rootSessionId }
  }

  async function interrupt(sessionID: string) {
    await port.interrupt(sessionID)
    await port.wait(sessionID)
  }

  const unsubscribe = port.subscribe((event) => {
    const { sessionID } = event
    const id = records.sessions.get(sessionID)
    if (id === undefined) return
    const task = get(id)
    if (!task || task.host_pid !== records.hostPid) return
    // senpi의 자식은 부모 run의 hold(`inherited_hold`)가 있는 동안 턴을 시작하지 않는다. opencode 노드 세션은 멈춘 뒤에도 실행이나 step을
    // 시작할 수 있다(실측 E102: 실행이 막 시작한 때의 interrupt는 실행을 멈추지 못했고 첫 step이 시작했다). 그래서 다시 interrupt한다.
    if ((event.type === "session.execution.started" || event.type === "session.step.started") && task.status === "paused") {
      void port.interrupt(sessionID).catch(deps.warn)
      return
    }
    if (event.type === "session.step.started") return
    records.children.emit(id, event)
    if (event.type === "session.deleted") {
      deps.holds.forget(sessionID)
      void runs.fold(task)
      return
    }
    if (event.type !== "session.execution.started" || !isTerminalRecord(task) || refused.has(id)) return
    const verdict = fence?.(task)
    if (verdict?.kind === "refuse") {
      const retire = verdict.disposition === "retire"
      const stop = interrupt(sessionID).then(() => {
        refused.delete(id)
        if (records.disposed.signal.aborted) return
        if (retire) manager.forget(id, { path: "end" })
        records.children.emit(id, { type: "task_self_resume_stop_confirmed" })
      })
      refused.set(id, stop)
      records.children.emit(id, { type: "task_self_resume_refused" })
      void stop.catch(() => records.children.emit(id, { type: "task_self_resume_stop_unconfirmed" }))
      // omo self-resumed-turn.ts `recordRefusal`: 기록이 실패해도 거부는 그대로이다.
      try {
        verdict.record?.()
      } catch (error) {
        void deps.warn(error)
      }
      return
    }
    // omo self-resumed-turn.ts: 다시 시작한 실행은 이미 일하고 있다. 모델 슬롯이 차 있으면 슬롯 없이 결과만 따라간다.
    const reserved = slots.reserve(task)
    const reopened = runs.reopen(task, true)
    if (!reopened) {
      if (reserved) runs.release(id)
      return
    }
    records.resumed.emit(id)
    records.children.emit(id, { type: "task_self_resumed" })
    void runs.watch(reopened, sessionID)
  })

  const { continueResumed, ...nodeRunPause } = createNodeRunPause(runs, { holds: deps.holds, barrier: deps.barrier, interrupt })
  const manager: OpencodeTaskManager = {
    ...nodeRunPause,
    startOwned: ownedStarter(deps, { store, slots, launch: runs.launch, findOwnedTasks, selfResumeStopPending, ancestry }),
    start: taskStarter(deps, { store, slots, names: runs.names, launch: runs.launch, findOwnedTasks, selfResumeStopPending, ancestry }),
    ancestry,
    lookup: records.lookup,
    findTaskByChildSession,
    concurrency: { park: (taskId) => runs.park(taskId), unpark: (slot, signal) => slots.unpark(slot, signal) },
    findOwnedTask: (owner) => findOwnedTasks(owner).at(-1),
    findOwnedTasks, get, selfResumeStopPending,
    // omo manager-helpers.ts `inSession`: 부모 또는 루트 세션의 자식이다.
    list: (scope) => store.list().records.filter((record) =>
      scope.scope === "all" || scope.session_id === record.parent_session_id || scope.session_id === record.root_session_id,
    ).map((record) => ({
      record,
      // 슬롯을 받은 작업도 세션을 만드는 동안에는 복구 엔진이 대기 중인 작업으로 본다.
      queue_position: record.status === "pending" && runs.starting.has(record.task_id) ? 0 : slots.position(record),
    })),
    waitFor: records.waitFor,
    subscribeChild: records.children.subscribe,
    subscribeSelfResumed: records.resumed.subscribe,
    getResidentHandle: (id) => records.handle(id, manager),
    residencyChanged: (parent) => new Promise<void>((resolve) => {
      const off = records.residency.subscribe(parent, () => { off(); resolve() })
    }),
    forget(id, options) {
      records.forget(id)
      runs.release(id)
      store.mutate(id, (task) => ({ ...task, residency_state: options.path === "end" ? "disposed" : "evicted" }))
    },
    registerOwnerResumeFence(check) {
      fence = check
      return () => { if (fence === check) fence = undefined }
    },
    async sendToTask(input): Promise<SendOutcome> {
      const found = resolveSendTarget(records.lookup, input.idOrName, input)
      if (!found) return sendNotFound(input.idOrName)
      const id = found.task_id
      // omo steering/engine.ts: one-shot 에이전트는 소유를 확인한 뒤, 다른 판정보다 먼저 모든 상태에서 거부한다.
      const oneShot = oneShotPolicyDenial(found)
      if (oneShot) return oneShot
      const denied = (reason: string, suggestion = TASK_OUTPUT_SUGGESTION) =>
        ({ kind: "not_continuable", task_id: id, reason, suggestion } as const)
      const noSession = () => denied(`Task ${id} has no resident session in this process.`)
      const stop = refused.get(id)
      if (stop) await stop
      if (runs.stopping.has(id)) return denied(`Task ${id} has a pending cancel and will not run again.`)
      const task = get(id)
      if (!task) return sendNotFound(input.idOrName)
      const verdict = fence?.(task)
      if (verdict?.kind === "refuse" && verdict.disposition === "retire") return denied(verdict.reason, verdict.remedy)
      const sessionID = task.child_session_id
      if (task.status === "pending" && task.spawn_spec) {
        // 슬롯을 기다리는 자식과, 슬롯을 받고 세션을 만드는 자식(`runs.starting`)은 아직 첫 프롬프트를 보내지 않았다. omo 설명처럼
        // 메시지를 대기열에 넣는다: 첫 프롬프트에 붙이고, `start`는 보낼 때 저장한 프롬프트를 읽는다. 만드는 중인 자식의 위치는 `list`처럼 0이다.
        const position = runs.starting.has(id) ? 0 : slots.position(task)
        if (position !== undefined) {
          store.mutate(id, (t) => !t.spawn_spec ? t : ({ ...t, spawn_spec: { ...t.spawn_spec, prompt: t.spawn_spec.prompt + "\n\n" + input.message } }))
          return { kind: "queued", task_id: id, queue_position: position }
        }
      }
      // omo `messageability`: 취소한 자식과 잃은 자식, 버린 자식은 다시 살리지 않는다.
      if (task.status === "cancelled" || task.status === "lost" || task.residency_state === "disposed" || task.residency_state === "evicted")
        return denied(notContinuableReason(task))
      if (!sessionID) return noSession()
      const revive = isTerminalRecord(task)
      if (revive && !slots.reserve(task)) return { kind: "capacity_deferred", task_id: id, reason: "Task capacity is full; retry explicitly." }
      const current = revive ? runs.reopen(task, false) : task
      if (!current) return denied("Task is gone")
      records.attach(id, sessionID)
      try {
        await port.prompt({ sessionID, text: input.message, delivery: "steer" })
      } catch (error) {
        if (!(error instanceof Error)) throw error
        // 프롬프트를 기다리는 동안 `task_cancel`이 기록을 끝냈을 수 있다. 지금 기록이 아직 이 revive의 epoch이고 running일 때만 되돌린다.
        // 끝난 기록(cancelled)은 그대로 둔다. 그 기록을 끝낸 쪽이 slot도 돌려주었다.
        if (revive && store.mutate(id, (t) => t.status === "running" && t.notification.run_epoch === current.notification.run_epoch ? task : t) === task) {
          runs.release(id)
        }
        if (!await port.get(sessionID)) {
          records.forget(id)
          return noSession()
        }
        return { kind: "unresponsive", task_id: id, retryable: true, reason: error.message }
      }
      if (!revive) return { kind: "steered", task_id: id, status: task.status, delivered: "steer" }
      void runs.watch(current, sessionID)
      return { kind: "revived", task_id: id, run_epoch: current.notification.run_epoch }
    },
    async cancelTask(idOrName, reason, options) {
      const task = resolveTask(records.lookup, idOrName, options?.caller)
      if (!task) return { kind: "not_found", reason: `No task found for "${idOrName}".` }
      const { task_id: id, status, notification: { run_epoch } } = task
      if (options?.expectedRunEpoch !== undefined && options.expectedRunEpoch !== run_epoch)
        return { kind: "stale", task_id: id, status, run_epoch, reason: "Task has moved on" }
      const pending = cancelling.get(id)
      if (pending) return pending
      const stop = refused.get(id)
      if (stop) await stop
      // omo steering/controls.ts의 끝난 자식 문장이다. opencode 자식 세션은 끝나면 놓아 줄 것이 없어서 `released`가 없다.
      if (isTerminalRecord(task)) {
        const reason = status === "cancelled" ? `Task ${id} is already cancelled.` : `Task ${id} is ${status}, not running.`
        return { kind: "noop", task_id: id, status, reason }
      }
      runs.stopping.add(id)
      const cancel = async (): Promise<CancelOutcome> => {
        const starting = runs.starting.get(id)
        if (starting) await starting
        const session = get(id)?.child_session_id
        if (session) await interrupt(session)
        runs.finish(task, { status: "cancelled", error_message: reason })
        if (session) deps.holds.dropInherited(session)
        return { kind: "cancelled", task_id: id, previous_status: status }
      }
      const answer = cancel().finally(() => { runs.stopping.delete(id); cancelling.delete(id) })
      cancelling.set(id, answer)
      return answer
    },
    recoverDropped: () => recoverDropped(runs, continueResumed, deps.resumeChildren),
    dispose() {
      unsubscribe()
      records.dispose()
    },
  }
  return manager
}
