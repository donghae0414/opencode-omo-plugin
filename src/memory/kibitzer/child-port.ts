// omo senpi-task `runners/in-process/child-handle.ts`의 `RunnerOutcome`·`ChildHandle`(oh-my-openagent 3be31222a0) 중 kibitzer가
// 쓰는 모양만 둔다. 연결 코드는 이 패키지의 MIT 코드이다.
// 바꾼 점:
// - senpi는 kibitzer 자식을 프로세스 안 senpi-task 자식으로 실행한다. opencode에서는 main 세션마다 parentID 없는 내부 opencode
//   세션 하나를 다시 쓴다(오너 결정 Q1). 그 세션 위의 핸들은 `task-runtime.ts`가 만든다. 그래서 senpi-task 패키지 타입 대신 이 포트를 둔다.
// - `RunnerFailure`는 kibitzer가 읽는 `message`만 필수이다. `kind`·`reason`은 opencode 오류 이름을 담을 수 있도록 문자열이다.
// - `ChildHandle.subscribe`의 이벤트 타입은 형식 인자이다. senpi `ChildSessionEvent` 대신 `task-runtime.ts`가 opencode 이벤트 모양을 정한다.
//   senpi의 `task_id`, `runPause`, `effectiveModel`, `markStopping`과 입력 identity 인자는 kibitzer가 쓰지 않으므로 두지 않는다.

export interface RunnerFailure {
  readonly kind?: string
  readonly message: string
  readonly reason?: string
  readonly cause?: unknown
}

export type RunnerOutcome =
  | { readonly status: "completed"; readonly finalResponse: string; readonly model?: string }
  | { readonly status: "error"; readonly failure: RunnerFailure; readonly killed?: boolean; readonly model?: string }
  | { readonly status: "cancelled" }
  // A run stopped for a reason the parent did not request: its session was replaced (cause, message), or
  // another client's user abort took it (partial text kept, abortedBy). Resumable; never a failure.
  | {
      readonly status: "interrupted"
      readonly cause?: string
      readonly message?: string
      readonly finalResponse?: string
      readonly abortedBy?: string
    }

export interface ChildHandle<TEvent = unknown> {
  readonly sessionId: string
  steer(text: string): Promise<void>
  followUp(text: string): Promise<void>
  abort(): Promise<void>
  subscribe(listener: (event: TEvent) => void): () => void
  waitForIdle(): Promise<RunnerOutcome>
  lastAssistantText(): string | undefined
  dispose(): Promise<void> | void
  /** senpi `sidecar-core.ts`가 선택으로 부른다. 프로세스 종료를 막지 않게 한다. */
  unref?(): void
}
