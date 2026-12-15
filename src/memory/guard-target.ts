// omo 원본 omo-senpi `components/memory/guard.ts`(oh-my-openagent 4cda6c98f2)의 대상 판정을 옮겼다.
// oh-my-openagent 4cda6c98f2까지의 수정(6bf0887a19, a38ccd62ad, e718a26729, 34bf91fda6, fef7391908, a683abc783)을 반영했다.
// 바꾼 점: opencode에 별도 파일시스템 정책이 없다. 바인딩 없는 세션의 영역 판정도 여기에서 한다.
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { isWithin as isWithinPath } from "./guard-foreign-roots.ts"
import { resolveSegmentwise } from "./guard-path-resolution.ts"
import { deepestCanonicalPrefix, withoutNoopSegments } from "./raw-path-segments.ts"
import { isDarwinAutomountTriggerPath } from "./read-path.ts"
import type { MemorySession } from "./sessions.ts"
import { TRANSIENT_DIRNAME } from "./transient-identity.ts"

export const NODE_PATH = { isAbsolute, relative, resolve } as const

/** 조상 열거를 허용할 때 쓴 값이다. 결과가 오면 다시 목록을 본다. */
export type AncestorCheck = {
  /** 물리적 memory 영역마다 정규 경로 하나이다. */
  readonly areas: readonly string[]
  /** 목록 항목과 비교할 자기 루트이다. 정규 영역 아래로 옮긴 문자열 자기 루트도 포함한다. */
  readonly ownRoots: readonly string[]
}
type TargetVerdict = { readonly kind: "inside" } | ({ readonly kind: "ancestor" } & AncestorCheck)
export type GuardRoots = {
  /** 바인딩된 실행이 자기 루트 밖에서 건드리면 안 되는 모든 memory 영역이다(문자열 경로). */
  readonly deniedRoots: readonly string[]
  readonly ownRoot: string
}

/**
 * 구조 규칙이다(omo #7765): "memory 영역 안이고 자기 루트 밖"이면 막는다. 그래서 목록을 읽지 않고, 실행한 run 수에 따라 비용이
 * 늘지 않는다. transient 실행의 자기 루트는 `transient-runs/` 아래이고 durable memory는 `agents/` 아래이므로 두 영역을 모두 막는다.
 */
export function resolveGuardRoots(session: Pick<MemorySession, "paths" | "durableRoot">): GuardRoots {
  const ownRoot = resolve(session.paths.root)
  const durableAgentsRoot = dirname(resolve(session.durableRoot))
  const memoryRoot = dirname(durableAgentsRoot)
  return {
    ownRoot,
    deniedRoots: uniquePaths([dirname(ownRoot), durableAgentsRoot, join(memoryRoot, TRANSIENT_DIRNAME)]),
  }
}

/**
 * `inside`: 대상이 자기 루트 밖의 memory 영역 안이다. `ancestor`: 재귀 도구가 위에서 memory 영역으로 걸어 들어간다. 이때는 그
 * 영역에 다른 identity 루트가 있을 때만 막는다(omo #12301).
 */
export function classifyTarget(target: string, roots: GuardRoots, recursive: boolean): TargetVerdict | undefined {
  if (target.includes("\0")) return undefined
  const { lexical, canonical } = targetForms(target)
  // Ordinary Windows openers normalize before lookup. A missing leaf beneath a verified
  // directory already has a canonical destination; any remaining lookup error is not an allow.
  if (process.platform === "win32" && canonical === undefined) return { kind: "inside" }
  // An unresolved traversal within a memory area is not provably ours.
  if (
    canonical === undefined &&
    target.split(sep).includes("..") &&
    roots.deniedRoots.some((root) => isWithin(root, lexical))
  )
    return { kind: "inside" }
  const candidates = uniquePaths([lexical, canonical])
  const deniedRoots = stableRoots(roots.deniedRoots)
  const ownRoots = stableRoots([roots.ownRoot])
  // Nor is one whose existing prefix already resolves into another identity's memory (an outside link, then a missing
  // segment and `..`): the lexical form can lie outside every area while the opener lands inside one.
  if (canonical === undefined) {
    const prefix = deepestCanonicalPrefix(target, canonicalizeThroughLinks)
    if (
      prefix !== undefined &&
      !ownRoots.some((root) => isWithin(root, prefix)) &&
      deniedRoots.some((root) => isWithin(root, prefix))
    )
      return { kind: "inside" }
  }

  let ancestor = false
  for (const candidate of candidates) {
    if (ownRoots.some((root) => isWithin(root, candidate))) continue
    // `agents/.DS_Store` 같은 파일을 바로 읽는 것도 막는다. 조상 확인은 이런 파일을 건너뛰지만, 구조 규칙은 넓게 막아도 해가 없다.
    if (deniedRoots.some((root) => isWithin(root, candidate))) return { kind: "inside" }
    if (recursive && deniedRoots.some((root) => isWithin(candidate, root))) ancestor = true
  }
  return ancestor ? { kind: "ancestor", ...ancestorScanInputs(roots, ownRoots) } : undefined
}

export function unboundMemoryTarget(target: string, areas: readonly string[]): string | undefined {
  if (target.includes("\0")) return undefined
  const { lexical, canonical } = targetForms(target)
  const candidates = uniquePaths([canonical, lexical, canonical === undefined ? deepestCanonicalPrefix(target, canonicalizeThroughLinks) : undefined])
  return candidates.find((candidate) => areas.some((area) => isWithin(area, candidate)))
}

function targetForms(target: string) {
  const lexical = resolve(target)
  // The raw sequence is what the opener walks; `resolve` has already collapsed any `..` after a link.
  const canonical = canonicalizeThroughLinks(process.platform === "win32" ? lexical : withoutNoopSegments(target))
  return { lexical, canonical }
}

/**
 * 어떤 경로 표기로 디렉터리에 닿았는지에 따라 판정이 달라지면 안 된다. 물리적 영역마다 정규 경로로 한 번 목록을 보고, 자기 루트와
 * 정규 영역 아래로 옮긴 문자열 자기 루트를 함께 비교한다(심볼릭 링크 home 아래의 대소문자 다른 자기 디렉터리).
 */
function ancestorScanInputs(roots: GuardRoots, ownRoots: readonly string[]): AncestorCheck {
  const areas = roots.deniedRoots.map((root) => ({ lexical: root, canonical: canonicalizeThroughLinks(root) ?? root }))
  const rerooted = areas
    .filter((area) => isWithin(area.lexical, roots.ownRoot))
    .map((area) => resolve(area.canonical, relative(area.lexical, roots.ownRoot)))
  return {
    areas: uniquePaths(areas.map((area) => area.canonical)),
    ownRoots: uniquePaths([...ownRoots, ...rerooted]),
  }
}

function canonicalizeThroughLinks(target: string): string | undefined {
  // A macOS automount trigger stays lexical: lstat/realpath under it can park the host loop (#11545).
  if (isDarwinAutomountTriggerPath(target)) return undefined
  try {
    return resolveSegmentwise(target)
  } catch (error) {
    if (error instanceof Error) return undefined
    throw error
  }
}

export function stableRoots(paths: readonly string[]): string[] {
  return uniquePaths(paths.flatMap((path) => [path, canonicalizeThroughLinks(path)]))
}

function uniquePaths(paths: readonly (string | undefined)[]): string[] {
  return [...new Set(paths.filter((path): path is string => path !== undefined).map((path) => resolve(path)))]
}

function isWithin(root: string, target: string): boolean {
  return isWithinPath(root, target, NODE_PATH)
}
