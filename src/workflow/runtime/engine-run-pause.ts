// omo packages/omo-senpi/src/components/task/engine-run-pause.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// 바꾼 곳:
// - 이 플러그인에는 workpool이 없으므로 workpool 원천을 등록하지 않는다.
// - senpi는 엔진 runtime 문맥이 세션마다 하나이고 bridge가 그 세션의 hold 기록을 읽는다. opencode 서버의 플러그인은 모든 세션에 하나이다.
//   그래서 `bridgeFor`가 부모 세션마다 bridge 하나를 만들고, 그 bridge의 `getPauseState`는 그 세션의 hold 기록(`session-holds.ts`)을 읽는다.
// - 대기 중 작업의 모델 lane 기록(`manager.concurrency`)은 opencode 어댑터에 없으므로 `admission`은 언제나 비어 있다.
// - `cancel`: 어떤 원천에도 그 run이 없으면(끝난 run) 아무것도 하지 않는다. omo는 오류를 던진다. 그러나 `dag-runtime.ts`의 `cancel`은
//   run을 취소한 뒤에 `forgetRun`을 부르므로, 사용자 Stop이 남긴 run 단위 participant(`held_admission`)에서 언제나 그 오류가 났다.
//   그러면 부모의 run 울타리를 풀지 못했다.
import { TERMINAL_STATUSES } from "../engine/lifecycle/context"
import type { TaskManager } from "../engine/manager/manager-contract"
import type { TaskPauseMethods } from "../engine/manager/run-pause"
import type { TaskRecord } from "../engine/state"
import type { AdmissionBarrier } from "../engine/pause/admission-barrier"
import type { EnginePauseState, RunRef, RunPauseOwner } from "../engine/pause/ports"
import { PauseRegistry, type PauseParticipant } from "../engine/pause/registry"
import { RunPauseController, type RunPauseEffects } from "../engine/pause/run-controller"
import type { ResumeCredential } from "../engine/pause/admission-barrier"
import { EngineRunPauseBridge, type LostParticipantRecovery } from "./run-pause-bridge"

export type RunPauseSource = {
  refs(parentSessionId: string): readonly RunRef[]
  runRefForTask?(taskId: string): RunRef | undefined
  quiesce?(parentSessionId: string, pauseSeq: number): void | Promise<void>
  dispatchGuidance?(parentSessionId: string, pauseSeq: number, resumeId: string): Promise<void>
  install?(parentSessionId: string, pauseSeq: number, credential: ResumeCredential): Promise<void>
  released?(parentSessionId: string): void | Promise<void>
  cancel?(parentSessionId: string, runRef: RunRef): Promise<void>
}

/** 부모 세션 하나의 hold 기록이다. senpi 엔진 runtime 문맥의 `getPauseState`, `fenceRun`에 해당한다. */
export type SessionHoldPort = {
  getPauseState(sessionId: string): EnginePauseState | undefined
  fenceRun(sessionId: string, runRef: RunRef): void
  notifyResumeFailure?(sessionId: string, text: string): boolean
}

// A restore that failed while the task host was changing generations usually succeeds a little later.
const LOST_PARTICIPANT_RETRY_DELAYS_MS = [5_000, 30_000, 120_000] as const

const lostParticipantRecovery: LostParticipantRecovery = {
  delaysMs: LOST_PARTICIPANT_RETRY_DELAYS_MS,
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms).unref?.()
    }),
}

