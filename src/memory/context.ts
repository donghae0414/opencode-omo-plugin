// senpi omo-senpi `components/memory/context.ts`의 `MemoryIdentityContext`(oh-my-openagent ceec5ecc4b) 중 이식한 reflection,
// journal, usage ledger 코드가 읽는 필드만 둔다. 연결 코드는 이 패키지의 MIT 코드이다.
// 바꾼 점: 세션 바인딩, pending ledger, repoAccess는 `sessions.ts`의 `MemorySession`과 trigger wiring이 가진다.
// `projectScope`(omo 원본 12aa4f6e90 `context.ts:33`)는 바인딩할 때 `MemorySession`에 넣는다. omo는 바인딩마다 문맥 객체
// 하나를 만들고 project grant를 그 객체에 단다. 그래서 `identityContext`는 같은 세션 객체에 늘 같은 문맥 객체를 준다.
import type { MemoryIdentityPaths } from "./core/identity/layout"
import type { AutoIdentityMode } from "./core/identity/resolve"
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
  readonly projectScope?: MemoryProjectScope
}

/** 세션을 바인딩한 memory 루트와 `auto_identity` 모드이다. project-scope resolver가 자식 프로젝트의 identity를 같은 규칙으로 찾는다. */
export interface MemoryProjectScope {
  readonly memoryRoot: string
  readonly autoIdentity: AutoIdentityMode
}

const contexts = new WeakMap<object, MemoryIdentityContext>()

export function identityContext(
  session: Pick<MemorySession, "identity" | "paths" | "durableRoot"> & { readonly projectScope?: MemoryProjectScope },
): MemoryIdentityContext {
  const known = contexts.get(session)
  if (known !== undefined) return known
  const created: MemoryIdentityContext = {
    identity: session.identity,
    identityPaths: session.paths,
    durableRoot: session.durableRoot,
    ...(session.projectScope === undefined ? {} : { projectScope: session.projectScope }),
  }
  contexts.set(session, created)
  return created
}
