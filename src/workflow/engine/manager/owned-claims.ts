// omo packages/senpi-task/src/manager/owned-claims.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { DagTaskOwnerScope } from "../dag/owner"
import type { TaskRecord } from "../state"

export function ownedClaims(records: readonly TaskRecord[], scope: DagTaskOwnerScope): readonly TaskRecord[] {
  return records.filter(
    (record) =>
      record.owner?.kind === scope.kind &&
      (scope.runId === undefined || record.owner.runId === scope.runId) &&
      (scope.nodeId === undefined || record.owner.nodeId === scope.nodeId),
  )
}
