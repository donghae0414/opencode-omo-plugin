// omo 원본 omo-senpi `components/memory/transient-identity.ts`(oh-my-openagent ceec5ecc4b, omo #7765)를 옮겼다.
//
// durable agents 루트는 `repo/`를 가진 identity의 것이다. 일회성 실행은 보통 아무것도 가지지 않는 identity에 바인딩된다.
// 그래서 `<memory>/agents/<id>` 대신 `<memory>/transient-runs/<token>/agents/<id>`를 쓰고, 실행이 끝나면 그 실행 루트를 지운다.
// `repo/`가 durable과 transient를 나누는 유일한 기준이다(여기와 transient-sweep.ts). memory를 남긴(`repo/`가 생긴) transient
// 실행은 지우지 않는다. 실행 끝은 그대로 두고, sweep이 나중에 durable agents 루트로 옮긴다.
//
// 바꾼 점: omo `isOneShotSurface`는 headless(`hasUI === false`)이거나 senpi-task 자식이면 일회성이다. opencode 세션 정보에는
// `parentID`만 있고 headless 표시가 없다. 그래서 `parentID`가 있는 세션(서브에이전트)을 일회성으로 보고, headless
// `opencode run`은 durable이다(오너 결정 B2-Q1). 이 플러그인의 내부 작업 세션(`../internal-session.ts`, parentID 없음)도 일회성이다.
import { join } from "node:path"
import { isInternalSession } from "../internal-session.ts"
import { removeTree } from "./core/fs/remove-tree"
import { existsSync } from "./core/fs/resilient"
import { REPO_DIRNAME, buildIdentityPaths, type MemoryIdentityPaths } from "./core/identity/layout"

export const TRANSIENT_DIRNAME = "transient-runs"

/** `<base36 epoch>-<pid>-<random>`이다. sweep은 pid로 주인이 아직 살아 있는 실행을 남긴다. */
const RUN_TOKEN_PATTERN = /^[0-9a-z]+-(\d+)-[0-9a-z]+$/

export type TransientWarn = (message: string, fields?: Readonly<Record<string, unknown>>) => void

export interface IdentityRunPaths {
  /** 실행이 실제로 쓰는 경로이다. durable identity 경로이거나 그 transient 사본이다. */
  readonly paths: MemoryIdentityPaths
  /** `<memory>/agents/<id>`이다. 이 실행이 거기에 쓰는지와 상관없다. */
  readonly durableRoot: string
  /** transient 실행에만 있다. memory를 남기지 않고 끝나면 지운다. */
  readonly transientRunRoot?: string
}

/**
 * - durable: durable identity 경로를 썼다. 정리할 것이 없다.
 * - removed: transient 실행 루트에 memory가 없어서 지웠다.
 * - kept: transient 실행 루트에 `repo/`가 생겼다. sweep이 나중에 옮긴다.
 */
export type IdentityRunDisposition = "durable" | "removed" | "kept"

/** 일회성 판정이다. opencode에서는 부모 세션이 있는 세션(서브에이전트)과 내부 작업 세션이다(오너 결정 B2-Q1). */
export function isOneShotSession(session: Parameters<typeof isInternalSession>[0]): boolean {
  return (session.parentID ?? undefined) !== undefined || isInternalSession(session)
}

/** 기준이다. identity는 `repo/`를 가질 때만 durable이다. */
export function isDurableIdentityRoot(root: string, exists: (path: string) => boolean = existsSync): boolean {
  return exists(join(root, REPO_DIRNAME))
}

export function readRunTokenPid(token: string): number | undefined {
  const pid = RUN_TOKEN_PATTERN.exec(token)?.[1]
  return pid === undefined ? undefined : Number(pid)
}

export function resolveIdentityRunPaths(input: {
  readonly identity: string
  readonly identityPaths: MemoryIdentityPaths
  readonly memoryRoot: string
  readonly oneShot: boolean
  readonly runToken?: () => string
  readonly exists?: (path: string) => boolean
}): IdentityRunPaths {
  const durableRoot = input.identityPaths.root
  if (!input.oneShot || isDurableIdentityRoot(durableRoot, input.exists)) {
    return { paths: input.identityPaths, durableRoot }
  }
  const token = (input.runToken ?? defaultRunToken)()
  const transientRunRoot = join(input.memoryRoot, TRANSIENT_DIRNAME, token)
  return { paths: buildIdentityPaths(transientRunRoot, input.identity), durableRoot, transientRunRoot }
}

/**
 * 실행 끝 정리이다. 여기서는 아무것도 만들지 않는다. 쓰지 않은 transient 실행에는 지울 디렉터리가 없고, durable 실행은 건드리지
 * 않는다. `repo/`를 가진 transient 루트는 여기서 옮기지 않는다. 아직 그 안에 쓰는 자식이 있을 수 있고, 쓰는 중인 트리를 옮기는
 * 것은 이 경로가 memory를 잃을 수 있는 유일한 방법이다.
 */
export async function finalizeIdentityRun(input: {
  readonly run: IdentityRunPaths
  readonly warn?: TransientWarn
}): Promise<IdentityRunDisposition> {
  const runRoot = input.run.transientRunRoot
  if (runRoot === undefined) return "durable"
  if (isDurableIdentityRoot(input.run.paths.root)) return "kept"
  await removeMemoryTree(runRoot, input.warn)
  return "removed"
}

export async function removeMemoryTree(path: string, warn?: TransientWarn): Promise<boolean> {
  try {
    await removeTree(path)
    return true
  } catch (error) {
    warn?.("omo-senpi memory transient run cleanup failed", { path, error: describe(error) })
    return false
  }
}

function defaultRunToken(): string {
  return `${Date.now().toString(36)}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
