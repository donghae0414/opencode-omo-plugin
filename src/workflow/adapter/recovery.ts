// omo packages/senpi-task/src/dag/recovery.ts (oh-my-openagent 26b30fd7af)의 재연결 전에 끊긴 opencode 실행을 복구한다.
import { defaultSignaller } from "../engine/lifecycle/context"
import { observeRecordOwners, recordOwnerAlive } from "../engine/lifecycle/owner-process"
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import type { TaskRecord } from "../engine/state"
import { sessionKind, type Executions } from "./executions"

/**
 * workflow 노드와 `task` 자식을 같이 복구한다. `resumeChildren`은 omo `task.resume_children`이다. 꺼져 있으면 omo처럼 끊긴 `task` 자식을
 * 다시 돌리지 않고 끝낸다. 아직 시작하지 않은(대기 중인) 자식과 workflow 노드는 그대로 이어 간다.
 */
export async function recoverDropped(runs: Executions, continueResumed: (record: TaskRecord) => Promise<void>, resumeChildren: boolean) {
  const { records, port, slots } = runs
  const { store, hostPid } = records
  const view = runs.ownerProcesses
  const tasks = store.list().records.filter((task) => task.execution_mode === "opencode" && (task.owner === undefined || task.owner.kind === "dag"))
  await observeRecordOwners(view, tasks, hostPid)
  const ownedElsewhere = (task: (typeof tasks)[number]) => task.host_pid !== hostPid && recordOwnerAlive(defaultSignaller.isAlive, view, task)
  // 멈춘 노드는 대기 작업보다 먼저 slot을 받는다. Resume(`run-pause.ts`)은 slot을 받은 뒤에 이어 간다. omo는 Resume이 원래
  // 순번(`ResumeAllocation.sequence`)으로 다시 줄을 선다. 이 어댑터의 대기열에는 순번이 없으므로 여기서 먼저 잡는다.
  for (const task of tasks) if (task.status === "paused" && !ownedElsewhere(task)) slots.reserve(task)
  // Resume이 hold를 푼 뒤 slot을 받기 전에 끝난 노드는 기록이 `paused`이다. 그 run은 이미 Resume했으므로 slot을 받으면 이어 간다.
  for (const task of tasks) if (task.status === "paused" && !ownedElsewhere(task)) await continueResumed(task)
  for (const task of tasks) {
    const id = task.task_id
    if (records.disposed.signal.aborted) return
    if (records.resident.has(id) || slots.position(task) !== undefined || runs.starting.has(id)) continue
    // 관찰은 그 판정에만 증거이다(`owner-process.ts`). 앞 노드의 세션 조회와 fold를 기다린 뒤이므로 omo `restorePausedChild`처럼
    // 판정 바로 앞에서 이 기록만 다시 관찰한다.
    await observeRecordOwners(view, [task], hostPid)
    if (ownedElsewhere(task)) continue
    if (task.residency_state === "disposed" || task.status === "paused") continue
    const claimed = store.mutate(id, (fresh) => {
      if (fresh.host_pid !== task.host_pid || fresh.notification.run_epoch !== task.notification.run_epoch) return fresh
      return fresh.host_pid === hostPid ? fresh : { ...fresh, host_pid: hostPid, host_claim: undefined }
    })
    if (claimed?.host_pid !== hostPid) continue
    const sessionID = claimed.child_session_id
    if (isTerminalRecord(claimed)) {
      if (sessionID) records.attach(id, sessionID)
      continue
    }
    if (sessionID) {
      const info = await port.get(sessionID)
      if (!info) {
        runs.finish(claimed, { status: "lost", error_message: `${sessionKind(claimed)} no longer exists` })
        continue
      }
      const { busy, idle } = info.time
      if (idle !== undefined && (busy === undefined || idle >= busy) && info.outcome) {
        records.attach(id, sessionID)
        await runs.fold(claimed, info)
        continue
      }
    }
    if (!resumeChildren && claimed.owner === undefined && sessionID) {
      runs.finish(claimed, { status: "interrupted", error_message: `${sessionKind(claimed)} interrupted` })
      continue
    }
    // 엔진은 대기열에 있거나 이 프로세스가 관찰하는 작업만 다시 연결한다.
    const pending = store.mutate(id, (record) => ({
      ...record, status: "pending",
      spawn_spec: record.status === "pending" || !sessionID ? record.spawn_spec : {
        version: 1, cwd: store.stateDir, prompt: "Continue the interrupted task from where you left off.",
      },
    }))
    if (!pending) continue
    // 기존 세션은 launch가 프롬프트 전에 연결한다. 프롬프트는 플러그인 등록이 끝나야 진행한다.
    if (slots.reserve(pending)) void runs.launch(pending)
    else slots.enqueue(pending)
  }
}
