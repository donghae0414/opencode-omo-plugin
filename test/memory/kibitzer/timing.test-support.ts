// omo 원본 omo-senpi `components/memory/kibitzer/sidecar.test-support.ts`의 `withinMs`(oh-my-openagent 3be31222a0)이다.
// 바꾼 점: sidecar test-support는 sidecar 노드가 옮긴다. 이 노드의 테스트는 `withinMs`만 쓰므로 그것만 여기 둔다.
import { remainingTestTime } from "../facts/test-deadline.test-support"

export function withinMs<T>(promise: Promise<T>, label: string, ms = remainingTestTime()): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${label}`)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}
