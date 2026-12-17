// omo packages/senpi-task/src/lifecycle/revival-pending.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.

/**
 * Whether this host's lifecycle still has an open revival obligation for a child (#15150), the answer
 * workflow recovery asks for a non-terminal child it holds no handle for. Live-parent recovery owns the
 * only end condition: a child is `owed` while it still has to revive or end it (an attempt or expiry in
 * flight, or the child still eligible - including the one final attempt past the recovery deadline),
 * `none` once it has no obligation (not owned here, not eligible, or claimed for expiry whose close
 * attempt is over), and `stopped` once the lifecycle is disposed or the session's retries stopped.
 */
export type RevivalObligation = "owed" | "none" | "stopped"

export type PendingRevivals = {
  obligation(taskId: string): RevivalObligation
  // Settles after each live-parent pass (store mutation, retry tick, finished attempt), on dispose and
  // when the session's retries stop.
  changed(): Promise<undefined>
}
