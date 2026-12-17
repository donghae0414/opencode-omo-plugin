// omo packages/senpi-task/src/store/__fixtures__/owned-task-state.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import { join } from "node:path"

// A test's task state lives inside the temp project it already owns and removes, never in the
// preload's shared agent dir: the first write there under umask 0002 leaves that dir group-writable,
// and a later RPC key probe in the same test process rejects it as unsafe_key_record (#14573).
// The path follows from the project, so a store reopened on the same project sees the same records.
export function ownedTaskStateDir(projectDir: string): string {
  return join(projectDir, ".task-state")
}

export function ownedTaskState(projectDir: string): {
  readonly project_dir: string
  readonly task: { readonly state_dir: string }
} {
  return { project_dir: projectDir, task: { state_dir: ownedTaskStateDir(projectDir) } }
}
