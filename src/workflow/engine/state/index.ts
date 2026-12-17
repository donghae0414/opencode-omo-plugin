// omo packages/senpi-task/src/state/index.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
export type { EffectiveModelRecord, ResolvedModelRecord, SuspensionReason, TaskRecord, TaskRunStats, TaskStatus } from "./types"
export type { TaskStartFailureKind, TaskStartFailureReason } from "./start-failure"
export { createTaskRecord } from "./record"
export { createTaskId, parseTaskId, syncTaskIdFloor, type TaskId } from "./id"
export { TASK_STATUSES, RESIDENCY_STATES, RESOLVED_MODEL_SOURCES } from "./types"
export { isTaskStartFailureKind, isTaskStartFailureReason } from "./start-failure"
export * from "./run-stats-types"