export function createEngineRunPause(ports: {
  readonly stateDir: string
  readonly barrier: AdmissionBarrier
  readonly manager: Pick<TaskManager, "get" | "list" | "cancelTask"> & TaskPauseMethods & {
    resumeHeldTask?(participant: PauseParticipant, credential: ResumeCredential): Promise<{ readonly kind: "resumed" }>
  }
  readonly holds: SessionHoldPort
  readonly resumeAdmission?: RunPauseEffects["resume"]
  readonly lostRecovery?: LostParticipantRecovery
}) {
  const registry = new PauseRegistry(ports.stateDir, ports.barrier)
  const sources = new Set<RunPauseSource>()
  const effects: RunPauseEffects = {
    snapshot(parentSessionId, admissions) {
      const records = ownedSubtree(
        ports.manager.list({ scope: "all" }).map((entry) => entry.record),
        parentSessionId,
      )
      const participants: PauseParticipant[] = records
        .filter((record) => record.status === "running" || record.status === "pending" || record.status === "paused")
        .map((record) => {
          const sourceRef = [...sources]
            .map((source) => source.runRefForTask?.(record.task_id))
            .find((ref) => ref !== undefined)
          const runRef: RunRef =
            sourceRef ??
            (record.owner !== undefined
              ? { kind: "dag", id: record.owner.runId }
              : { kind: "task", id: record.task_id })
          return {
            key: record.task_id,
            taskId: record.task_id,
            runRef,
            runEpoch: record.notification.run_epoch,
            kind: record.status === "pending" ? "held_admission" : runRef.kind === "dag" ? "dag_node" : "task",
            ...(record.owner === undefined ? {} : { nodeId: record.owner.nodeId }),
            state: "pending",
            at: record.updated_at,
          }
        })
      for (const admission of admissions) {
        if (participants.some((participant) => participant.key === admission.key)) continue
        participants.push({ ...admission, kind: "held_admission", state: "pending", at: new Date().toISOString() })
      }
      for (const source of sources)
        for (const runRef of source.refs(parentSessionId)) {
          const key = `run:${runRef.kind}:${runRef.id}`
          if (!participants.some((participant) => participant.key === key))
            participants.push({
              key,
              runRef,
              kind: "held_admission",
              state: "pending",
              at: new Date().toISOString(),
            })
        }
      return participants
    },
    async quiesce(parentSessionId, pauseSeq) {
      await Promise.all([...sources].map((source) => source.quiesce?.(parentSessionId, pauseSeq)))
    },
    async addFences(parentSessionId, _pauseSeq, runs) {
      for (const run of runs) ports.holds.fenceRun(parentSessionId, run)
    },
    async pause(participant, owner) {
      const record = participant.taskId === undefined ? undefined : ports.manager.get(participant.taskId)
      if (
        record === undefined ||
        record.notification.run_epoch !== participant.runEpoch ||
        (record.status !== "running" && record.status !== "paused")
      )
        return { kind: "settled" }
      if (ports.barrier.isCreating(owner.parentSessionId, record.task_id)) return { kind: "pending" }
      const ack = await ports.manager.pauseTask(record.task_id, owner)
      // Another parent owns this child's custody: it is not part of this run's pause.
      if ("refused" in ack) return { kind: "settled" }
      return { kind: "held", childSeq: ack.childSeq }
    },
    async dispatchGuidance(parentSessionId, pauseSeq, resumeId) {
      for (const source of sources) await source.dispatchGuidance?.(parentSessionId, pauseSeq, resumeId)
    },
    observeHold: async (participant, parentSessionId) =>
      participant.taskId === undefined ? undefined : ports.manager.observeTaskHold(participant.taskId, parentSessionId),
    isTerminal(participant) {
      const record = participant.taskId === undefined ? undefined : ports.manager.get(participant.taskId)
      return (
        record !== undefined &&
        record.notification.run_epoch === participant.runEpoch &&
        TERMINAL_STATUSES.has(record.status)
      )
    },
    async resume(participant, request, credential) {
      if (participant.key.startsWith("run:")) return { kind: "resumed" }
      // A queued admission has no engine to hold it: it is always re-admitted, lost or not.
      if (participant.kind === "held_admission") {
        if (credential === undefined) throw new Error("a queued admission resumes only inside a resume transaction")
        if (ports.resumeAdmission !== undefined) return ports.resumeAdmission(participant, request, credential)
        if (participant.runRef.kind === "task" || participant.runRef.kind === "dag") {
          if (ports.manager.resumeHeldTask !== undefined) return ports.manager.resumeHeldTask(participant, credential)
        }
        throw new Error("held admission resumption port is not configured")
      }
      // A retried owned_elsewhere child goes the same way: a later Resume may run with no transaction.
      if (
        (participant.state === "lost" || participant.state === "owned_elsewhere") &&
        participant.taskId !== undefined
      ) {
        const resumed = await ports.manager.resumeLostTask(participant.taskId, {
          ...request,
          ...(credential === undefined ? {} : { resumeCredential: credential }),
        })
        if ("notHeld" in resumed) return { kind: "settled" }
        if ("otherHoldLive" in resumed)
          return { kind: "held_by_user", childSeq: resumed.childSeq ?? request.childSeqCutoff ?? 0 }
        return { kind: "resumed", turnId: resumed.turnId }
      }
      if (credential === undefined) throw new Error("a paused child resumes only inside a resume transaction")
      const record = participant.taskId === undefined ? undefined : ports.manager.get(participant.taskId)
      if (
        record === undefined ||
        record.notification.run_epoch !== participant.runEpoch ||
        (record.status !== "running" && record.status !== "paused")
      )
        return { kind: "settled" }
      // Unpausing clears the run owner, so a running child at this epoch was already resumed by a
      // transaction the host died inside; resuming it again would fail and wedge the Resume.
      if (record.status === "running" && record.run_pause === undefined) return { kind: "resumed" }
      if (request.childSeqCutoff === undefined) throw new Error("child resume has no frozen cutoff")
      const resumed = await ports.manager.resumePausedTask(record.task_id, {
        ...request,
        childSeqCutoff: request.childSeqCutoff,
        resumeCredential: credential,
        ...(participant.admission === undefined ? {} : { allocation: participant.admission }),
      })
      if ("otherHoldLive" in resumed) {
        const childSeq = resumed.childSeq ?? participant.observedChildSeq
        if (childSeq === undefined) throw new Error("child hold has no sequence")
        return { kind: "held_by_user", childSeq }
      }
      return { kind: "resumed", turnId: resumed.turnId }
    },
    async install(parentSessionId, pauseSeq, credential) {
      for (const source of sources) await source.install?.(parentSessionId, pauseSeq, credential)
    },
    async acknowledgeInstalled(parentSessionId, pauseSeq, resumeId) {
      registry.markInstalled(parentSessionId, pauseSeq, resumeId)
    },
    async endLost(participant, reason) {
      if (participant.taskId === undefined || participant.kind === "held_admission") return false
      const record = ports.manager.get(participant.taskId)
      if (record?.notification.run_epoch !== participant.runEpoch) return true
      return ports.manager.endLostPausedTask(participant.taskId, reason)
    },
    async cancel(participant, parentSessionId) {
      if (participant.taskId !== undefined) {
        const record = ports.manager.get(participant.taskId)
        if (record?.notification.run_epoch === participant.runEpoch) await ports.manager.cancelTask(participant.taskId)
      } else {
        const source = [...sources].find((source) =>
          source
            .refs(parentSessionId)
            .some((ref) => ref.kind === participant.runRef.kind && ref.id === participant.runRef.id),
        )
        // 끝난 run은 원천의 `refs`에 없다. 취소할 것이 남지 않았다.
        if (source === undefined) return
        if (source.cancel === undefined) throw new Error("held run cancellation port is not configured")
        await source.cancel(parentSessionId, participant.runRef)
      }
    },
  }
  const controller = new RunPauseController(registry, effects)
  const bridges = new Map<string, EngineRunPauseBridge>()
  const bridgeFor = (parentSessionId: string): EngineRunPauseBridge => {
    const existing = bridges.get(parentSessionId)
    if (existing !== undefined) return existing
    const bridge = new EngineRunPauseBridge(
      controller,
      {
        getPauseState: () => ports.holds.getPauseState(parentSessionId),
        ...(ports.holds.notifyResumeFailure === undefined
          ? {}
          : { notifyResumeFailure: (sessionId: string, text: string) => ports.holds.notifyResumeFailure?.(sessionId, text) ?? false }),
      },
      async (parent) => {
        for (const source of sources) await source.released?.(parent)
      },
      ports.lostRecovery ?? lostParticipantRecovery,
    )
    bridges.set(parentSessionId, bridge)
    return bridge
  }
  return {
    registry,
    controller,
    bridgeFor,
    notePausedChild(record: TaskRecord, owner: RunPauseOwner, childSeq: number): void {
      const prior = registry.require(owner.parentSessionId).participants[record.task_id]
      registry.add(owner.parentSessionId, owner.parentPauseSeq, {
        ...prior,
        key: record.task_id,
        taskId: record.task_id,
        runRef: owner.runRef,
        runEpoch: record.notification.run_epoch,
        kind: owner.runRef.kind === "dag" ? "dag_node" : "task",
        state: "held",
        ackSeq: owner.parentPauseSeq,
        observedChildSeq: childSeq,
        at: record.updated_at,
      })
    },
    register(source: RunPauseSource): () => void {
      sources.add(source)
      return () => {
        sources.delete(source)
      }
    },
    // A cancelled run leaves the pause ledger: its participants are settled and dropped.
    async forgetRun(parentSessionId: string, runRef: RunRef): Promise<void> {
      if (registry.load(parentSessionId) !== undefined) await controller.cancel(parentSessionId, runRef)
    },
  }
}

export type EngineRunPause = ReturnType<typeof createEngineRunPause>

export function ownedSubtree(records: readonly TaskRecord[], parentSessionId: string): readonly TaskRecord[] {
  const sessions = new Set([parentSessionId])
  let added = true
  while (added) {
    added = false
    for (const record of records)
      if (
        sessions.has(record.parent_session_id) &&
        record.child_session_id !== undefined &&
        !sessions.has(record.child_session_id)
      ) {
        sessions.add(record.child_session_id)
        added = true
      }
  }
  return records
    .filter((record) => sessions.has(record.parent_session_id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.task_id.localeCompare(b.task_id))
}
