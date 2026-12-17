// omo packages/senpi-task/src/pause/guidance.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
export type Guidance = {
  readonly id: string
  readonly revision: number
  readonly scope: { readonly kind: "run" } | { readonly kind: "node"; readonly nodeId: string }
  readonly text: string
  readonly state: "draft" | "dispatching" | "delivered" | "removed"
  readonly createdAt: string
  readonly editedAt?: string
  readonly deliveries: readonly { readonly taskId: string; readonly entryId?: string }[]
}

export class GuidanceError extends Error {
  constructor(readonly code: "not_found" | "frozen" | "duplicate_id") {
    super(code)
  }
}

export function addGuidance(
  records: readonly Guidance[],
  input: Pick<Guidance, "id" | "scope" | "text" | "createdAt">,
): readonly Guidance[] {
  if (records.some((record) => record.id === input.id)) throw new GuidanceError("duplicate_id")
  return [...records, { ...input, revision: 0, state: "draft", deliveries: [] }]
}

export function changeGuidance(
  records: readonly Guidance[],
  input: {
    readonly id: string
    readonly text?: string
    readonly remove?: boolean
    readonly editedAt: string
  },
): readonly Guidance[] {
  const current = records.find((record) => record.id === input.id)
  if (current === undefined) throw new GuidanceError("not_found")
  if (current.state !== "draft") throw new GuidanceError("frozen")
  return records.map((record) =>
    record.id !== input.id
      ? record
      : {
          ...record,
          revision: record.revision + 1,
          editedAt: input.editedAt,
          ...(input.text === undefined ? {} : { text: input.text }),
          state: input.remove === true ? "removed" : "draft",
        },
  )
}
