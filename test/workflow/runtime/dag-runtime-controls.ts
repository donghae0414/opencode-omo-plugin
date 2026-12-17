// omo 테스트는 한 세션에 묶인 컨트롤러를 호출한다. 운영 컨트롤러에는 호출마다 세션을 준다.
import type { DagRunId } from "../../../src/workflow/engine/dag/index"
import { createDagRuntimeControls as controlsFor } from "../../../src/workflow/runtime/dag-runtime-controls"

export function createDagRuntimeControls(ports: Parameters<typeof controlsFor>[0] & { readonly sessionId: () => string }) {
  const controls = controlsFor(ports)
  return {
    retry: (id: DagRunId, ...args: Tail<Parameters<typeof controls.retry>>) => controls.retry(ports.sessionId(), id, ...args),
    send: (id: DagRunId, ...args: Tail<Parameters<typeof controls.send>>) => controls.send(ports.sessionId(), id, ...args),
    amend: (id: DagRunId, ...args: Tail<Parameters<typeof controls.amend>>) => controls.amend(ports.sessionId(), id, ...args),
    guide: (id: DagRunId, ...args: Tail<Parameters<typeof controls.guide>>) => controls.guide(ports.sessionId(), id, ...args),
    cancelNode: (id: DagRunId, ...args: Tail<Parameters<typeof controls.cancelNode>>) => controls.cancelNode(ports.sessionId(), id, ...args),
  }
}
type Tail<Args extends readonly unknown[]> = Args extends [string, DagRunId, ...infer Rest] ? Rest : never
