// omo packages/senpi-task/src/store/event-log.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import { join } from "node:path"

// Exported so every reader shares ONE definition of the layout: the dag node activity clock stats
// this file to date a live child's last transcript write, and removeRecord unlinks it.
export function taskEventLogPath(stateDir: string, taskId: string): string {
  return join(stateDir, "logs", `${taskId}.jsonl`)
}
