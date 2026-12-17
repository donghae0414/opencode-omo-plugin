// omo packages/senpi-task/src/manager/execution-mode.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
export type ExecutionMode = "in-process" | "process"

/** What omo.json may say: either mode, or `auto` = let the shared task daemon decide. */
export type ConfiguredExecutionMode = ExecutionMode | "auto"

export type ExecutionModeSources = {
  readonly specMode?: ExecutionMode
  readonly agentMode?: ExecutionMode
  readonly configMode?: ConfiguredExecutionMode
  // The parent session's ONE resolution of `auto`. Absent until the first daemon ensure settles;
  // an unresolved `auto` reads as in-process, so no child is ever routed on a guess.
  readonly autoMode?: ExecutionMode
}

// Precedence: spec.execution_mode ?? agentDef.executionMode ?? omo.json task.default_execution_mode
// ?? "in-process". A configured "auto" contributes the parent session's resolved auto mode, so a
// user-set "in-process"/"process" (and every per-agent override) still wins over the daemon check.
export function resolveExecutionMode(sources: ExecutionModeSources): ExecutionMode {
  const configured = sources.configMode === "auto" ? sources.autoMode : sources.configMode
  return sources.specMode ?? sources.agentMode ?? configured ?? "in-process"
}
