// omo packages/senpi-task/src/lifecycle/context.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
// 원본 import: "@oh-my-opencode/utils". 이 플러그인 안의 같은 코드 복사본을 가리키게 바꾸었다.
import { log } from "../utils/logger"
import type { ProcessSignaller } from "./port"

// The sole default OS-process signaller: process.kill lives here (audited-in via src/lifecycle) so
// no other module needs to reach for it. Signal 0 probes existence; EPERM means the pid exists but
// belongs to another user, which still counts as alive.
export const defaultSignaller: ProcessSignaller = {
  isAlive(pid) {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM"
    }
  },
  signal(pid, signal) {
    try {
      process.kill(pid, signal)
    } catch (error) {
      log("senpi-task orphan signal skipped", { pid, signal, error: String(error) })
    }
  },
}

export const TERMINAL_STATUSES = new Set(["completed", "error", "cancelled", "interrupted", "lost"])
