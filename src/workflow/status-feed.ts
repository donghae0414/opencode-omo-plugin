// TUI footer의 workflow 줄을 연결된 TUI에 보낸다. omo `dag-status-ui.ts`의 `scheduleSync`(250ms debounce)와 1초 갱신
// (`LIVE_REFRESH_MS`)과 같은 자리이다. omo 위젯은 TUI와 같은 프로세스에서 바로 그린다. opencode에서는 run이 서버에 있으므로
// 서버가 줄을 만들고 RPC 사건으로 보낸다.
// 바꾼 점(오너 결정): omo는 살아 있는 run이 있으면 언제나 1초마다 다시 그린다(경과 시간과 노드 활동 때문이다). footer는 그 둘을
// 그리지 않으므로, 머리 줄이 run 사건 없이 바뀔 수 있을 때(멈춘 run이 있음, snapshot을 읽지 못해 tracking 줄을 보임)만 1초마다
// 다시 계산한다. omo는 TUI 모드의 활성 세션 하나에서만 이 일을 한다(`render`가 UI가 없으면 `clearLiveRefresh`). 서버는 TUI의
// 화면을 모르므로, 최근 `FOLLOW_TTL_MS` 안에 `status` RPC를 부른 세션(TUI가 따라가는 세션)에서만 1초 갱신을 한다.
// TUI는 따라가는 동안 `status`를 주기적으로 다시 부른다(`src/tui/workflow-status.tsx`).
import type { Warn } from "../hooks"
import { WORKFLOW_FOLLOW_HEARTBEAT_MS } from "../rpc"
import { liveRunView, type DagStatusManager } from "./status-rows"

const DEBOUNCE_MS = 250
const LIVE_REFRESH_MS = 1_000
/** TUI의 `status` 재호출 간격의 3배이다. 한두 번 늦어도 따라가는 세션으로 본다. */
export const FOLLOW_TTL_MS = 3 * WORKFLOW_FOLLOW_HEARTBEAT_MS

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
  readonly now?: () => number
}

export function createWorkflowStatusFeed({ manager, publish, warn, timers = globalTimers, now = Date.now }: Deps) {
  const pending = new Map<string, TimerHandle>()
  const live = new Map<string, TimerHandle>()
  // 세션마다 마지막으로 보낸 줄이다. 빈 줄을 보내면 키를 지운다. 키가 없으면 빈 줄을 보낸 것과 같게 본다.
  const sent = new Map<string, string>()
  // 세션마다 마지막 `status` RPC 시각이다. 지난 값은 읽을 때 지운다.
  const followed = new Map<string, number>()
  let disposed = false

  const following = (sessionID: string): boolean => {
    const at = followed.get(sessionID)
    if (at === undefined) return false
    if (now() - at <= FOLLOW_TTL_MS) return true
    followed.delete(sessionID)
    return false
  }

  const flush = async (sessionID: string) => {
    const view = liveRunView(manager, sessionID)
    if (view.refresh && following(sessionID)) scheduleLiveRefresh(sessionID)
    // omo `render`의 `else clearLiveRefresh()`와 같다. 1초 timer의 콜백은 먼저 `live`를 지우므로 그 경로에서는 할 일이 없다.
    // debounce가 기다리는 동안 `status` RPC가 1초 갱신을 시작하고, 그 뒤 run이 1초 갱신이 필요 없게 바뀌면 여기서 멈춘다.
    else clearLiveRefresh(sessionID)
    const key = JSON.stringify(view.rows)
    if ((sent.get(sessionID) ?? "[]") === key) return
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
    /** `status` RPC의 답이다. 이 세션을 TUI가 따라가는 세션으로 적고, 줄이 1초 갱신을 원하면 시작한다. */
    rows(sessionID: string): string[] {
      const view = liveRunView(manager, sessionID)
      if (disposed) return view.rows
      followed.set(sessionID, now())
      if (view.refresh) scheduleLiveRefresh(sessionID)
      return view.rows
    },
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
      followed.clear()
    },
  }
}
