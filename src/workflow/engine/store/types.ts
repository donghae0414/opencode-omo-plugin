// omo packages/senpi-task/src/store/types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 어댑터가 쓰는 선언만 옮겼다.
import type { TaskRecord } from "../state"

export type StateDirConfig = {
  readonly project_dir: string
  readonly task?: {
    readonly state_dir?: string
  }
}

export type TaskRecordDiagnostic =
  | {
      readonly type: "parse_error"
      readonly path: string
      readonly message: string
    }
  | {
      readonly type: "parse_warning"
      readonly path: string
      readonly message: string
    }

export type ListTaskRecordsResult = {
  readonly records: readonly TaskRecord[]
  readonly diagnostics: readonly TaskRecordDiagnostic[]
}

export type TaskRecordStore = {
  readonly stateDir: string
  readonly save: (record: TaskRecord) => void
  readonly replace: (record: TaskRecord) => void
  readonly mutate: (taskId: string, mutation: (record: TaskRecord) => TaskRecord) => TaskRecord | null
  readonly load: (taskId: string) => TaskRecord | null
  readonly list: () => ListTaskRecordsResult
  readonly remove: (taskId: string) => void
}
