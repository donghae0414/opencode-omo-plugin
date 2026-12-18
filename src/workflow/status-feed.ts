// TUI footer의 workflow 줄을 연결된 TUI에 보낸다. omo `dag-status-ui.ts`의 `scheduleSync`(250ms debounce)와 같은 자리이다.
// omo 위젯은 TUI와 같은 프로세스에서 바로 그린다. opencode에서는 run이 서버에 있으므로 서버가 줄을 만들고 RPC 사건으로 보낸다.
import type { Warn } from "../hooks"
import { liveRunRows, type DagStatusManager } from "./status-rows"

const DEBOUNCE_MS = 250

type Deps = {
  readonly manager: DagStatusManager
  readonly publish: (sessionID: string, rows: string[]) => Promise<void>
  readonly warn: Warn
}

export function createWorkflowStatusFeed({ manager, publish, warn }: Deps) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const sent = new Map<string, string>()

  const rows = (sessionID: string): string[] => liveRunRows(manager, sessionID)

  const flush = async (sessionID: string) => {
    const current = rows(sessionID)
    const key = JSON.stringify(current)
    if (sent.get(sessionID) === key) return
    sent.set(sessionID, key)
    await publish(sessionID, current)
  }

  return {
    rows,
    changed(sessionID: string) {
      clearTimeout(timers.get(sessionID))
      timers.set(sessionID, setTimeout(() => {
        timers.delete(sessionID)
        void flush(sessionID).catch(warn)
      }, DEBOUNCE_MS))
    },
    dispose() {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      sent.clear()
    },
  }
}
