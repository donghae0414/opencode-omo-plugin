// omo packages/senpi-task/src/manager/run-pause.ts (oh-my-openagent 26b30fd7af)의 `createTaskRunPause`를 opencode 노드 세션에 맞췄다.
// senpi는 자식 엔진이 스스로 턴을 멈추고(`pauseForRun`) 다시 이어 간다(`resumeForRun`). opencode에는 그 짝이 없으므로 플러그인이 한다:
// - 멈춤: 노드 세션에 부모 run의 hold(`inherited_hold`)를 걸고, 기록을 `paused`로 쓴 뒤 세션 실행을 interrupt한다.
//   기록이 `paused`이므로 끊긴 실행의 결과(`interrupted`)는 노드를 끝내지 않는다(`Executions.fold`). 멈춘 노드가 다시 실행을 시작하면
//   어댑터가 다시 interrupt한다(`task-manager.ts`).
// - 재개: hold를 푼다. omo `resumePausedTask`처럼 기록은 모델 slot을 받을 때까지 `paused`로 두고(omo `ResumeCapacity.acquire` 뒤의
//   `unpause`), slot을 받으면 `running`으로 바꾼 뒤에 이어 가라는 프롬프트를 보내고 다시 지켜본다. 노드가 foreground `task`로 slot을
//   내놓은 동안 멈췄으면 그 slot은 버려졌으므로 대기열 끝에서 차례를 기다린다. 다시 멈추거나 취소하면 기다림을 그만둔다.
//   맡긴 guidance는 그 프롬프트 뒤에 붙인다. slot을 받기 전에 프로세스가 끝나면 기록은 `paused`이고 노드 세션에는 hold가
//   없다. 그 run은 이미 Resume했으므로 재시작 복구(`recovery.ts`)가 `continueResumed`로 같은 기다림을 다시 시작한다.
//   omo는 Resume 트랜잭션 안에서 slot을 기다린다. omo는 멈춘 자식의 slot을 park하고(`settle-paused.ts`) participant를 lane
//   순번으로 이어 가므로(`registry.orderedAdmissions`) 같은 Resume의 다른 노드를 기다리지 않는다. 이 어댑터에는 그 lane 기록이 없어
//   멈춘 노드가 slot을 갖고 있다. 그래서 트랜잭션 안에서 기다리면, 아직 이어 가지 않은 다른 노드가 그 slot을 갖고 있을 때 교착한다
//   (실측 E122 첫 구현). 그래서 프롬프트만 기다리고 트랜잭션은 기다리지 않는다.
// 노드 세션은 서버에 남으므로 omo의 재생성(`restorePausedChild`)은 필요 없다. 다른 프로세스의 기록은 그 프로세스가 끝났을 때만 가져온다.
import { defaultSignaller } from "../engine/lifecycle/context"
import { observeRecordOwners, ownerProcessViewFor, recordOwnerAlive } from "../engine/lifecycle/owner-process"
import { savedRunOwner } from "../engine/manager/paused-restore"
import {
  RunPauseAdmissionHeld,
  type LostResumeRequest,
  type LostResumeResult,
  type ResumeTaskRequest,
  type ResumeTaskResult,
  type TaskPauseMethods,
} from "../engine/manager/run-pause"
import type { AdmissionBarrier, ResumeCredential } from "../engine/pause/admission-barrier"
import { NativeResumeRefusedError } from "../engine/pause/native-child-pause"
import type { EngineInheritReceipt, RunPauseOwner } from "../engine/pause/ports"
import type { PauseParticipant } from "../engine/pause/registry"
import type { TaskRecord } from "../engine/state"
import type { SessionHolds } from "../runtime/session-holds"
import type { Executions } from "./executions"

/** 사용자 Resume이 멈춘 노드 세션에 보내는 프롬프트이다. 서버 재시작 뒤 끊긴 노드를 이을 때(`recovery.ts`)와 같은 문장이다. */
export const RESUME_NODE_PROMPT = "Continue the interrupted task from where you left off."

