// omo packages/senpi-task/src/pause/ports.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.

export type RunRef = { readonly kind: "dag" | "task" | "workpool" | "team"; readonly id: string }

export type RunPauseOwner = {
  readonly parentSessionId: string
  readonly parentPauseSeq: number
  readonly runRef: RunRef
}

export type EnginePauseState = {
  readonly pauseSeq: number
  readonly holds: readonly { readonly kind: string; readonly key: string; readonly data?: unknown }[]
}

export type EngineHoldInputResult =
  | { readonly kind: "held"; readonly entryId: string; readonly duplicate: boolean }
  | { readonly kind: "already_delivered"; readonly revision: number }
  | { readonly kind: "input_id_conflict"; readonly heldRevision: number }

// "owned_elsewhere": another live host holds the child; this run never takes custody of it (#12349).
export type EngineInheritReceipt =
  { readonly childSeq: number } | { readonly refused: "wrong_parent" | "owned_elsewhere" }

// What a child's engine reports about this parent's run hold right now.
export type ObservedHold = { readonly held: boolean; readonly childSeq: number }
