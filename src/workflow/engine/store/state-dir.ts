// omo packages/senpi-task/src/store/state-dir.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import { resolveProjectStateDirectory } from "./project-state-directory"
import type { StateDirConfig } from "./types"

export function resolveStateDir(config: StateDirConfig): string {
  return config.task?.state_dir ?? resolveProjectStateDirectory(config.project_dir, "senpi-task")
}
