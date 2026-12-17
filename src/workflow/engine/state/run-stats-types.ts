// omo packages/senpi-task/src/state/run-stats-types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.

// Usage/runtime facts accumulated over ONE run of the child (spawn to terminal transition).
// total_tokens sums usage.totalTokens across assistant turns (billed volume: context re-sent
// per turn counts every time); output_tokens sums completion tokens only. generation_ms sums
// assistant streaming windows. tokens_per_second is emitted ONLY when every token-bearing
// generation window has a non-zero measured duration; when any token-bearing window collapsed
// to zero (post-hoc RPC burst, clock coalescing), the lost timing makes generation throughput
// unverifiable and the field is omitted rather than reporting a runtime-derived substitute.
export type TaskRunStats = {
  readonly runtime_ms: number
  readonly turns: number
  readonly tool_calls: number
  readonly output_tokens?: number
}
