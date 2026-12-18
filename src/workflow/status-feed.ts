// TUI footer의 workflow 줄을 연결된 TUI에 보낸다. omo `dag-status-ui.ts`의 `scheduleSync`(250ms debounce)와 1초 갱신
// (`LIVE_REFRESH_MS`)과 같은 자리이다. omo 위젯은 TUI와 같은 프로세스에서 바로 그린다. opencode에서는 run이 서버에 있으므로
// 서버가 줄을 만들고 RPC 사건으로 보낸다.
// 바꾼 점(오너 결정): omo는 살아 있는 run이 있으면 언제나 1초마다 다시 그린다(경과 시간과 노드 활동 때문이다). footer는 그 둘을
// 그리지 않으므로, 머리 줄이 run 사건 없이 바뀔 수 있는 run(멈춘 run, stop owed인 run)이 있는 동안만 1초마다 다시 계산한다.
import type { Warn } from "../hooks"
import { liveRunView, type DagStatusManager } from "./status-rows"

const DEBOUNCE_MS = 250
const LIVE_REFRESH_MS = 1_000

type TimerHandle = ReturnType<typeof setTimeout> | number

/** 시험에서 debounce와 1초 갱신을 정해진 순서로 돌리기 위한 timer 자리이다(omo `DagStatusUiTimers`). */
export interface WorkflowStatusTimers {
  set(callback: () => void, ms: number): TimerHandle
  clear(handle: TimerHandle): void
}

const globalTimers: WorkflowStatusTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle),
}

type Deps = {
  readonly manager: DagStatusManager
  readonly publish: (sessionID: string, rows: string[]) => Promise<void>
  readonly warn: Warn
  readonly timers?: WorkflowStatusTimers
}

export function createWorkflowStatusFeed({ manager, publish, warn, timers = globalTimers }: Deps) {
  const pending = new Map<string, TimerHandle>()
  const live = new Map<string, TimerHandle>()
  // 세션마다 마지막으로 보낸 줄이다. 빈 줄을 보내면 키를 지운다. 다음 run의 첫 줄은 어차피 다른 값이다.
  const sent = new Map<string, string>()
  let disposed = false

  const flush = async (sessionID: string) => {
    const view = liveRunView(manager, sessionID)
    if (view.refresh) scheduleLiveRefresh(sessionID)
    else clearLiveRefresh(sessionID)
    const key = JSON.stringify(view.rows)
    if (sent.get(sessionID) === key) return
    if (view.rows.length === 0) sent.delete(sessionID)
    else sent.set(sessionID, key)
    await publish(sessionID, view.rows)
  }

  const run = (sessionID: string) => {
    if (!disposed) void flush(sessionID).catch(warn)
  }

  function scheduleLiveRefresh(sessionID: string) {
    if (live.has(sessionID)) return
    live.set(sessionID, timers.set(() => {
      live.delete(sessionID)
      run(sessionID)
    }, LIVE_REFRESH_MS))
  }

  function clearLiveRefresh(sessionID: string) {
    const handle = live.get(sessionID)
    if (handle === undefined) return
    timers.clear(handle)
    live.delete(sessionID)
  }

  return {
    rows: (sessionID: string): string[] => liveRunView(manager, sessionID).rows,
    changed(sessionID: string) {
      if (disposed) return
      // 1초 갱신이 이미 돌면 그 timer가 이 변경도 그린다. omo `scheduleSync`처럼 두 번째 timer를 쌓지 않는다.
      if (live.has(sessionID)) return
      const previous = pending.get(sessionID)
      if (previous !== undefined) timers.clear(previous)
      pending.set(sessionID, timers.set(() => {
        pending.delete(sessionID)
        run(sessionID)
      }, DEBOUNCE_MS))
    },
    dispose() {
      disposed = true
      for (const handle of [...pending.values(), ...live.values()]) timers.clear(handle)
      pending.clear()
      live.clear()
      sent.clear()
    },
  }
}
