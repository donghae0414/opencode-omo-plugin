// omo packages/senpi-task/src/lifecycle/port.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.

// Injectable OS-process signalling so unit tests never spawn real children. Defaults use
// process.kill (the sole audited process.kill site lives in src/lifecycle).
export type ProcessSignaller = {
  isAlive(pid: number): boolean
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void
}

export type ColdRevivalFailureCode = "admission_refused" | "cwd_unavailable" | "config_generation_mismatch"

export type RespawnFailureCode =
  | "model_unavailable"
  | "usage_limit"
  | "tools_unavailable"
  | "spawn_spec_unavailable"
  | "session_unavailable"
  | "team_inactive"
  // A previous generation of the daemon still holds this session path while it drains. Retryable
  // by construction: the child is NEVER lost for it.
  | "host_draining"
  // The agent-dir store index could not be written, or the recorded host is incompatible: the child
  // was opened nowhere and waits for the next reconcile.
  | "store_index_unavailable"
  | "host_incompatible"
  // The recorded host cannot hold the child's instructions and tool policy (#13057): retryable, never lost.
  | "host_persona_unsupported"
  // The child's run is stopped: nothing launches until its Resume (which respawns it paused).
  | "run_paused"
  | "respawn_failed"
