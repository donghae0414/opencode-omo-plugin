// omo packages/senpi-task/src/runners/in-process/child-handle.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { TaskInterruptCause } from "../../state/record-types"

export type RunnerFailure = {
}

export type RunnerOutcome =
  | { readonly status: "completed"; readonly finalResponse: string; readonly model?: string }
  | { readonly status: "error"; readonly failure: RunnerFailure; readonly killed?: boolean; readonly model?: string }
  | { readonly status: "cancelled" }
  // A run stopped for a reason the parent did not request: its session was replaced (cause, message), or
  // another client's user abort took it (F10a: partial text kept, abortedBy). Resumable; never a failure.
  | {
      readonly status: "interrupted"
      readonly cause?: TaskInterruptCause
      readonly message?: string
      readonly finalResponse?: string
      readonly abortedBy?: string
    }
