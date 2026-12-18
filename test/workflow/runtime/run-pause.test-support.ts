// 사용자 Stop/Resume 배선(`engine-run-pause.ts`, `session-holds.ts`)이 생긴 뒤 TaskManager와 DAG runtime 시험이 같이 쓰는 의존성이다.
import { AdmissionBarrier } from "../../../src/workflow/engine/pause/admission-barrier"
import { createEngineRunPause } from "../../../src/workflow/runtime/engine-run-pause"
import { SessionHolds, type SessionHoldChange } from "../../../src/workflow/runtime/session-holds"
import { createFakeServerContext } from "../../helpers/fake-context"

type PauseManager = Parameters<typeof createEngineRunPause>[0]["manager"]

export function sessionHolds(onChange: (sessionId: string, change: SessionHoldChange) => void = () => undefined) {
  return new SessionHolds(createFakeServerContext().context.storage, onChange, (error) => { throw error }, () => false)
}

export function pauseDeps() {
  return { barrier: new AdmissionBarrier(), holds: sessionHolds() }
}

/** 사용자 Stop을 하지 않는 시험의 가짜 TaskManager에 run-pause 메서드를 붙인다. 부르면 실패한다. */
export function withPauseMethods<T extends object>(manager: T) {
  const unused = async (): Promise<never> => { throw new Error("the run was not paused") }
  return Object.assign(manager, {
    pauseTask: unused, resumePausedTask: unused, holdTaskInput: unused, observeTaskHold: unused, resumeLostTask: unused,
    endLostPausedTask: () => false,
  })
}

export function runtimePause(stateDir: string, manager: PauseManager, base = pauseDeps()) {
  const runPause = createEngineRunPause({
    stateDir, barrier: base.barrier, manager,
    holds: { getPauseState: (id) => base.holds.getPauseState(id), fenceRun: (id, ref) => base.holds.fence(id, ref) },
  })
  return { ...base, runPause }
}