export type NodeRunPause = TaskPauseMethods & {
  resumeHeldTask(participant: PauseParticipant, credential: ResumeCredential): Promise<{ readonly kind: "resumed" }>
}

export function createNodeRunPause(runs: Executions, ports: {
  readonly holds: SessionHolds
  readonly barrier: AdmissionBarrier
  interrupt(sessionID: string): Promise<void>
}): NodeRunPause & { continueResumed(record: TaskRecord): Promise<void> } {
  const { records, port } = runs
  const { store, hostPid } = records
  const resumed = new Map<string, { readonly resumeId: string; readonly result: ResumeTaskResult }>()
  /** slot을 기다리는 Resume이다. 다시 멈추면 그 기다림을 중단한다(omo `attempts`). */
  const attempts = new Map<string, AbortController>()

  // slot을 받은 뒤에 기록을 `running`으로 바꾸고 노드에 이어 가라는 프롬프트를 보낸다. 못 받았거나(다시 멈춤, 취소) 그동안 기록이
  // 바뀌었으면 보내지 않는다. slot을 받은 뒤에 다시 멈췄으면 노드는 slot을 가진 채 멈춘다(다음 Resume이 바로 이어 감).
  async function promptWhenSlotted(record: TaskRecord, sessionID: string, attempt: AbortController) {
    try {
      if (!await runs.slots.acquire(record, attempt.signal) || attempt.signal.aborted) return
      const at = records.timestamp()
      const running = store.mutate(record.task_id, (fresh) => {
        if (fresh.status !== "paused" || fresh.notification.run_epoch !== record.notification.run_epoch) return fresh
        const { run_pause: _resumed, ...unpaused } = fresh
        return { ...unpaused, status: "running", updated_at: at }
      })
      if (running?.status !== "running") return
      await port.prompt({ sessionID, text: [RESUME_NODE_PROMPT, ...ports.holds.takeInputs(sessionID)].join("\n\n") })
      void runs.watch(running, sessionID)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      runs.finish(record, { status: "error", error_message: error.message })
    } finally {
      if (attempts.get(record.task_id) === attempt) attempts.delete(record.task_id)
    }
  }

  function awaitSlot(record: TaskRecord, sessionID: string) {
    const attempt = new AbortController()
    attempts.get(record.task_id)?.abort()
    attempts.set(record.task_id, attempt)
    void promptWhenSlotted(record, sessionID, attempt)
  }

  // Resume이 hold를 푼 뒤 slot을 받기 전에 이전 프로세스가 끝난 노드이다. 사용자 Stop으로 멈춘 노드는 그대로 둔다. 그 노드는 세션에
  // run의 hold가 있고, run의 부모 세션도 복원한 Stop으로 멈췄다. Resume은 둘 다 푼다(부모는 사람의 입력이, 노드는 run의 Resume이).
  async function continueResumed(record: TaskRecord): Promise<void> {
    const sessionID = record.child_session_id
    const owner = savedRunOwner(record)
    if (record.status !== "paused" || sessionID === undefined || owner === undefined) return
    if (ports.holds.inheritedOwner(sessionID) !== undefined || ports.holds.isHeld(owner.parentSessionId)) return
    awaitSlot(await claim(record), sessionID)
  }

  function load(taskId: string): TaskRecord {
    const record = records.get(taskId)
    if (record === undefined) throw new Error(`paused child ${taskId} has no record`)
    return record
  }

  // 소유자를 기록에 둔다. 다시 시작한 호스트가 이 run 아래에서 그 자식을 다시 멈추게 한다.
  function remember(taskId: string, owner: RunPauseOwner): void {
    store.mutate(taskId, (fresh) => ({
      ...fresh,
      run_pause: { parent_session_id: owner.parentSessionId, parent_pause_seq: owner.parentPauseSeq, run_ref: owner.runRef },
    }))
  }

  // 다른 프로세스가 아직 살아서 이 노드를 돌리면 여기서 멈추지 않는다(#12349). omo `pauseTask`의 `ownedByLiveHost`처럼 pid만 본다.
  const ownedByLiveHost = (record: TaskRecord) =>
    record.host_pid !== undefined && record.host_pid !== hostPid && defaultSignaller.isAlive(record.host_pid)

  // 이 프로세스가 노드 세션의 사건을 받도록 기록을 가져온다. 이전 호스트가 살아 있으면 가져오지 않는다.
  // omo `restorePausedChild`처럼 재시작 복구(`recovery.ts`)와 같은 판정(pid + 시작 도장, `recordOwnerAlive`)을 쓴다. 그래서
  // 이전 호스트의 pid를 다른 프로세스가 다시 받았으면(예: 기계 재부팅 뒤) 이전 호스트는 끝난 것으로 본다.
  async function claim(record: TaskRecord): Promise<TaskRecord> {
    const view = ownerProcessViewFor(undefined, undefined)
    await observeRecordOwners(view, [record], hostPid)
    if (record.host_pid !== hostPid && recordOwnerAlive(defaultSignaller.isAlive, view, record)) throw new Error(`paused child ${record.task_id} is held by live host ${record.host_pid}`)
    const claimed = record.host_pid === hostPid ? record : store.mutate(record.task_id, (fresh) =>
      fresh.host_pid !== record.host_pid ? fresh : { ...fresh, host_pid: hostPid, host_claim: undefined })
    if (claimed?.host_pid !== hostPid) throw new Error(`paused child ${record.task_id} changed before its claim`)
    if (claimed.child_session_id !== undefined) records.attach(claimed.task_id, claimed.child_session_id)
    return claimed
  }

  async function pauseTask(taskId: string, owner: RunPauseOwner): Promise<EngineInheritReceipt> {
    const record = load(taskId)
    if (record.status !== "running" && record.status !== "paused") throw new Error(`cannot pause ${record.status} task`)
    if (ownedByLiveHost(record)) return { refused: "owned_elsewhere" }
    const sessionID = record.child_session_id
    if (sessionID === undefined) throw new Error(`running child ${taskId} has no session`)
    const ack = ports.holds.inherit(sessionID, owner)
    if ("refused" in ack) return ack
    const at = records.timestamp()
    const paused = store.mutate(taskId, (fresh) =>
      fresh.status !== "running" || fresh.notification.run_epoch !== record.notification.run_epoch
        ? fresh
        : { ...fresh, status: "paused", updated_at: at })
    if (paused?.status !== "paused") throw new Error(`child ${taskId} changed while pausing`)
    remember(taskId, owner)
    resumed.delete(taskId)
    attempts.get(taskId)?.abort()
    if (record.status === "running") await ports.interrupt(sessionID)
    return ack
  }

  async function resumePausedTask(taskId: string, request: ResumeTaskRequest): Promise<ResumeTaskResult> {
    const previous = resumed.get(taskId)
    if (previous?.resumeId === request.resumeId) return previous.result
    const record = load(taskId)
    if (record.status !== "paused") throw new Error(`cannot resume ${record.status} task`)
    const entered = ports.barrier.enter(
      record.root_session_id ?? record.parent_session_id,
      { key: taskId, runRef: request.runRef },
      request.resumeCredential,
    )
    if (entered.kind === "held") throw new RunPauseAdmissionHeld()
    try {
      const claimed = await claim(record)
      const sessionID = claimed.child_session_id
      if (sessionID === undefined) throw new Error(`paused child ${taskId} has no session`)
      const released = ports.holds.releaseInherited(sessionID, { ...request })
      if (!released.released) throw new NativeResumeRefusedError(taskId, released.reason)
      if (released.otherHoldLive) return { otherHoldLive: true, childSeq: ports.holds.getPauseState(sessionID).pauseSeq }
      if (entered.ticket.check().kind === "held") throw new RunPauseAdmissionHeld()
      awaitSlot(claimed, sessionID)
      const receipt = { turnId: `${taskId}:${request.resumeId}` }
      resumed.set(taskId, { resumeId: request.resumeId, result: receipt })
      return receipt
    } finally {
      entered.ticket.leave()
    }
  }

  async function observeTaskHold(taskId: string, parentSessionId: string) {
    const sessionID = records.get(taskId)?.child_session_id
    return sessionID === undefined ? undefined : ports.holds.observe(sessionID, parentSessionId)
  }

  // run이 잃은 것으로 적은 자식도 hold 기록에는 아직 멈춘 채일 수 있다(hold를 건 뒤 멈춤이 실패한 경우).
  // 지금 기록이 알려 주는 순번 한계로 푼다.
  async function resumeLostTask(taskId: string, request: LostResumeRequest): Promise<LostResumeResult> {
    const record = load(taskId)
    if (record.status !== "running" && record.status !== "paused") return { notHeld: true }
    let cutoff = request.childSeqCutoff
    if (cutoff === undefined) {
      const observed = await observeTaskHold(taskId, request.parentSessionId)
      if (observed?.held !== true) return { notHeld: true }
      cutoff = observed.childSeq
    }
    const sessionID = record.child_session_id
    // Resume이 hold를 풀고 slot을 기다리는 노드는 기록이 `paused`이지만 이미 이어 가는 중이다. 아래에서 `notHeld`가 된다.
    if (record.status === "paused" && sessionID !== undefined && ports.holds.inheritedOwner(sessionID) !== undefined)
      return resumePausedTask(taskId, { ...request, childSeqCutoff: cutoff })
    if (sessionID === undefined) return { notHeld: true }
    const released = ports.holds.releaseInherited(sessionID, { ...request, childSeqCutoff: cutoff })
    if (!released.released) return { notHeld: true }
    if (released.otherHoldLive) return { otherHoldLive: true, childSeq: ports.holds.getPauseState(sessionID).pauseSeq }
    return { turnId: `${taskId}:${request.resumeId}` }
  }

  async function holdTaskInput(taskId: string, input: { readonly inputId: string; readonly revision: number; readonly text: string }) {
    const record = load(taskId)
    if (record.status !== "paused") throw new Error(`cannot hold input for ${record.status} task`)
    const owner = savedRunOwner(record)
    if (owner === undefined) throw new Error(`paused child ${taskId} has no recorded run owner`)
    const sessionID = record.child_session_id
    if (sessionID === undefined) throw new Error(`paused child ${taskId} has no session`)
    return ports.holds.holdInput(sessionID, owner.parentSessionId, input)
  }

  // run의 Resume이 닿지 못했고 살아 있는 세션도 없는 멈춘 자식이다. 그 run은 오류로 끝난다.
  function endLostPausedTask(taskId: string, reason: string): boolean {
    if (records.resident.has(taskId)) return false
    let ended = false
    const at = records.timestamp()
    store.mutate(taskId, (fresh) => {
      if (fresh.status !== "paused") return fresh
      const { run_pause: _ended, ...unpaused } = fresh
      ended = true
      return {
        ...unpaused,
        status: "error",
        error_message: `The run's Resume could not restore this paused child (${reason}), so its run ended. Its transcript is kept for task_output.`,
        updated_at: at,
        terminal_at: at,
      }
    })
    if (ended) runs.release(taskId)
    return ended
  }

  // 사용자 Stop 동안 시작을 미룬 노드이다(`Executions.launch`). Resume이 다시 시작한다. 대기열에 남은 노드는 그대로 둔다.
  async function resumeHeldTask(participant: PauseParticipant): Promise<{ readonly kind: "resumed" }> {
    const record = participant.taskId === undefined ? undefined : records.get(participant.taskId)
    if (record !== undefined && runs.held.delete(record.task_id)) void runs.launch(record)
    return { kind: "resumed" }
  }

  return { pauseTask, resumePausedTask, holdTaskInput, observeTaskHold, resumeLostTask, endLostPausedTask, resumeHeldTask, continueResumed }
}
