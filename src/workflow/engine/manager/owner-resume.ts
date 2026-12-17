// omo packages/senpi-task/src/manager/owner-resume.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { TaskRecord } from "../state"

/** An owner's answer on whether its settled child may reopen for a run the child started on its own. */
export type OwnerResumeVerdict =
  | { readonly kind: "allow" }
  // `retire` tears the child down (its claim is over); `hold` only stops the unsolicited turn and
  // leaves the settled child as resident and send-revivable as it was before it started that turn.
  | {
      readonly kind: "refuse"
      readonly reason: string
      readonly disposition: "retire" | "hold"
      // What a caller should do instead, for an explicit send the owner refuses (a retired claim).
      readonly remedy?: string
      // The owner's durable record of the refusal, run by the manager right after the record mutation
      // that refused (never inside it: the owner's write takes its own locks).
      readonly record?: () => void
    }

export type OwnerResumeFence = (record: TaskRecord) => OwnerResumeVerdict
