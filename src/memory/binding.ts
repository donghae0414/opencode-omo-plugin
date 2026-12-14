// senpi omo-senpi `components/memory/binding.ts`, `identity-adoption.ts`, `session-binding.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 바인딩 기록은 senpi 세션 기록(`senpi-memory.session-binding`) 대신 `ctx.storage`의 `memory-binding:<sessionID>`에 둔다.
// 세션 cwd는 세션의 플러그인 인스턴스 디렉터리(`ctx.location.directory`)이다. 일회성(transient) 실행 경로와 sync는 넣지 않는다.
import { createHash } from "node:crypto"
import { buildIdentityPaths, defaultMemoryRoot, type MemoryIdentityPaths } from "./core/identity/layout"
import { isAutoAgentValue, resolveAutoIdentity, resolveMemoryIdentity } from "./core/identity/resolve"
import type { MemorySettings } from "../options.ts"

export interface MemorySessionBinding {
  readonly identity: string
  readonly repoPathHash: string
  readonly boundAt: number
}

export interface BoundIdentity {
  readonly id: string
  readonly paths: MemoryIdentityPaths
}

export type IdentityAdoption =
  | { readonly kind: "resolved"; readonly identity: BoundIdentity }
  | { readonly kind: "rebound"; readonly identity: BoundIdentity }
  | { readonly kind: "conflict" }

export function createMemoryBinding(input: {
  readonly identity: string
  readonly repoPath: string
  readonly boundAt: number
}): MemorySessionBinding {
  return {
    identity: input.identity,
    repoPathHash: createHash("sha256").update(input.repoPath, "utf8").digest("hex"),
    boundAt: input.boundAt,
  }
}

export function isMemorySessionBinding(value: unknown): value is MemorySessionBinding {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  return (
    typeof Reflect.get(value, "identity") === "string" &&
    typeof Reflect.get(value, "repoPathHash") === "string" &&
    typeof Reflect.get(value, "boundAt") === "number"
  )
}

/**
 * 세션에 바인딩 기록이 있을 때 (다시) 바인딩에 쓸 identity이다. 기록이 이긴다. 다른 값은 info 수준의 rebind이다. 명시한
 * `memory.agent`가 다른 identity를 가리키거나, 기록의 repo를 지금 루트에서 다시 만들 수 없으면 conflict이다.
 */
export function adoptSessionIdentity(input: {
  readonly recorded: MemorySessionBinding | undefined
  readonly resolved: BoundIdentity
  readonly memoryRoot: string
  readonly configAgentValue: string | null | undefined
  readonly verifyRepository: boolean
}): IdentityAdoption {
  const { recorded, resolved } = input
  if (recorded === undefined) return { kind: "resolved", identity: resolved }
  if (recorded.identity === resolved.id) {
    if (input.verifyRepository && !repositoryMatches(recorded, resolved)) return { kind: "conflict" }
    return { kind: "resolved", identity: resolved }
  }
  if (!isAutoAgentValue(input.configAgentValue)) return { kind: "conflict" }
  const adopted: BoundIdentity = {
    id: recorded.identity,
    paths: buildIdentityPaths(input.memoryRoot, recorded.identity),
  }
  if (!repositoryMatches(recorded, adopted)) return { kind: "conflict" }
  return { kind: "rebound", identity: adopted }
}

function repositoryMatches(recorded: MemorySessionBinding, identity: BoundIdentity): boolean {
  const rebuilt = createMemoryBinding({ identity: identity.id, repoPath: identity.paths.repo, boundAt: recorded.boundAt })
  return rebuilt.repoPathHash === recorded.repoPathHash
}

/** 설정과 세션 디렉터리에서 identity를 정한다. senpi `session-binding.ts`의 `createSessionBinder`와 같은 분기이다. */
export function resolveSettingsIdentity(
  settings: Pick<MemorySettings, "agent" | "autoIdentity">,
  directory: string,
  memoryRoot: string = defaultMemoryRoot(),
): BoundIdentity {
  const resolved = isAutoAgentValue(settings.agent)
    ? resolveAutoIdentity(directory, memoryRoot, settings.autoIdentity)
    : resolveMemoryIdentity(settings.agent, directory, memoryRoot)
  return { id: resolved.id, paths: resolved.paths }
}
