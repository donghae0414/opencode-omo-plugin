// omo packages/omo-senpi/src/components/task/dag-runtime-recovery.ts (oh-my-openagent 26b30fd7af)의 opencode 복구 경계이다.
import type { DagFileStore, DagRunId, DagRunRecordV1 } from "../engine/dag/index"

// 다시 시작하기 전에 일어난 이벤트는 새 합성 메시지로 보내지 않는다. 로그는 checkpoint보다 앞설 수 있다.
export function seedDeliveredSequences(
  store: DagFileStore,
  records: readonly DagRunRecordV1[],
  delivered: Map<DagRunId, number>,
): void {
  for (const record of records) {
    const { headSeq } = store.readEvents(record.runId, 0, { limit: 1 })
    delivered.set(record.runId, Math.max(headSeq, delivered.get(record.runId) ?? 0))
  }
}
