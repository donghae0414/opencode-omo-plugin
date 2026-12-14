// senpi omo-senpi `components/memory/context.ts`의 `MemoryIdentityContext`(oh-my-openagent ceec5ecc4b) 중 이식한 reflection,
// journal, usage ledger 코드가 읽는 필드만 둔다. 연결 코드는 이 패키지의 MIT 코드이다.
// 바꾼 점: 세션 바인딩, pending ledger, repoAccess는 `sessions.ts`의 `MemorySession`과 trigger wiring이 가진다.
import type { MemoryIdentityPaths } from "./core/identity/layout"
import type { MemorySession } from "./sessions.ts"

export { ensureIdentityRuntimeDirs } from "./engine.ts"

/** omo `MemoryPendingLedger`의 `pendingCompaction`이다. 받아들인 압축을 다음 정상 settle에서 한 번 소비한다(메모리 상태). */
export interface MemoryPendingLedger {
  pendingCompaction: boolean
}

export interface MemoryIdentityContext {
  readonly identity: string
  readonly identityPaths: MemoryIdentityPaths
  /** `<memory>/agents/<id>`이다. durable 실행이면 `identityPaths.root`와 같다(omo `durableRoot`). */
  readonly durableRoot: string
}

export function identityContext(session: Pick<MemorySession, "identity" | "paths" | "durableRoot">): MemoryIdentityContext {
  return { identity: session.identity, identityPaths: session.paths, durableRoot: session.durableRoot }
}
