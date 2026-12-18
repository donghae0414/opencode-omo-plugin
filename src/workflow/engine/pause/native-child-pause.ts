// omo packages/senpi-task/src/pause/native-child-pause.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
export class NativePauseUnavailableError extends Error {
  readonly code = "native_pause_unavailable"
  constructor(readonly taskId: string) {
    super(`child ${taskId} runs on an engine without native run pause`)
  }
}

export class NativeResumeRefusedError extends Error {
  readonly code = "native_resume_refused"
  constructor(
    readonly taskId: string,
    readonly reason: "stale" | "not_held" | "wrong_parent",
  ) {
    super(`child ${taskId} refused the run Resume: ${reason}`)
  }
}
